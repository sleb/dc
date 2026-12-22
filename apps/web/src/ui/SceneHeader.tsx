// The table scene's header bar (LLD 7 sections 7.1a and 9.2, #228): the banner landmark above the standings band. It holds the
// slot the screen's heading is portalled into (`SceneHeading`), then the Host console icon link (host only) and the My seat
// icon link (seated players), each a 44 px target. Presentational: `GameBody` decides which links apply and owns the slot.
import type { ReactNode } from "react";
import { Link } from "wouter";
import { t } from "../i18n/t";

/** One 44 px icon link; the svg is decorative, so the accessible name is the label. */
function IconLink({ href, label, kind, children }: { href: string; label: string; kind: string; children: ReactNode }) {
  return (
    <Link href={href} {...{ [`data-scene-${kind}`]: "" }} aria-label={label} className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="size-6">{children}</svg>
    </Link>
  );
}

export function SceneHeader({ seatHref, hostHref, slotRef }: { seatHref: string | undefined; hostHref: string | undefined; slotRef: (el: HTMLElement | null) => void }) {
  return (
    <header data-scene-bar className="flex items-center gap-1 px-4">
      <div ref={slotRef} data-scene-heading-slot className="flex min-w-0 grow items-center justify-between gap-2" />
      {hostHref && (
        <IconLink href={hostHref} label={t("screen.hostConsole")} kind="host">
          <path d="M12 3 4 6v6c0 4.5 3.2 7.8 8 9 4.8-1.2 8-4.5 8-9V6zm-3 9 2 2 4-4" />
        </IconLink>
      )}
      {seatHref && (
        <IconLink href={seatHref} label={t("screen.me")} kind="seat">
          <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21c0-4 3.6-7 8-7s8 3 8 7" />
        </IconLink>
      )}
    </header>
  );
}
