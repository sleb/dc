import { useEffect } from "react";
import { t } from "../i18n/t";
import type { BlockReason } from "../session/sessionStore";
import { recoverOutdated, reloadForOutdated } from "./outdatedRecovery";

/** Full screen, no chrome (LLD 7 section 8.5), including the still-outdated unregister/cache fallback. */
export function BlockedScreen({
  reason,
  onRetry,
  recovery = recoverOutdated,
  reload = reloadForOutdated,
}: {
  reason: BlockReason;
  onRetry?: () => void;
  recovery?: () => Promise<unknown>;
  reload?: () => Promise<void> | void;
}) {
  const appcheck = reason === "appcheck";
  const outdated = reason === "outdated";
  // A block that recurs after the update reload tears the workers and caches down once (the marker is consumed there).
  useEffect(() => {
    if (outdated) void recovery();
  }, [outdated, recovery]);
  const retry = onRetry ?? (outdated ? () => void reload() : () => window.location.reload());
  return (
    <main data-screen="blocked" className="grid min-h-dvh place-items-center p-6 text-center">
      <div className="max-w-sm space-y-4">
        <h1 className="text-2xl font-semibold">{t(appcheck ? "blocked.appcheck.title" : "blocked.outdated.title")}</h1>
        <p>{t(appcheck ? "blocked.appcheck.body" : "blocked.outdated.body")}</p>
        <button type="button" className="rounded bg-black px-4 py-2 text-white" onClick={retry}>
          {t(appcheck ? "blocked.retry" : "blocked.reload")}
        </button>
      </div>
    </main>
  );
}
