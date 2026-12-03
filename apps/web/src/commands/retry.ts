export type Failure = "auth" | "outdated" | "bug" | "limit";
export type Phase = "pending" | "backoff" | "still_trying";
export type Settled<R> = { value: R } | { failure: Failure };
export type RetryDeps = { after(ms: number, cb: () => void): () => void; random(): number; online(): boolean };

export const classify = (_error: unknown): Failure | "transient" | "internal" => "bug";
export function retryLoop<R>(_attempt: () => Promise<R>, _settled: (s: Settled<R>) => void, _phase: (p: Phase) => void, _deps: RetryDeps): { kick(): void; cancel(): void } {
  return { kick() {}, cancel() {} };
}
