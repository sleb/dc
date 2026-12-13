// The one hook that answers "should motion play?" (LLD 7 sections 7.1a and 9.1): the system `prefers-reduced-motion` media
// query OR the `dc.reduceMotion` setting. 6.6 and 6.7 read this and nothing else; no other file queries the media or the key.
import { useSyncExternalStore } from "react";
import { readReduceMotion, subscribeReduceMotion } from "../lib/reduceMotion";

const QUERY = "(prefers-reduced-motion: reduce)";
const media = (): MediaQueryList | null => (typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null);

function subscribe(onChange: () => void): () => void {
  const list = media();
  list?.addEventListener("change", onChange);
  const unsubscribe = subscribeReduceMotion(onChange);
  return () => {
    list?.removeEventListener("change", onChange);
    unsubscribe();
  };
}
const snapshot = (): boolean => (media()?.matches ?? false) || readReduceMotion();

export const useReducedMotion = (): boolean => useSyncExternalStore(subscribe, snapshot, () => false);
