// The retry table of LLD 7 section 5.2 (LLD 5 section 6.5): one request, repeated until a definitive answer. The loop knows
// nothing about the request; `attempt` sends the same one every time.
import { CallError } from "../firebase/callable";

export type Failure = "auth" | "outdated" | "bug" | "limit";
export type Phase = "pending" | "backoff" | "still_trying";
export type Settled<R> = { value: R } | { failure: Failure };
export type RetryDeps = { after(ms: number, cb: () => void): () => void; random(): number; online(): boolean };

const DELAYS = [500, 1000, 2000, 4000, 8000];
const TRANSIENT = new Set(["functions/aborted", "functions/unavailable", "functions/deadline-exceeded"]);
const DEFINITIVE: Record<string, Failure> = { "functions/unauthenticated": "auth", "functions/invalid-argument": "bug", "functions/resource-exhausted": "limit" };

/** Anything unrecognised, an unparseable response included, is treated as `internal`: the outcome is unknown. */
export function classify(error: unknown): Failure | "transient" | "internal" {
  if (!(error instanceof CallError)) return "internal";
  if (error.code === "functions/failed-precondition" && (error.details as { reason?: unknown } | undefined)?.reason === "CLIENT_OUTDATED") return "outdated";
  return TRANSIENT.has(error.code) ? "transient" : (DEFINITIVE[error.code] ?? "internal");
}

/**
 * Starts at once. Transient failures back off with full jitter, five times, then wait in `still_trying`. `internal` is also
 * how the SDK reports a failed fetch: offline it counts as transient, online it is retried once after 1 s. `settled` is
 * called at most once, and never after `cancel`. `kick` (manual Retry, `online`) sends now unless a send is in flight.
 */
export function retryLoop<R>(attempt: () => Promise<R>, settled: (s: Settled<R>) => void, phase: (p: Phase) => void, deps: RetryDeps): { kick(): void; cancel(): void } {
  let current: Phase = "pending";
  let cancelled = false;
  let retries = 0;
  let retriedInternal = false;
  let timer: (() => void) | undefined;
  const enter = (p: Phase) => phase((current = p));

  const wait = (ms: number | undefined) => {
    if (ms === undefined) return enter("still_trying");
    enter("backoff");
    timer = deps.after(ms, run);
  };
  const failed = (error: unknown) => {
    const kind = classify(error);
    if (kind === "internal" && deps.online()) {
      const first = !retriedInternal;
      retriedInternal = true;
      return wait(first ? 1000 : undefined);
    }
    if (kind !== "transient" && kind !== "internal") return settled({ failure: kind });
    const delay = DELAYS[retries++];
    wait(delay === undefined ? undefined : deps.random() * delay);
  };
  const run = () => {
    timer?.();
    enter("pending");
    void attempt().then(
      (value) => void (cancelled || settled({ value })),
      (error) => void (cancelled || failed(error)),
    );
  };
  run();

  return {
    kick() {
      if (cancelled || current === "pending") return;
      if (current === "still_trying") [retries, retriedInternal] = [0, false];
      run();
    },
    cancel() {
      cancelled = true;
      timer?.();
    },
  };
}
