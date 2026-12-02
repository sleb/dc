export type ProbeResult = "live" | "revoked" | "transient";
export type ProbeDeps = {
  forceRefresh(appName: string): Promise<unknown>;
  onVisible(cb: () => void): () => void;
  onOnline(cb: () => void): () => void;
};
export function classifyAuthError(_code: string): "revoked" | "transient" {
  throw new Error("not implemented");
}
export function probeSeat(_appName: string, _deps: ProbeDeps): Promise<ProbeResult> {
  throw new Error("not implemented");
}
export function watchSeat(_gameId: string, _appName: string, _deps: ProbeDeps): () => void {
  throw new Error("not implemented");
}
/** A callable or command answered NOT_AUTHORIZED; `detail` is the rejection's detail, if any (LLD 7 section 3.3). */
export function onNotAuthorized(_gameId: string, _appName: string, _detail: string | undefined, _deps: ProbeDeps): Promise<void> {
  throw new Error("not implemented");
}
