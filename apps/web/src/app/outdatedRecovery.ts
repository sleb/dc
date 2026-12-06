// LLD 7 section 8.5: a page still outdated after one reload goes further than reloading again. The first reload asks the
// registration for an update and leaves a short-lived marker; a block that recurs inside that window unregisters the
// workers, deletes the origin caches, and reloads once more. The marker is consumed before that reload, so a third load
// cannot loop.
import { safeSession, type SafeStorage } from "../lib/storage";
import { requestRegistrationUpdate } from "./version";

export const OUTDATED_MARKER = "dc.outdatedReloadAt";
export const OUTDATED_WINDOW_MS = 60_000;

export type OutdatedDeps = {
  session: Pick<SafeStorage, "get" | "set" | "remove">;
  now(): number;
  update(): Promise<void>;
  registrations(): Promise<readonly { unregister(): Promise<boolean> }[]>;
  cacheNames(): Promise<string[]>;
  deleteCache(name: string): Promise<boolean>;
  reload(): void;
};

const realDeps = (): OutdatedDeps => ({
  session: safeSession,
  now: Date.now,
  update: requestRegistrationUpdate,
  registrations: async () => (await navigator.serviceWorker?.getRegistrations?.()) ?? [],
  cacheNames: () => caches.keys(),
  deleteCache: (name) => caches.delete(name),
  reload: () => window.location.reload(),
});

/** The Reload button: ask the worker to update, leave the marker, reload once. */
export async function reloadForOutdated(deps: OutdatedDeps = realDeps()): Promise<void> {
  deps.session.set(OUTDATED_MARKER, String(deps.now()));
  await deps.update().catch(() => {});
  deps.reload();
}

/** Runs on the block: a recent marker means the update reload did not fix it, so tear down and reload once more. */
export async function recoverOutdated(deps: OutdatedDeps = realDeps()): Promise<"teardown" | "none"> {
  const at = Number(deps.session.get(OUTDATED_MARKER));
  if (!Number.isFinite(at) || at === 0) return "none";
  deps.session.remove(OUTDATED_MARKER);
  if (deps.now() - at < 0 || deps.now() - at > OUTDATED_WINDOW_MS) return "none";
  try {
    await Promise.allSettled((await deps.registrations()).map((r) => r.unregister()));
  } catch {
    // A browser without workers, or a failed unregister, still gets the cache clear and reload.
  }
  try {
    await Promise.allSettled((await deps.cacheNames()).map((name) => deps.deleteCache(name)));
  } catch {
    // Above.
  }
  deps.reload();
  return "teardown";
}