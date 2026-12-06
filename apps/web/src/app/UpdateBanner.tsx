import { useEffect } from "react";
import { t } from "../i18n/t";
import { applyUpdate, dismissSv, requestRegistrationUpdate, setNeedRefresh, useVersionState } from "./version";

/**
 * The one non-blocking banner (LLD 7 sections 8.4-8.5): the service worker's update prompt, the soft `sv` warning and the
 * offline-ready note. It never covers the screen and never blocks a command.
 */
export function UpdateBanner({
  check = requestRegistrationUpdate,
  update = applyUpdate,
}: {
  check?: () => void | Promise<void>;
  update?: () => Promise<void>;
}) {
  const { soft, needRefresh, offlineReady } = useVersionState();

  useEffect(() => {
    if (soft !== null) void check();
  }, [soft, check]);

  if (soft === null && !needRefresh && !offlineReady) return null;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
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
