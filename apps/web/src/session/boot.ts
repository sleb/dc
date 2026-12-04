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
/** A rejoin link pasted into an open tab changes only the hash, so no page load runs boot: reload to run it. */
export function reloadOnRejoinLink(win: { location: BootLocation & { reload(): void }; addEventListener(type: "hashchange", cb: () => void): void }): void {
  win.addEventListener("hashchange", () => {
    if (parseRejoinLink(win.location.pathname, win.location.hash)) win.location.reload();
  });
}
export const getPendingRejoin = (): PendingRejoin | null => pending;
export const clearPendingRejoin = (): void => void (pending = null);
/** A pasted link is held like a captured one: in module memory, never in the URL or storage. */
export const setPendingRejoin = (link: PendingRejoin): void => void (pending = link);

/** A pasted personal link from any origin, or the bare secret when the game is already known. */
export function parsePastedLink(text: string, gameId?: string): PendingRejoin | null {
  const value = text.trim();
  if (gameId && /^[A-Za-z0-9_-]{22}$/.test(value)) return { gameId, secret: value };
  try {
    const url = new URL(value);
    return parseRejoinLink(url.pathname, url.hash);
  } catch {
    return null;
  }
}
