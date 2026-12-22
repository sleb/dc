// Focus on an own screen change (LLD 7 section 9.2): only the viewer's own confirm/pick/finish moves focus, and only to
// the new screen's `<h1 tabindex="-1">`. A remote change never steals focus, and a first mount focuses nothing.
import type { ChangeCause } from "./viewReducer";

export function shouldMoveFocus(previous: string | null, next: string | null, cause: ChangeCause): boolean {
  return previous !== null && next !== null && previous !== next && cause === "own";
}

/** The screen's heading, which lives in the table scene's header bar (#228), found by its screen key. */
const headingFor = (key: string): HTMLElement | null => document.querySelector<HTMLElement>(`h1[data-heading-for="${key}"]`);

/** Focuses the screen's heading. Does nothing when the screen has no heading. */
export function focusScreenHeading(key: string): void {
  const heading = headingFor(key);
  heading?.focus();
}

/**
 * `focusScreenHeading` for a screen that may mount after the own action's commit (a lazy screen behind its Loading fallback):
 * focuses the heading now, or when it first appears. The returned cancel ends the wait; the next own move and the unmount call it.
 */
export function focusScreenHeadingWhenReady(key: string): () => void {
  const go = () => {
    const heading = headingFor(key);
    heading?.focus();
    return heading;
  };
  const watch = new MutationObserver(() => go() && watch.disconnect());
  if (!go()) watch.observe(document.body, { childList: true, subtree: true });
  return () => watch.disconnect();
}
