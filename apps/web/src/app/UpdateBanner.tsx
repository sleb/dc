import { useEffect } from "react";
import { t } from "../i18n/t";
import { applyUpdate, dismissSv, requestRegistrationUpdate, setNeedRefresh, setOfflineReady, useVersionState } from "./version";

/**
 * The one non-blocking banner (LLD 7 sections 8.4-8.5): the service worker's update prompt, the soft `sv` warning and the
 * offline-ready note. It never covers the screen and never blocks a command.
 */
export function UpdateBanner({
  check = requestRegistrationUpdate,
  update = applyUpdate,
  offlineNoteMs = 8_000,
}: {
  check?: () => void | Promise<void>;
  update?: () => Promise<void>;
  /** How long the non-blocking "Ready to work offline" note stays up (LLD 7 section 8.4). */
  offlineNoteMs?: number;
}) {
  const { soft, needRefresh, offlineReady } = useVersionState();

  useEffect(() => {
    if (soft !== null) void check();
  }, [soft, check]);

  // The note is informational and must not sit on the page for the rest of the session.
  useEffect(() => {
    if (!offlineReady) return;
    const timer = setTimeout(() => setOfflineReady(false), offlineNoteMs);
    return () => clearTimeout(timer);
  }, [offlineReady, offlineNoteMs]);

  if (soft === null && !needRefresh && !offlineReady) return null;

  return (
    <div data-update-banner className="mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
      {needRefresh ? (
        <>
          <p role="status">{t("update.available")}</p>
          <button type="button" className="min-h-11 rounded-lg border border-muted px-3 font-medium" onClick={() => { setNeedRefresh(false); void update(); }}>
            {t("update.reload")}
          </button>
        </>
      ) : soft !== null ? (
        <>
          <p role="status">{t("update.soft")}</p>
          <button type="button" className="min-h-11 rounded-lg border border-muted px-3 font-medium" onClick={() => { dismissSv(); void check(); }}>
            {t("update.dismiss")}
          </button>
        </>
      ) : (
        <p role="status">{t("update.offlineReady")}</p>
      )}
    </div>
  );
}
