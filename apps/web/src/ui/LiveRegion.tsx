// The one polite live region for remote turn and result changes (LLD 7 section 9.2). It announces; it does not move focus.
import type { ReactNode } from "react";

export function LiveRegion({ children }: { children?: ReactNode }) {
  return <div aria-live="polite" role="status" className="sr-only">{children}</div>;
}
