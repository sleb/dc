// The host console's two callables (LLD 7 section 7.5): `deleteGame` and `reissueRejoinLink`. They are not `command`
// commands, so the command client's store does not hold them; these helpers add the one rule each needs. Delete is retried
// under one key and its repeat `NOT_FOUND` is success (API15). Reissue rotates a secret, so it is sent exactly once: an
// unknown outcome is never replayed (LLD 4 section 6.1).
import type { Message } from "./client";
import { errorCopy } from "./errorCopy";
import type { Failure, Phase } from "./retry";
import { classify, retryLoop } from "./retry";
import type { CallRequest, CallResponse } from "../firebase/callable";
import { blockApp } from "../session/sessionStore";

export type HostMessage = { key: Message["key"] | "host.reissueRetry"; params?: Record<string, string | number> };

export type HostOutcome =
  | { kind: "applied"; rejoinUrl?: string }
  | { kind: "rejected"; reason: string; detail?: string; message: Message; retryAfterMs?: number }
  | { kind: "failed"; message: HostMessage };

export type HostDeps = {
  uuid(): string;
  after(ms: number, cb: () => void): () => void;
  random(): number;
  online(): boolean;
  deleteGame(req: CallRequest<"deleteGame">): Promise<CallResponse<"deleteGame">>;
  reissueRejoinLink(req: CallRequest<"reissueRejoinLink">): Promise<CallResponse<"reissueRejoinLink">>;
};

const FAILURE_COPY: Record<Failure, Message["key"]> = {
  auth: "command.signIn",
  bug: "command.bug",
  limit: "command.limit",
  outdated: "blocked.outdated.title",
};
/** The same floor the command client uses when a RATE_LIMITED body names no window. */
const MIN_RETRY_AFTER_MS = 1000;

/** A definitive rejection body as copy + the server's window, so no screen ever renders a literal `{seconds}`. */
function rejection(reason: string, detail: string | undefined, windowMs?: number, context?: "reissue"): Extract<HostOutcome, { kind: "rejected" }> {
  const retryAfterMs = reason === "RATE_LIMITED" ? (windowMs ?? MIN_RETRY_AFTER_MS) : undefined;
  const message: Message = { key: errorCopy(reason, detail, context), ...(retryAfterMs === undefined ? {} : { params: { seconds: Math.ceil(retryAfterMs / 1000) } }) };
  return { kind: "rejected", reason, ...(detail !== undefined && { detail }), message, ...(retryAfterMs !== undefined && { retryAfterMs }) };
}

/** One delete intent: a key is minted here and every retry sends it. Resolves on a definitive answer only. */
export function deleteGame(gameId: string, deps: HostDeps, onPhase: (phase: Phase) => void = () => {}): { promise: Promise<HostOutcome>; cancel(): void; kick(): void } {
  const idempotencyKey = deps.uuid();
  let settle!: (outcome: HostOutcome) => void;
  const promise = new Promise<HostOutcome>((resolve) => (settle = resolve));
  const loop = retryLoop(
    () => deps.deleteGame({ gameId, idempotencyKey }),
    (settled) => {
      if (!("failure" in settled)) {
        const res = settled.value;
        // The success arm, and a repeat whose first attempt already hid the game: both mean deleting (API15).
        if (res.ok || res.reason === "NOT_FOUND") return settle({ kind: "applied" });
        // The response body carries the same gate as the thrown `CLIENT_OUTDATED` (LLD 7 section 8.5, WC11).
        if (res.reason === "CLIENT_OUTDATED") {
          blockApp("outdated");
          return settle({ kind: "failed", message: { key: "blocked.outdated.title" } });
        }
        const retryAfterMs = res.reason === "RATE_LIMITED" ? (res.retryAfterMs ?? MIN_RETRY_AFTER_MS) : undefined;
        const message: Message = {
          key: errorCopy(res.reason, res.detail),
          ...(retryAfterMs === undefined ? {} : { params: { seconds: Math.ceil(retryAfterMs / 1000) } }),
        };
        return settle({ kind: "rejected", reason: res.reason, ...(res.detail !== undefined && { detail: res.detail }), message, ...(retryAfterMs !== undefined && { retryAfterMs }) });
      }
      if (settled.failure === "outdated") blockApp("outdated");
      settle({ kind: "failed", message: { key: FAILURE_COPY[settled.failure] } });
    },
    onPhase,
    deps,
  );
  return { promise, cancel: () => loop.cancel(), kick: () => loop.kick() };
}

/** One reissue: no retry, no replay. Only a transient/unknown outcome uses the "reissue again" copy. */
export async function reissueLink(gameId: string, playerId: string, deps: HostDeps): Promise<HostOutcome> {
  try {
    const res = await deps.reissueRejoinLink({ gameId, playerId });
    if (res.ok) return { kind: "applied", rejoinUrl: res.rejoinUrl };
    if (res.reason === "CLIENT_OUTDATED") {
      blockApp("outdated");
      return { kind: "failed", message: { key: "blocked.outdated.title" } };
    }
    return rejection(res.reason, res.detail, res.retryAfterMs, "reissue");
  } catch (e) {
    const kind = classify(e);
    if (kind === "outdated") blockApp("outdated");
    const failure = kind === "transient" || kind === "internal" ? null : kind;
    return { kind: "failed", message: { key: failure === null ? "host.reissueRetry" : FAILURE_COPY[failure] } };
  }
}
