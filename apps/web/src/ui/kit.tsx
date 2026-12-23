// The few primitives every screen shares (LLD 7 section 9): 44 px targets, token colours, one column.
import { useContext, useEffect, useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { t } from "../i18n/t";
import { TableContext } from "./TableContext";

/** `round` is the round number only (never card text or ids), for the E3 round-advance assertion. */
export function Screen({ id, round, children }: { id: string; round?: number; children: ReactNode }) {
  const inTable = useContext(TableContext);
  return (
    <main {...(round === undefined ? {} : { "data-round": round })} data-screen={id} className={`mx-auto flex ${inTable ? "w-full flex-1" : "min-h-dvh"} max-w-xl flex-col gap-4 p-4`}>
      {children}
    </main>
  );
}
export const Title = ({ children }: { children: ReactNode }) => <h1 tabIndex={-1} className="text-2xl font-semibold">{children}</h1>;

const BUTTON = {
  primary: "bg-fg text-bg",
  ghost: "border border-muted",
  danger: "border border-danger text-danger",
};
export function Button({ look = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTON }) {
  return <button type="button" {...props} className={`min-h-11 rounded-lg px-4 py-2 font-medium disabled:opacity-50 ${BUTTON[look]} ${className}`} />;
}

/** A labelled input; `hint` is read with it. */
export function Field({ label, hint, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <input id={id} aria-describedby={hint === undefined ? undefined : `${id}-hint`} {...props} className="min-h-11 rounded-lg border border-muted bg-bg px-3" />
      {hint !== undefined && <span id={`${id}-hint`} className="text-sm text-muted">{hint}</span>}
    </div>
  );
}

export const ErrorText = ({ children }: { children: ReactNode }) => <p role="alert" className="text-danger">{children}</p>;
export const Note = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

/** A skeleton, and after `slowAfterMs` a card to retry with (LLD 7 section 10.3). */
export function Loading({ rows = 3, slowAfterMs = 10_000, onRetry = () => window.location.reload() }: { rows?: number; slowAfterMs?: number; onRetry?: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), slowAfterMs);
    return () => clearTimeout(timer);
  }, [slowAfterMs]);
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">{t("loading")}</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} data-skeleton-row className="h-11 rounded-lg bg-muted/20 motion-safe:animate-pulse" />)}
      {slow && (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border border-muted p-3">
          <p>{t("loading.slow")}</p>
          <Button onClick={onRetry}>{t("blocked.retry")}</Button>
        </div>
      )}
    </div>
  );
}

/** Lazy screens take `Link` from here: importing wouter directly in one more lazy chunk makes the bundler split a 100 KB shared chunk off the entry (#178, WC16). */
export { Link } from "wouter";
