import { markNeedsLink } from "./sessionStore";

export type ProbeResult = "live" | "revoked" | "transient";
export type ProbeDeps = {
  /** `getIdToken(true)` on the named app's current user. */
  forceRefresh(appName: string): Promise<unknown>;
  onVisible(cb: () => void): () => void;
  onOnline(cb: () => void): () => void;
};
const REVOKED = new Set(["auth/user-token-expired", "auth/user-disabled", "auth/user-not-found", "auth/invalid-user-token"]);

/** Only these four codes mean a reissued or removed seat; anything else (a network error, an unknown code) is transient. */
export const classifyAuthError = (code: string): "revoked" | "transient" => (REVOKED.has(code) ? "revoked" : "transient");

export async function probeSeat(appName: string, deps: ProbeDeps): Promise<ProbeResult> {
  try {
    await deps.forceRefresh(appName);
    return "live";
  } catch (e) {
    return classifyAuthError(typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
  }
}

/** LLD 7 section 3.3(a): Firebase never calls the `onIdTokenChanged` error callback for a failed refresh, so probe explicitly. */
export function watchSeat(gameId: string, appName: string, deps: ProbeDeps): () => void {
  // Only the newest probe of a live watcher may act: an old answer must not revoke a session redeemed since.
  let latest = 0;
  const run = () => {
    const mine = ++latest;
    void probeSeat(appName, deps).then((r) => mine === latest && r === "revoked" && markNeedsLink(gameId, "revoked"));
  };
  run();
  const offs = [deps.onVisible(run), deps.onOnline(run)];
  return () => {
    latest++;
    offs.forEach((off) => off());
  };
}

/** LLD 7 section 3.3(b): `seat_revoked` goes straight to NeedsLink; no detail probes; any other detail is an ordinary rejection. */
export async function onNotAuthorized(gameId: string, appName: string, detail: string | undefined, deps: ProbeDeps): Promise<void> {
  if (detail === "seat_revoked" || (detail === undefined && (await probeSeat(appName, deps)) === "revoked")) markNeedsLink(gameId, "revoked");
}
