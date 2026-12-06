// The only module that registers the worker and drives the update flow (LLD 7 sections 8.3-8.4). Boot calls this after
// the default app, in a browser only; tests never import it. The registration is hand-rolled rather than
// `virtual:pwa-register`, so the plugin's transitive `workbox-window` stays out of the entry and out of the bun linker.
import { requestRegistrationUpdate, setNeedRefresh, setOfflineReady, setUpdater } from "../app/version";

let reloading = false;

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
