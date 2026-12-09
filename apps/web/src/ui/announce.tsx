// One announcement channel per game route shell (LLD 7 section 9.2): the shell owns the single LiveRegion and controls
// announce through it. A control outside a provider still works; its announcement is a no-op.
import { createContext, useContext } from "react";

export const AnnounceContext = createContext<(message: string) => void>(() => {});

export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}
