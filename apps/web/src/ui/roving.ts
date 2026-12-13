// Roving tabindex for a radio group (LLD 7 section 9.2): one tab stop, arrows move focus only, Space and Enter stay with the
// native button. Hand uses it now; the Judge reveal adopts it in 6.7.
import { useRef, type KeyboardEvent } from "react";

const STEP: Record<string, 1 | -1> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/** The index an arrow key moves focus to, wrapping at both ends; null for any other key. */
export function nextIndex(key: string, from: number, count: number): number | null {
  const step = STEP[key];
  if (step === undefined || count <= 0) return null;
  return (from + step + count) % count;
}

/** `stop` is the one index with `tabIndex` 0: the selected card, else the first. Spread `item(i)` onto each radio. */
export function useRovingRadios(count: number, selectedIndex: number) {
  const nodes = useRef<Array<HTMLElement | null>>([]);
  const stop = selectedIndex >= 0 && selectedIndex < count ? selectedIndex : 0;
  const item = (i: number) => ({
    tabIndex: i === stop ? 0 : -1,
    ref: (el: HTMLElement | null) => void (nodes.current[i] = el),
    onKeyDown: (e: KeyboardEvent) => {
      const to = nextIndex(e.key, i, count);
      if (to === null) return;
      e.preventDefault(); // a radio button's arrows would otherwise scroll the page; no other key is touched
      nodes.current[to]?.focus();
    },
  });
  return { item };
}
