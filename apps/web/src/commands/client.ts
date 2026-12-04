// The command client of one open game (LLD 7 section 5), reached through `GameSession.send`: one intent per slot, the same
// request until a definitive answer, and nothing applied before it (WC2 to WC4).
import type { ClientCommandType, CommandResponseLoose } from "@dc/contracts";
import { probeAppCheck } from "../app/blocked";
import type { GameDeps, GameSession } from "../game/GameSession";
import type { MessageKey } from "../i18n/en";
import { keys } from "../lib/storage";
import { createStore } from "../lib/store";
import { onNotAuthorized } from "../session/seatProbe";
import { blockApp, sessionStore } from "../session/sessionStore";
import { errorCopy } from "./errorCopy";
import { REQUIRES_EXPECTED, samePayload, slotFor, type PayloadOf, type Slot, type SlotState } from "./intent";
import { classify, retryLoop, type Failure } from "./retry";

export type Message = { key: MessageKey; params?: Record<string, string | number> };
export type Outcome =
  | { kind: "applied"; replay: boolean; draftSeq?: number }
  | { kind: "rejected"; reason: string; detail?: string; message: Message; retryAfterMs?: number }
  /** A definitive failure with no body: a bug, a limit, sign-in or an outdated client. */
  | { kind: "failed"; message: Message }
  /** Superseded, disposed or blocked: unknown, never success. */
  | { kind: "unconfirmed" }
  /** Another command holds the slot. */
  | { kind: "busy" }
  /** Not confirmed yet, no view, disposed or blocked: nothing was sent. */
  | { kind: "unavailable" };

type Game = Pick<GameSession, "gameId" | "kind" | "appName" | "signal" | "store" | "applyCommandResult" | "resync">;
type Held = { type: ClientCommandType; payload: unknown; version: number; promise: Promise<Outcome>; settle(o: Outcome): void; loop?: ReturnType<typeof retryLoop> };
type Rejected = Extract<CommandResponseLoose, { ok: false }>;

/** A `NOT_FOUND` from these means the card or player on screen is gone. */
const CARD_COMMANDS: ReadonlySet<ClientCommandType> = new Set(["pickWinner", "castVote", "removeCard", "removePlayer"]);
const FAILURE_COPY: Record<Failure, MessageKey> = { auth: "command.signIn", bug: "command.bug", limit: "command.limit", outdated: "blocked.outdated.title" };

/** The server's shortest wait, used when a `RATE_LIMITED` body names none (the loose schema allows that). */
const MIN_RETRY_AFTER_MS = 1000;

function rejection(type: ClientCommandType, { reason, detail, retryAfterMs }: Omit<Rejected, "ok" | "version" | "sv">): Outcome {
  const key = errorCopy(reason, detail, type === "removeCard" || type === "removePlayer" ? type : undefined);
  const params = retryAfterMs === undefined ? undefined : { seconds: Math.ceil(retryAfterMs / 1000) };
  return {
    kind: "rejected", reason, message: { key, ...(params && { params }) },
    ...(detail !== undefined && { detail }), ...(retryAfterMs !== undefined && { retryAfterMs }),
  };
}

export function createCommandClient(game: Game, deps: GameDeps) {
  const { gameId, kind, appName } = game;
  const held = new Map<Slot, Held>();
  const limits = new Map<Slot, { until: number; cancel(): void }>();
  const store = createStore<{ slots: Partial<Record<Slot, SlotState>> }>({ slots: {} });

  const publish = (slot: Slot, state?: SlotState) =>
    store.set(({ slots }) => {
      const { [slot]: _, ...rest } = slots;
      return { slots: state ? { ...rest, [slot]: state } : rest };
    });
  const release = (slot: Slot) => (held.delete(slot), publish(slot));
  const unlock = (slot: Slot) => {
    const limit = limits.get(slot);
    if (!limit) return;
    limit.cancel();
    limits.delete(slot);
    publish(slot);
  };
  const lock = (slot: Slot, type: ClientCommandType, ms: number) => {
    const until = deps.now() + ms;
    limits.set(slot, { until, cancel: deps.after(ms, () => unlock(slot)) });
    publish(slot, { type, phase: "limited", until });
  };
  const seatRefused = (detail?: string) => {
    // A seat only: the probe reads a `game-*` app's user, so a host would look revoked.
    if (kind === "seat") void onNotAuthorized(gameId, appName, detail, deps.probe);
  };

  function start<T extends ClientCommandType>(slot: Slot, type: T, payload: PayloadOf<T>, version: number): Promise<Outcome> {
    const key = deps.uuid();
    // Copied: what is sent again must be what was sent first, whatever the caller does with its objects. A JSON copy also
    // drops `undefined` values, which the SDK would send as `null` and the server refuse.
    const request = {
      gameId, idempotencyKey: key, type, payload: JSON.parse(JSON.stringify(payload)) as unknown,
      ...(REQUIRES_EXPECTED.has(type) && { expectedVersion: version }),
    } as Parameters<GameDeps["command"]>[1];
    let settle!: Held["settle"];
    const promise = new Promise<Outcome>((resolve) => (settle = resolve));
    const intent: Held = { type, payload: request.payload, version, promise, settle };
    held.set(slot, intent);
    deps.session.set(keys.intent(gameId, slot), key); // written, never read back (LLD 7 conflict 14)
    const current = () => held.get(slot) === intent;

    /** A definitive answer. The intent is gone before any side effect, which may dispose the game. */
    const finish = (outcome: Outcome) => {
      release(slot);
      deps.session.remove(keys.intent(gameId, slot));
      settle(outcome);
    };

    let refreshed = false;
    const attempt = async () => {
      try {
        return await deps.command(appName, request);
      } catch (e) {
        // A disposed game refreshes nothing: that would re-create its deleted Firebase app.
        if (!current() || refreshed || classify(e) !== "auth") throw e;
        refreshed = true;
        await deps.refreshTokens(appName).catch(() => {}); // the second call says whether it helped
        if (!current()) throw e;
        return deps.command(appName, request);
      }
    };

    const answered = (res: CommandResponseLoose) => {
      if (res.ok) {
        finish({ kind: "applied", replay: res.replay, ...(res.draftSeq !== undefined && { draftSeq: res.draftSeq }) });
        return game.applyCommandResult(res);
      }
      const { reason, detail } = res;
      const retryAfterMs = reason === "RATE_LIMITED" ? (res.retryAfterMs ?? MIN_RETRY_AFTER_MS) : undefined;
      finish(rejection(type, { reason, detail, retryAfterMs }));
      if (retryAfterMs !== undefined) lock(slot, type, retryAfterMs);
      const stale = detail === undefined && (reason === "NOT_AUTHORIZED" || reason === "WRONG_PHASE");
      if (stale || (reason === "NOT_FOUND" && CARD_COMMANDS.has(type))) void game.resync();
      if (reason === "NOT_AUTHORIZED") seatRefused(detail);
    };

    const failed = async (failure: Failure) => {
      const outcome: Outcome = { kind: "failed", message: { key: FAILURE_COPY[failure] } };
      if (failure === "auth") {
        // Still unauthenticated after a refresh: App Check (a failure blocks, which halts this client), then the seat.
        const token = () => deps.appCheckToken(appName).catch((e: unknown) => (current() ? Promise.reject(e) : undefined));
        if (!(await probeAppCheck(token)) || !current()) return;
      }
      finish(outcome);
      if (failure === "outdated") blockApp("outdated");
      if (failure === "auth") seatRefused();
    };

    intent.loop = retryLoop(
      attempt,
      (s) => ("value" in s ? answered(s.value) : void failed(s.failure)),
      (phase) => publish(slot, { type, phase }),
      deps,
    );
    return promise;
  }

  return {
    store,
    send<T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Promise<Outcome> {
      const { view, confirmed } = game.store.get();
      if (game.signal.aborted || sessionStore.get().blocked || !confirmed || !view) return Promise.resolve({ kind: "unavailable" });
      const slot = slotFor(type, payload);
      const wait = (limits.get(slot)?.until ?? 0) - deps.now();
      if (wait > 0) return Promise.resolve(rejection(type, { reason: "RATE_LIMITED", retryAfterMs: wait }));
      const existing = held.get(slot);
      if (existing) {
        const same = existing.type === type && samePayload(existing.payload, payload);
        if (store.get().slots[slot]?.phase !== "still_trying") return same ? existing.promise : Promise.resolve({ kind: "busy" });
        // The same tap on a moved view is a new intent: an empty payload would otherwise resend an old round's command.
        if (same && existing.version === view.version) {
          existing.loop?.kick();
          return existing.promise;
        }
        existing.loop?.cancel();
        release(slot);
        existing.settle({ kind: "unconfirmed" });
      }
      unlock(slot);
      return start(slot, type, payload, view.version);
    },
    retry: (slot: Slot) => held.get(slot)?.loop?.kick(),
    online: () => held.forEach((intent) => intent.loop?.kick()),
    /**
     * Dispose or a hard block: every timer cancelled, every pending send settled as unknown. Except a `leave` once the game
     * is `departed`: the listener can deliver the tombstone before the response. The player is out, so its key is dropped,
     * and it is applied unless the host `removed` them, which only happens when the leave had not.
     */
    halt() {
      const session = sessionStore.get().sessions[gameId];
      for (const [slot, intent] of held) {
        intent.loop?.cancel();
        const departed = intent.type === "leave" && session?.status === "departed" ? session.reason : undefined;
        if (departed !== undefined) deps.session.remove(keys.intent(gameId, slot));
        intent.settle(departed !== undefined && departed !== "removed" ? { kind: "applied", replay: false } : { kind: "unconfirmed" });
      }
      held.clear();
      for (const limit of limits.values()) limit.cancel();
      limits.clear();
      store.set({ slots: {} });
    },
  };
}
