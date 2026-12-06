// The app-shell worker (LLD 7 sections 8.3-8.4): precache the built shell, serve a navigation fallback except Hosting's
// `/__/` namespace, and activate on the update banner's SKIP_WAITING message. No push, receipts or badge: M6 owns those.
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
const PRECACHE = (self as unknown as { __WB_MANIFEST: ManifestEntry[] }).__WB_MANIFEST.map((entry) => entry.url);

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

worker.addEventListener("fetch", ((event: FetchLike) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (event.request.mode === "navigate") {
    // Hosting's /__/auth and /__/firebase paths must reach the network; they are not part of the shell.
    if (url.pathname.startsWith("/__/")) return;
    event.respondWith(fetch(event.request).catch(() => caches.match(SHELL).then((cached) => cached ?? Response.error())));
    return;
  }
  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
}) as never);

worker.addEventListener("message", ((event: MessageLike) => {
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(worker.skipWaiting());
}) as never);
