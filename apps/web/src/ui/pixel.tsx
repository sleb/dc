// The M6 pixel start-screen primitives (#259, LLD 7 section 9.1): lazy-only, imported only by Home, Past games and Host
// home. Ink borders and hard offset shadows use --color-card-edge, raised surfaces use bg-seat (the pinned fg/muted
// pairs), labels are monospace uppercase at the 14 px type floor, and the current Games tab is gold on ink. No raw hex;
// ui/kit.tsx and the invite stay on the M5 kit.
import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { h } from "../i18n/lazyCopy";
import type { JoinPresentation } from "../screens/JoinForm";
import { Link } from "./kit";
import { useLocation } from "wouter";

export { Link, useLocation };

/** Shared class atoms kept in one place so the start screens never duplicate style strings. */
const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");
const INK_BORDER = "border-[3px] border-card-edge";
const HARD_SHADOW = "shadow-[0_3px_0_var(--color-card-edge)]";
const MONO_LABEL = "font-mono text-sm font-bold uppercase";
const RAISED = cx("bg-seat", INK_BORDER, HARD_SHADOW);

/** The form-row label used by the host create form. */
export const PIXEL_ROW = cx("flex min-h-11 items-center gap-3", MONO_LABEL);

export function Screen({ id, children }: { id: string; children: ReactNode }) {
  return (
    <main data-screen={id} className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 p-4">
      {children}
    </main>
  );
}

export const Title = ({ children }: { children: ReactNode }) => (
  <h1 tabIndex={-1} className="font-mono text-2xl font-bold">
    {children}
  </h1>
);

export const Section = ({ children }: { children: ReactNode }) => (
  <h2 className="font-mono text-sm font-bold uppercase text-muted">{children}</h2>
);

const BUTTON_LOOK = {
  primary: "bg-fg text-bg",
  ghost: "bg-seat text-fg",
};
const BUTTON = cx("inline-flex min-h-11 w-full items-center justify-center px-4 py-2", INK_BORDER, HARD_SHADOW, MONO_LABEL, "disabled:opacity-50");

export function Button({ look = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTON_LOOK }) {
  return <button type="button" {...props} className={cx(BUTTON, BUTTON_LOOK[look], className)} />;
}

/** A route link styled as a pixel button (Home's Host a game, Host home's Past games). */
export function LinkButton({ href, look = "ghost", children }: { href: string; look?: keyof typeof BUTTON_LOOK; children: ReactNode }) {
  return (
    <Link href={href} className={cx(BUTTON, BUTTON_LOOK[look])}>
      {children}
    </Link>
  );
}

const INPUT = cx("min-h-11 w-full px-3 py-2 font-mono text-fg", RAISED);

/** A labelled input; `hint` is read with it. */
export function Field({ label, hint, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={cx(MONO_LABEL, "text-muted")}>
        {label}
      </label>
      <input id={id} aria-describedby={hint === undefined ? undefined : `${id}-hint`} {...props} className={INPUT} />
      {hint !== undefined && (
        <span id={`${id}-hint`} className="font-mono text-sm text-muted">
          {hint}
        </span>
      )}
    </div>
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx("min-h-11 px-2 font-mono text-sm text-fg", RAISED)} />;
}

export const ErrorText = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-danger">
    {children}
  </p>
);

export const Note = ({ children }: { children: ReactNode }) => <p className="font-mono text-sm text-muted">{children}</p>;

export const Panel = ({ children }: { children: ReactNode }) => <div className={cx("flex flex-col divide-y-2 divide-card-edge", RAISED)}>{children}</div>;

const LIST_TEXT = "font-mono text-sm font-bold";

/** One raised row inside a Panel, separated by an ink rule. */
export function ListRow({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={cx("flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-fg", LIST_TEXT)}>
      {children}
    </Link>
  );
}

/** One raised card link (Home's Your games, Past games rows). */
export function ListLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={cx("flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-fg", RAISED, LIST_TEXT)}>
      {children}
    </Link>
  );
}

export const BackLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className={cx("inline-flex min-h-11 items-center self-start text-fg underline", MONO_LABEL)}>
    {children}
  </Link>
);

const SWITCH_LINK = cx("flex min-h-11 flex-1 items-center justify-center px-3", INK_BORDER, HARD_SHADOW, MONO_LABEL);
const SWITCH_CURRENT = "bg-result-gold text-card-edge";
const SWITCH_OTHER = "bg-seat text-muted";

/** The shared Live / Past games switch (LLD 7 sections 2.2 and 7.2): route links, current tab gold on ink, 44 px. */
export function GamesSwitch({ current }: { current: "live" | "past" }) {
  return (
    <nav aria-label={h("games.switch")} className="flex gap-2">
      <Link href="/" aria-current={current === "live" ? "page" : undefined} className={cx(SWITCH_LINK, current === "live" ? SWITCH_CURRENT : SWITCH_OTHER)}>
        {h("games.live")}
      </Link>
      <Link href="/games" aria-current={current === "past" ? "page" : undefined} className={cx(SWITCH_LINK, current === "past" ? SWITCH_CURRENT : SWITCH_OTHER)}>
        {h("past.title")}
      </Link>
    </nav>
  );
}

/** The pixel presentation Home passes into the shared JoinForm; the invite keeps the kit default. */
export const PIXEL_JOIN: JoinPresentation = { Field, Button, ErrorText, Note };
