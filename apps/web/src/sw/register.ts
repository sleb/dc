// The only module that registers the worker and drives the update flow (LLD 7 sections 8.3-8.4). Boot calls this after
// the default app, in a browser only; tests never import it. The registration is hand-rolled rather than
// `virtual:pwa-register`, so the plugin's transitive `workbox-window` stays out of the entry and out of the bun linker.
import { requestRegistrationUpdate, setNeedRefresh, setOfflineReady, setUpdater } from "../app/version";

let reloading = false;

/** The hourly cap LLD 7 section 8.4 puts on a long-lived tab's `registration.update()` check. */
export const UPDATE_CHECK_MS = 3_600_000;

/** A worker that finished installing in a previous session is already waiting; no statechange event will fire for it. */
export function announceWaiting(registration: Pick<ServiceWorkerRegistration, "waiting">): void {
  if (registration.waiting?.state === "installed") setNeedRefresh(true);
}

type UpdateCheckDeps = {
  doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  now?: () => number;
  intervalMs?: number;
};

/** LLD 7 section 8.4: on visibilitychange to visible, ask for an update at most once an hour. Returns an unsubscribe. */
export function startUpdateChecks(
  registration: Pick<ServiceWorkerRegistration, "update">,
  { doc = document, now = Date.now, intervalMs = UPDATE_CHECK_MS }: UpdateCheckDeps = {},
): () => void {
  let last = now();
  const check = () => {
    if (doc.visibilityState !== "visible") return;
    const at = now();
    if (at - last < intervalMs) return;
    last = at;
    void registration.update().catch(() => {});
  };
  doc.addEventListener("visibilitychange", check);
  return () => doc.removeEventListener("visibilitychange", check);
}

function watchForUpdate(registration: ServiceWorkerRegistration): void {
  const watch = (worker: ServiceWorker | null) => {
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      // `installed` with a controller already present means an update is waiting, not the first install.
      if (worker.state === "installed" && navigator.serviceWorker.controller) setNeedRefresh(true);
    });
  };
  watch(registration.waiting);
  watch(registration.installing);
  registration.addEventListener("updatefound", () => watch(registration.installing));
}

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker
    .register("/sw.js")
    .then(async (registration) => {
      watchForUpdate(registration);
      announceWaiting(registration);
      startUpdateChecks(registration);
      await navigator.serviceWorker.ready;
      setOfflineReady(true);
      void requestRegistrationUpdate();
      setUpdater(async () => {
        const waiting = registration.waiting;
        if (!waiting) {
          window.location.reload();
          return;
        }
        // Ask the waiting worker to activate; the controllerchange listener reloads once, into the new shell.
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (reloading) return;
          reloading = true;
          window.location.reload();
        });
        waiting.postMessage({ type: "SKIP_WAITING" });
      });
    })
    .catch(() => {
      // A failed registration is not fatal: the app works online without the shell cache.
    });
}
