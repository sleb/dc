// The Reduce motion setting (LLD 7 sections 6.1 and 9.1): `dc.reduceMotion` is "on" or "off", absent reads as off, and a
// malformed value reads as off. The media query is the hook's business (`table/useReducedMotion.ts`), not this file's.
import { keys, safeLocal, type SafeStorage } from "./storage";

/** Everyone who reads the setting is told when it changes, so a mounted table follows the Me toggle without a reload. */
const listeners = new Set<() => void>();
export const subscribeReduceMotion = (fn: () => void): (() => void) => (listeners.add(fn), () => void listeners.delete(fn));

export const readReduceMotion = (local: Pick<SafeStorage, "get"> = safeLocal): boolean => local.get(keys.reduceMotion) === "on";

export function setReduceMotion(on: boolean, local: Pick<SafeStorage, "set"> = safeLocal): void {
  local.set(keys.reduceMotion, on ? "on" : "off");
  for (const fn of [...listeners]) fn();
}
