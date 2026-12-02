export type BootLocation = { pathname: string; search: string; hash: string };
export type BootHistory = { replaceState(data: unknown, unused: string, url?: string | null): void };
export type PendingRejoin = { gameId: string; secret: string };

let pending: PendingRejoin | null = null;

export function parseRejoinLink(pathname: string, hash: string): PendingRejoin | null {
  const k = /^#k=([A-Za-z0-9_-]{22})$/.exec(hash);
  const g = /^\/g\/([A-Za-z0-9]{20})\/?$/.exec(pathname);
  return k && g ? { gameId: g[1]!, secret: k[1]! } : null;
}

/** Runs synchronously in main.tsx before React mounts (LLD 7 section 2.4). The secret lives in module memory only. */
export function captureBoot(location: BootLocation, history: BootHistory): void {
  pending = parseRejoinLink(location.pathname, location.hash);
  if (location.hash && !pending) history.replaceState(null, "", location.pathname + location.search);
}
export const getPendingRejoin = (): PendingRejoin | null => pending;
export const clearPendingRejoin = (): void => void (pending = null);
