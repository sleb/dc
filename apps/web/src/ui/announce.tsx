// One announcement channel per surface (LLD 7 section 9.2): a route shell owns the region for non-dialog surfaces, and
// an open Dialog owns its own region inside the modal. Every `useAnnouncer` registers its writer on a module-level stack;
// `announce` writes to the top one, so a route-level announcement while a dialog is open lands in the dialog rather than
// the cleared route shell. A writer clears its region and writes the new line on the next tick, so a repeat of the same
// line is still a DOM change and cannot be dropped by React's bail-out.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

type Sink = (message: string) => void;
const activeSinks: Sink[] = [];

export const AnnounceContext = createContext<(message: string) => void>(() => {});
/** Clears a surface's own region, bypassing the active-sink stack (a Dialog clears its parent shell on open). */
export const ClearContext = createContext<() => void>(() => {});

export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}

export function useClear(): () => void {
  return useContext(ClearContext);
}

export function useAnnouncer(): { message: string; announce: (message: string) => void; clear: () => void } {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const write = useCallback((next: string) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setMessage("");
    timer.current = setTimeout(() => {
      timer.current = null;
      if (mounted.current) setMessage(next);
    }, 0);
  }, []);

  useEffect(() => {
    mounted.current = true;
    activeSinks.push(write);
    return () => {
      mounted.current = false;
      const i = activeSinks.lastIndexOf(write);
      if (i >= 0) activeSinks.splice(i, 1);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [write]);

  const announce = useCallback((next: string) => (activeSinks.at(-1) ?? write)(next), [write]);
  const clear = useCallback(() => write(""), [write]);

  return { message, announce, clear };
}
