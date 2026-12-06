// The two non-blocking version signals of LLD 7 sections 8.4 and 8.5: a callable response `sv` above ours, and the
// service worker's "update available" prompt. Neither ever blocks the app or drops the last good view.
import { CONTRACT_V } from "@dc/contracts";
import { createStore, useStore } from "../lib/store";

export type VersionState = { soft: number | null; needRefresh: boolean; offlineReady: boolean };
const initial: VersionState = { soft: null, needRefresh: false, offlineReady: false };

export const versionStore = createStore<VersionState>(initial);
/** The highest soft version dismissed; a later, higher version still raises the banner. */
let dismissedAt = 0;
let updater: () => Promise<void> = async () => {};

export const useVersionState = (): VersionState => useStore(versionStore, (s) => s);

/** LLD 7 section 8.5: `sv` above ours is a soft warning; null, absent and non-numeric values are ignored. */
export function raiseSv(sv: unknown): void {
  if (typeof sv !== "number" || !Number.isFinite(sv)) return;
  if (sv <= CONTRACT_V || sv <= dismissedAt) return;
  versionStore.set({ soft: sv });
}

export function dismissSv(): void {
  const { soft } = versionStore.get();
  if (soft !== null) dismissedAt = soft;
  versionStore.set({ soft: null });
}

export function setNeedRefresh(value: boolean): void {
  versionStore.set({ needRefresh: value });
}

export function setOfflineReady(value: boolean): void {
  versionStore.set({ offlineReady: value });
}

/** Called by `sw/register.ts`: the virtual plugin's `updateSW(true)`. */
export function setUpdater(fn: () => Promise<void>): void {
  updater = fn;
}

export async function applyUpdate(): Promise<void> {
  await updater().catch(() => {});
}

/** LLD 7 section 8.4: ask the browser for a worker update, at most as often as the events that call it. */
export async function requestRegistrationUpdate(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.update();
  } catch {
    // A browser without a worker, or a failed update check, is not an app error.
  }
}

export function resetVersion(): void {
  dismissedAt = 0;
  updater = async () => {};
  versionStore.set(initial);
}
