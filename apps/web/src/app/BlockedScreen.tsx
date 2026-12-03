import { t } from "../i18n/t";
import type { BlockReason } from "../session/sessionStore";

/** Full screen, no chrome (LLD 7 section 8.5). The update banner and unregister fallback are 5.8's. */
export function BlockedScreen({ reason, onRetry }: { reason: BlockReason; onRetry?: () => void }) {
  const appcheck = reason === "appcheck";
  const retry = onRetry ?? (() => window.location.reload());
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
