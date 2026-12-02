export type BootLocation = { pathname: string; search: string; hash: string };
export type BootHistory = { replaceState(data: unknown, unused: string, url?: string | null): void };
export type PendingRejoin = { gameId: string; secret: string };
export function parseRejoinLink(_pathname: string, _hash: string): PendingRejoin | null {
  throw new Error("not implemented");
}
export function captureBoot(_location: BootLocation, _history: BootHistory): void {
  throw new Error("not implemented");
}
export function getPendingRejoin(): PendingRejoin | null {
  throw new Error("not implemented");
}
export function clearPendingRejoin(): void {
  throw new Error("not implemented");
}
