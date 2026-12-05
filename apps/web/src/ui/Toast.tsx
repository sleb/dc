// A short message over the screen, for a local change such as STALE (LLD 7 sections 5.3 and 9.2).
import type { ReactNode } from "react";
import { t } from "../i18n/t";

export function Toast({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center justify-between gap-3 rounded-lg border border-muted p-3">
      <span>{children}</span>
      {onDismiss && <button type="button" className="min-h-11 shrink-0 underline" onClick={onDismiss}>{t("result.dismiss")}</button>}
    </div>
  );
}
