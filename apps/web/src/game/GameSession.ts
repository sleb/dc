import { RoundDocLooseSchema, ViewDocLooseSchema, type ClientCommandType, type CommandResponseLoose, type GameViewLoose, type RoundDocLoose } from "@dc/contracts";
import { createContext, useContext } from "react";
import { checkEnvelope, probeAppCheck } from "../app/blocked";
import { createCommandClient, type Outcome } from "../commands/client";
import type { PayloadOf, Slot, SlotState } from "../commands/intent";
import type { CallRequest, CallResponse } from "../firebase/callable";
import { backoffMs } from "../lib/retryPolicy";
import type { SafeStorage } from "../lib/storage";
import { createStore, useStore, type Store } from "../lib/store";
import { probeSeat, watchSeat, type ProbeDeps } from "../session/seatProbe";
import { blockApp, markDeparted, markGone, markNeedsLink, rememberSeatName, sessionStore } from "../session/sessionStore";
import { viewPath } from "./paths";
import { createRoundWatcher } from "./rounds";
import { applyCommandResult, applyViewDoc, connState, initialGameState, type GameState, type ViewSource } from "./viewReducer";

export type Snap = { exists: boolean; data: unknown; fromCache: boolean };
/** One all-rounds query delivery; `docs` is the whole collection, ordered by `round`. */
export type RoundListSnap = { docs: Snap[]; fromCache: boolean };
export type GameEvent = "visibility" | "pageshow" | "online" | "offline";
/** Everything the data layer touches outside the process; `game/live.ts` binds it. */
export type GameDeps = {
  /** The signed-in uid on the named app, after Auth has restored. */
  uid(appName: string): Promise<string | null>;
  listen(appName: string, path: string, next: (s: Snap) => void, error: (e: unknown) => void): () => void;
  /** The all-rounds query on `games/{id}/rounds`, ordered by `round`; Over and History follow it (LLD 7 section 4.1). */
  listenRounds(appName: string, gameId: string, next: (s: RoundListSnap) => void, error: (e: unknown) => void): () => void;
  /** A read that must come from the server. */
  read(appName: string, path: string): Promise<Snap>;
  appCheckToken(appName: string): Promise<unknown>;
  probe: ProbeDeps;
  after(ms: number, cb: () => void): () => void;
  visible(): boolean;
  online(): boolean;
  on(event: GameEvent, cb: () => void): () => void;
  /** Deletes `game-{gameId}`, if it exists. */
  dropApp(gameId: string): Promise<void>;
  /** WC15: clears this game's local keys, seat, registry entry and game-app cache once the session is final. */
  cleanup(gameId: string, options?: { revoked?: boolean; secret?: string }): Promise<void>;
  /** One `command` call on the named app; the transport adds `v`. Throws `CallError`. */
  command(appName: string, request: CallRequest<"command">): Promise<CommandResponseLoose>;
  /** One `saveCard` call on the named app; the transport adds `v`. Throws `CallError`. */
  saveCard(appName: string, request: CallRequest<"saveCard">): Promise<CallResponse<"saveCard">>;
  /** Forces a new App Check token and ID token. */
  refreshTokens(appName: string): Promise<unknown>;
  uuid(): string;
  random(): number;
  now(): number;
  /** The tab's `sessionStorage`, guarded. */
  session: SafeStorage;
};
export type GameTarget = { gameId: string; kind: "seat" | "host" | "spectator"; appName: string; playerId?: string; secret?: string };

const CONFIRM_MS = 8_000;
const IDLE_POLL_MS = 120_000;
const ERRORED_POLL_MS = 30_000;
const isDenied = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "permission-denied";

/**
 * One open game (LLD 7 sections 2.3, 4): its view listener, server polls, backoff and denial probes, and the only writer of
 * its store. It disposes itself when its session stops being `live`. Everything outside the process comes from `deps`.
 */
export class GameSession {
  readonly gameId: string;
  readonly kind: GameTarget["kind"];
  /** The Firebase app to call through. */
  readonly appName: string;
  /** The seat this session was opened for; a different one means the seat was switched. */
  readonly playerId: string | undefined;
  /** The seat secret this tab opened with, for a conditional forget on revocation (WC15). */
  readonly secret: string | undefined;
  private readonly writer = createStore(initialGameState);
  readonly store: Pick<Store<GameState>, "get" | "subscribe"> = this.writer;
  private readonly controller = new AbortController();
  /** Aborted on dispose. */
  readonly signal: AbortSignal = this.controller.signal;

  private readonly client: ReturnType<typeof createCommandClient>;
  /** Commands this tab has sent and not yet settled; a snapshot during one is held for the response (the cause race). */
  readonly inFlight = createStore({ count: 0 });
  /** What each command slot is doing. */
  readonly commands: Pick<Store<{ slots: Partial<Record<Slot, SlotState>> }>, "get" | "subscribe">;

  private path: string | undefined;
  private unlisten: (() => void) | undefined;
  private allRoundsUnlisten: (() => void) | undefined;
  private retryTimer: (() => void) | undefined;
  private pollTimer: (() => void) | undefined;
  private confirmTimer: (() => void) | undefined;
  private readonly offs: (() => void)[];
  private readonly rounds: ReturnType<typeof createRoundWatcher>;
  private attempt = 0;
  /** A server read (listener or poll) has arrived. */
  private heard = false;
  private conn = { confirmFailed: false, errored: false, fromCache: false };
  /** WC15 runs once, after the session has become `gone` or `departed` (dispose has already fired). */
  private finalized = false;

  constructor(target: GameTarget, private readonly deps: GameDeps) {
    this.gameId = target.gameId;
    this.kind = target.kind;
    this.appName = target.appName;
    this.playerId = target.playerId;
    this.secret = target.secret;
    this.rounds = createRoundWatcher(deps, this.appName, this.gameId, (s) => this.readRound(s));
    this.client = createCommandClient(this, deps);
    this.commands = this.client.store;
    this.offs = [
      sessionStore.subscribe(() => {
        const next = sessionStore.get().sessions[this.gameId];
        if (next?.status !== "live") {
          this.dispose();
          // R1 (WC15): a revoked seat is final too; the name captured above survives the registry clear for NeedsLink.
          const revoked = next?.status === "needsLink" && next.reason === "revoked";
          if (next?.status === "gone" || next?.status === "departed" || revoked) void this.finalize(revoked);
        } else if (sessionStore.get().blocked) this.client.halt();
      }),
      deps.on("visibility", this.pollIfVisible),
      deps.on("pageshow", this.pollIfVisible),
      deps.on("online", () => (this.publish(), this.pollIfVisible(), this.client.online())),
      deps.on("offline", () => this.publish()),
    ];
    this.armPoll();
    void this.start();
  }

  /**
   * Sends one user intent (LLD 7 section 5). Resolves on a definitive answer, or `unconfirmed`; never rejects. It stays
   * pending while the slot is `still_trying`: drive spinners from `commands`, not from the promise.
   */
  send<T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Promise<Outcome> {
    // A listener snapshot can land before the response for the same command. Hold it for the response, so the own cause
    // and its screen change are not lost to a "remote" application (LLD 7 section 9.2).
    this.inFlight.set((s) => ({ count: s.count + 1 }));
    const pending = this.client.send(type, payload);
    const settle = () => this.inFlight.set((s) => ({ count: Math.max(0, s.count - 1) }));
    void pending.then(settle, settle);
    return pending;
  }

  /** The manual Retry: sends the slot's request again now, with the same key. */
  retry(slot: Slot): void {
    this.client.retry(slot);
  }

  /** The uid whose own docs this session reads: seat uid on the game app, host uid on the default app. */
  ownerUid(): Promise<string | null> {
    return this.deps.uid(this.appName).catch(() => null);
  }

  /** One snapshot listener on this session's app; closed by the returned function or on dispose. */
  listen(path: string, next: (s: Snap) => void, error: (e: unknown) => void): () => void {
    if (this.signal.aborted) return () => {};
    const off = this.deps.listen(this.appName, path, next, error);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      off();
      this.signal.removeEventListener("abort", close);
    };
    this.signal.addEventListener("abort", close, { once: true });
    return close;
  }

  /** One `saveCard` call on this session's app. Throws `CallError`. */
  saveCard(request: CallRequest<"saveCard">): Promise<CallResponse<"saveCard">> {
    return this.deps.saveCard(this.appName, request);
  }

  /** A timer on this session's injected clock; cancelled by the returned function or on dispose, and released when it fires. */
  after(ms: number, cb: () => void): () => void {
    if (this.signal.aborted) return () => {};
    let closed = false;
    let cancelTimer: (() => void) | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      cancelTimer?.();
      this.signal.removeEventListener("abort", close);
    };
    cancelTimer = this.deps.after(ms, () => {
      if (closed) return;
      close();
      cb();
    });
    this.signal.addEventListener("abort", close, { once: true });
    return close;
  }

  /** Refreshes both App Check and ID tokens on this session's app (LLD 7 section 3.3). */
  refreshTokens(): Promise<unknown> {
    return this.deps.refreshTokens(this.appName);
  }

  /** Reads an App Check token on this session's app; rejects when the probe fails. */
  appCheckToken(): Promise<unknown> {
    return this.deps.appCheckToken(this.appName);
  }

  /** Forces the seat token refresh and classifies the seat (LLD 7 section 3.3). */
  probeSeat(): Promise<"live" | "revoked" | "transient"> {
    return probeSeat(this.appName, this.deps.probe);
  }

  /** A command response (section 4.2), with the same side effects as a snapshot. A no-op once disposed. */
  applyCommandResult(r: { view: GameViewLoose; version: number }): void {
    if (this.signal.aborted) return;
    this.publish(applyCommandResult(this.writer.get(), r));
    this.rememberName(r.view);
    this.afterApply();
  }

  /** One server read through the poll path. Never rejects: the listener is what reports denials and outages. */
  resync(): Promise<void> {
    return this.poll().catch(() => {});
  }

  /**
   * Over follows the whole rounds collection once (LLD 7 section 4.1): the podium needs every round's texts, not one
   * one-shot read. A query error leaves the last good map; dispose detaches it with the single-doc watcher.
   */
  followAllRounds(): void {
    if (this.signal.aborted || this.allRoundsUnlisten) return;
    this.allRoundsUnlisten = this.deps.listenRounds(this.appName, this.gameId, (s) => this.readAllRounds(s), () => {});
  }

  dispose(): void {
    if (this.signal.aborted) return;
    this.controller.abort();
    for (const off of [this.unlisten, this.allRoundsUnlisten, this.retryTimer, this.pollTimer, this.confirmTimer, ...this.offs]) off?.();
    this.rounds.stop();
    this.client.halt();
  }

  /** Nothing is attached or probed before Auth has restored: on a re-created app that would read as revoked. */
  private async start(): Promise<void> {
    await this.deps.uid(this.appName).catch(() => null);
    if (this.signal.aborted) return;
    if (this.kind === "seat") this.offs.push(watchSeat(this.gameId, this.appName, this.deps.probe));
    await this.attach();
    this.pollIfVisible();
  }

  private async attach(): Promise<void> {
    const docId = this.kind === "spectator" ? "spectator" : await this.deps.uid(this.appName).catch(() => null);
    if (this.signal.aborted) return;
    if (!docId) return (this.markErrored(), this.scheduleRetry());
    this.path = viewPath(this.gameId, docId);
    this.unlisten = this.deps.listen(
      this.appName,
      this.path,
      (s) => this.read(s, s.fromCache ? "cache" : "server"),
      (e) => void this.onListenError(e),
    );
    // The 8 s run from the first attach, not from construction: until then there is nothing to read.
    if (!this.heard && !this.confirmTimer) this.armConfirm();
  }

  private async poll(): Promise<void> {
    if (this.signal.aborted || !this.path) return;
    this.read(await this.deps.read(this.appName, this.path), "poll");
  }

  private armConfirm(): void {
    this.confirmTimer = this.deps.after(CONFIRM_MS, () => void this.confirm());
  }

  /** Every view read: envelope, then the loose parse, then the version rule. `server` is a listener delivery. */
  private read(snap: Snap, src: ViewSource): void {
    if (this.signal.aborted) return;
    if (src === "server") {
      this.attempt = 0;
      this.conn.errored = false;
    }
    this.conn.fromCache = src === "cache";
    if (src !== "cache") {
      this.heard = true;
      this.conn.confirmFailed = false;
      this.confirmTimer?.();
      this.armPoll();
    }
    if (!snap.exists) {
      if (src === "cache") return this.publish();
      // Missing from the server: deleted. Marking it gone disposes this session; WC15 then clears its local state and cache.
      markGone(this.gameId);
      void this.finalize();
      return;
    }
    if (checkEnvelope(snap.data)) return blockApp("schema");
    const doc = ViewDocLooseSchema.safeParse(snap.data);
    if (!doc.success) return this.publish({ updateNeeded: true }); // keep the last view
    this.publish(applyViewDoc(this.writer.get(), doc.data, src));
    this.rememberName(doc.data.view);
    this.afterApply();
  }

  /** R1: the seat's own name, so a later revocation can keep "playing as X" after WC15 clears the registry entry. */
  private rememberName(view: GameViewLoose | null): void {
    if (this.kind !== "seat" || view === null || view.kind !== "live" || view.audience !== "player") return;
    const name = view.players.find((p) => p.id === view.you.playerId)?.name;
    if (name !== undefined) rememberSeatName(this.gameId, name);
  }

  private afterApply(): void {
    const { view } = this.writer.get();
    if (view?.audience === "departed") {
      markDeparted(this.gameId, view.reason);
      void this.finalize();
      return;
    }
    if (view) this.rounds.follow(view.resolved);
  }

  /** One guarded WC15 run; the session is already disposed by the `gone`/`departed` transition that called it. */
  private async finalize(revoked = false): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    await this.deps.cleanup(this.gameId, revoked ? { revoked: true, ...(this.secret !== undefined && { secret: this.secret }) } : {}).catch(() => {});
  }

  private readRound(snap: Snap): void {
    if (this.signal.aborted) return;
    if (checkEnvelope(snap.data)) return blockApp("schema");
    const doc = RoundDocLooseSchema.safeParse(snap.data);
    if (!doc.success) return this.publish({ updateNeeded: true });
    this.publish({ rounds: new Map(this.writer.get().rounds).set(doc.data.round, doc.data) });
  }

  /** A whole query delivery: envelope check, loose parse, keyed by `round`. Any bad doc keeps the last good map. */
  private readAllRounds(snap: RoundListSnap): void {
    if (this.signal.aborted) return;
    const all = new Map<number, RoundDocLoose>();
    for (const doc of snap.docs) {
      if (!doc.exists) continue;
      if (checkEnvelope(doc.data)) return blockApp("schema");
      const parsed = RoundDocLooseSchema.safeParse(doc.data);
      if (!parsed.success) return this.publish({ updateNeeded: true });
      all.set(parsed.data.round, parsed.data);
    }
    this.publish({ allRounds: all });
  }

  private publish(patch: Partial<GameState> = {}): void {
    if (this.signal.aborted) return;
    const hasView = (patch.view ?? this.writer.get().view) !== null;
    this.writer.set({ ...patch, conn: connState({ online: this.deps.online(), hasView, ...this.conn }) });
  }

  private readonly pollIfVisible = (): void => {
    if (this.deps.visible()) void this.resync();
  };

  /** Polls after 120 s without a server read, or every 30 s while the listener is down. */
  private armPoll(): void {
    this.pollTimer?.();
    this.pollTimer = this.deps.after(this.conn.errored ? ERRORED_POLL_MS : IDLE_POLL_MS, () => (this.armPoll(), this.pollIfVisible()));
  }

  /** No server read within 8 s: ask for one; if that fails too, say offline. A denial is an answer, not offline. */
  private async confirm(): Promise<void> {
    if (this.heard) return;
    if (!this.deps.visible()) return this.armConfirm(); // a hidden tab does not poll: try again later
    try {
      await this.poll();
    } catch (e) {
      if (isDenied(e) || this.heard) return;
      this.conn.confirmFailed = true;
      this.publish();
    }
  }

  private markErrored(): void {
    const first = !this.conn.errored;
    this.conn.errored = true;
    if (first) this.armPoll(); // only on the change: re-attempts must not keep pushing the poll back
    this.publish();
  }

  /** LLD 7 sections 3.1 and 3.3: a denial is App Check, a revoked seat, or an outage to back off from. */
  private async onListenError(error: unknown): Promise<void> {
    if (this.signal.aborted) return;
    this.unlisten?.();
    this.markErrored();
    if (isDenied(error)) {
      // Disposed meanwhile: raise no block, and probe nothing, which would re-create a deleted app.
      const token = () => this.deps.appCheckToken(this.appName).catch((e: unknown) => (this.signal.aborted ? undefined : Promise.reject(e)));
      if (!(await probeAppCheck(token)) || this.signal.aborted) return; // a failed probe raised the block
      if (this.kind === "seat" && (await probeSeat(this.appName, this.deps.probe)) === "revoked") {
        if (!this.signal.aborted) markNeedsLink(this.gameId, "revoked");
        return;
      }
      if (this.kind === "spectator") this.publish({ spectatorUnavailable: true });
    }
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.signal.aborted) return;
    this.retryTimer = this.deps.after(backoffMs(this.attempt++), () => void this.attach());
  }
}

const HOLD_MS = 30_000;
export type GameHolds = {
  /** Keeps the game open until the returned release is called. */
  hold(gameId: string): () => void;
  get(gameId: string): GameSession | null;
  subscribe(listener: () => void): () => void;
};

/**
 * The open games, one `GameSession` each while its session is `live` and a route holds it. 30 s after the last release the
 * session is disposed and the `game-{id}` app deleted (LLD 7 section 3.1); a new hold within that time cancels it.
 */
export function createGameHolds(deps: GameDeps): GameHolds {
  type Entry = { holders: number; session: GameSession | null; unwatch: () => void; cancelExpiry?: (() => void) | undefined };
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((l) => l());

  const open = (gameId: string) => {
    const entry = entries.get(gameId);
    const s = sessionStore.get().sessions[gameId];
    if (!entry || s?.status !== "live") return;
    if (entry.session && !entry.session.signal.aborted) {
      // A confirmed seat switch keeps the status live but changes the player: re-open so the listener follows the new seat.
      if (entry.session.kind === s.kind && entry.session.appName === s.appName && entry.session.playerId === s.playerId) return;
      entry.session.dispose();
    }
    entry.session = new GameSession({ gameId, kind: s.kind, appName: s.appName, ...(s.playerId !== undefined && { playerId: s.playerId }), ...(s.secret !== undefined && { secret: s.secret }) }, deps);
    changed();
  };

  const expire = (gameId: string, entry: Entry) => {
    entry.unwatch();
    entry.session?.dispose();
    entries.delete(gameId);
    changed();
    void deps.dropApp(gameId).catch(() => {});
  };

  return {
    hold(gameId) {
      const entry = entries.get(gameId) ?? { holders: 0, session: null, unwatch: sessionStore.subscribe(() => open(gameId)) };
      entries.set(gameId, entry);
      entry.holders++;
      entry.cancelExpiry?.();
      open(gameId);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--entry.holders === 0) entry.cancelExpiry = deps.after(HOLD_MS, () => expire(gameId, entry));
      };
    },
    get: (gameId) => entries.get(gameId)?.session ?? null,
    subscribe: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
  };
}

/** Null where there is no data layer (route tests that only seed session states). `App` provides the real one. */
export const GameHoldsContext = createContext<GameHolds | null>(null);
export const GameContext = createContext<GameSession | null>(null);

export function useGameSession(): GameSession {
  const session = useContext(GameContext);
  if (!session) throw new Error("no game is open here");
  return session;
}
export function useCommand(slot: Slot): SlotState | undefined {
  return useStore(useGameSession().commands, (s) => s.slots[slot]);
}

/** How many commands this tab has sent and not yet settled (the listener-first cause race). */
export function useOwnPending(): number {
  return useStore(useGameSession().inFlight, (s) => s.count);
}
/** `select` must return a stable value for an unchanged state (`useSyncExternalStore`). */
export function useGame<T>(select: (s: GameState) => T): T {
  return useStore(useGameSession().store, select);
}
