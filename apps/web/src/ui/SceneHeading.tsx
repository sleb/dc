// A table screen's title and subtitle (LLD 7 sections 7.2 and 9.2, #228). On a table scene they are portalled into the header
// bar's slot, so the screen itself repeats no heading; with no scene (a screen mounted alone) they render in place.
// The context is `undefined` outside a scene, `null` while the scene's slot has not mounted yet, then the slot element.
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const SceneHeaderContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * `screen` is the `data-screen` key the heading belongs to (focus moves to `h1[data-heading-for]`, `game/focus.ts`). `children` is
 * trailing content in the same row (Write's Saved chip). The subtitle is plain text, not a live region.
 */
export function SceneHeading({ screen, title, subtitle, children }: { screen: string; title: string; subtitle?: string | null; children?: ReactNode }) {
  const slot = useContext(SceneHeaderContext);
  if (slot === null) return null;
  const heading = (
    <>
      <div className="min-w-0">
        <h1 tabIndex={-1} data-heading-for={screen} className="truncate text-lg leading-6 font-semibold">{title}</h1>
        {subtitle !== undefined && subtitle !== null && <p data-scene-subtitle className="truncate text-sm leading-5 text-muted">{subtitle}</p>}
      </div>
      {children}
    </>
  );
  return slot === undefined ? heading : createPortal(heading, slot);
}
