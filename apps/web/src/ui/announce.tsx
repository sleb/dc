// One announcement channel per surface (LLD 7 section 9.2): a route shell owns the region for non-dialog surfaces, and
// an open Dialog owns its own region inside the modal. `useAnnouncer` clears the region and writes the new line on the
// next tick, so a repeat of the same line is still a DOM change and cannot be dropped by React's bail-out.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export const AnnounceContext = createContext<(message: string) => void>(() => {});

export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}

export function useAnnouncer(): { message: string; announce: (message: string) => void } {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const announce = useCallback((next: string) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setMessage("");
    timer.current = setTimeout(() => {
      timer.current = null;
      if (mounted.current) setMessage(next);
    }, 0);
  }, []);

  return { message, announce };
}
