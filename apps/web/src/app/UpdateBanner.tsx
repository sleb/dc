import { useEffect } from "react";
import { h } from "../i18n/lazyCopy";
import { useStore } from "../lib/store";
import { applyUpdate, dismissSv, requestRegistrationUpdate, setNeedRefresh, setOfflineReady, versionStore } from "./version";

/**
 * The one non-blocking banner (LLD 7 sections 8.4-8.5): the service worker's update prompt, the soft `sv` warning and the
 * offline-ready note. The update and soft warnings stay in flow; the offline-ready note is a fixed top-centre toast
 * overlay outside flow with no controls, so it never shifts the layout or takes taps.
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
  const { soft, needRefresh, offlineReady } = useStore(versionStore, (s) => s);

  useEffect(() => {
    if (soft !== null) void check();
  }, [soft, check]);

  // The note is informational and must not sit on the page for the rest of the session.
  useEffect(() => {
    if (!offlineReady) return;
    const timer = setTimeout(() => setOfflineReady(false), offlineNoteMs);
    return () => clearTimeout(timer);
  }, [offlineReady, offlineNoteMs]);

  if (soft === null && !needRefresh) {
    if (!offlineReady) return null;
    return (
      <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center p-3">
        <p role="status" data-offline-note className="pointer-events-none rounded-lg border border-muted bg-bg p-3 text-fg shadow-lg">
          {h("update.offlineReady")}
        </p>
      </div>
    );
  }

  return (
    <div data-update-banner className="mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
      {needRefresh ? (
        <>
          <p role="status">{h("update.available")}</p>
          <button type="button" className="min-h-11 rounded-lg border border-muted px-3 font-medium" onClick={() => { setNeedRefresh(false); void update(); }}>
            {h("update.reload")}
          </button>
        </>
      ) : (
        <>
          <p role="status">{h("update.soft")}</p>
          <button type="button" className="min-h-11 rounded-lg border border-muted px-3 font-medium" onClick={() => { dismissSv(); void check(); }}>
            {h("update.dismiss")}
          </button>
        </>
      )}
    </div>
  );
}
