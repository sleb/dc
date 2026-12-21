// The app-shell worker (LLD 7 sections 8.3-8.4): precache the built shell, serve a navigation fallback except Hosting's
// `/__/` namespace, and activate on the update banner's SKIP_WAITING message. No push, receipts or badge: M7 owns those.
// Built by vite-plugin-pwa `injectManifest`, which replaces `self.__WB_MANIFEST` with the hashed build files.

type ManifestEntry = { url: string; revision: string | null };
type Extendable = Event & { waitUntil(promise: Promise<unknown>): void };
type FetchLike = Extendable & { request: Request; respondWith(response: Promise<Response>): void };
type MessageLike = Extendable & { data?: { type?: string } };
type ShellWorker = {
  __WB_MANIFEST: ManifestEntry[];
  addEventListener(type: string, listener: (event: never) => void): void;
  skipWaiting(): Promise<void>;
};

const worker = self as unknown as ShellWorker;
const CACHE = "dc-shell-v1";
const SHELL = "/index.html";
const OFFLINE_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline - Deep Cuts</title></head><body><main><h1>You\'re offline</h1><p>Connect to the internet and try again.</p></main></body></html>';
// The manifest repeats an icon used for both `any` and `maskable`; `cache.addAll` rejects a duplicate request, so dedupe.
const PRECACHE = [...new Set((self as unknown as { __WB_MANIFEST: ManifestEntry[] }).__WB_MANIFEST.map((entry) => entry.url))];

worker.addEventListener("install", ((event: Extendable) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
}) as never);

worker.addEventListener("activate", ((event: Extendable) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => (self as unknown as { clients: { claim(): Promise<void> } }).clients.claim()),
  );
}) as never);

const unavailable = () => new Response(null, { status: 503, statusText: "Service Unavailable" });
const offlinePage = () =>
  new Response(OFFLINE_HTML, {
    status: 503,
    statusText: "Service Unavailable",
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });

worker.addEventListener("fetch", ((event: FetchLike) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (event.request.mode === "navigate") {
    // Hosting's /__/auth and /__/firebase paths must reach the network; they are not part of the shell.
    if (url.pathname.startsWith("/__/")) return;
    event.respondWith(
      fetch(event.request).catch(() => caches.match(SHELL, { ignoreVary: true }).then((cached) => cached ?? offlinePage())),
    );
    return;
  }
  // `ignoreVary`: the preview server answers with `Vary: Origin`, and the crossorigin module requests carry an Origin the
  // precache's own fetch did not, so a strict match would miss every asset and the offline shell would render blank.
  event.respondWith(
    caches.match(event.request, { ignoreVary: true }).then((cached) => cached ?? fetch(event.request).catch(unavailable)),
  );
}) as never);

worker.addEventListener("message", ((event: MessageLike) => {
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(worker.skipWaiting());
}) as never);
