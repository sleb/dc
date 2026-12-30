import { describe, expect, test } from "bun:test";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { tmp } from "../functions/scripts/fixtures";

const WEB = join(import.meta.dir, "../apps/web");
const TOKEN = "dc-test-debug-token-0f3a9c1b";
const SLOW = 90_000;

/** Runs `bun run --cwd apps/web build --mode <mode>` into a fresh outDir, with the debug token set only when given. */
async function build(mode: string, token?: string): Promise<{ code: number; out: string; log: string }> {
  const out = join(await tmp("web"), "dist");
  const env: Record<string, string | undefined> = { ...process.env };
  delete env["VITE_APPCHECK_DEBUG_TOKEN"];
  if (token !== undefined) env["VITE_APPCHECK_DEBUG_TOKEN"] = token;
  const p = Bun.spawnSync(["bun", "run", "--cwd", WEB, "build", "--mode", mode, "--outDir", out, "--emptyOutDir"], { env, stdin: "ignore" });
  return { code: p.exitCode, out, log: `${p.stdout.toString()}\n${p.stderr.toString()}` };
}

const ORIGIN = "http://127.0.0.1:5002";
const SHELL_BODY = "<!doctype html><title>cached shell</title>";

type WorkerRequest = { url: string; method: string; mode: string };
type FetchHandler = (request: WorkerRequest) => Promise<Response>;
type FakeListener = (event: FakeEvent) => void;
type FakeEvent = {
  request?: WorkerRequest;
  data?: { type?: string };
  waitUntil(promise: Promise<unknown>): void;
  respondWith(promise: Promise<Response>): void;
};

const resolveUrl = (url: string) => new URL(url, `${ORIGIN}/sw.js`).href;

/** Runs the built worker script in a minimal worker global with an in-memory cache and an injectable network fetch. */
function fakeWorker(code: string, fetch: FetchHandler) {
  const listeners = new Map<string, FakeListener[]>();
  const entries = new Map<string, Response>();
  const added: string[] = [];
  const cache = {
    async addAll(urls: string[]) {
      added.push(...urls);
      for (const url of urls) {
        const key = resolveUrl(url);
        entries.set(key, new Response(key === `${ORIGIN}/index.html` ? SHELL_BODY : `cached:${url}`, { status: 200 }));
      }
    },
    async match(request: string | WorkerRequest) {
      return entries.get(resolveUrl(typeof request === "string" ? request : request.url));
    },
  };
  const caches = {
    open: async () => cache,
    keys: async () => ["dc-shell-v1"],
    delete: async () => true,
    match: (request: string | WorkerRequest) => cache.match(request),
  };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    __WB_MANIFEST: [],
    addEventListener(type: string, listener: FakeListener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  new Function("self", "caches", "fetch", "Response", "URL", code)(self, caches, fetch, Response, URL);
  const dispatch = async (type: string, partial: { request?: WorkerRequest; data?: { type?: string } } = {}) => {
    const waited: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    const event: FakeEvent = {
      ...partial,
      waitUntil(promise) {
        waited.push(promise);
      },
      respondWith(promise) {
        response = promise;
      },
    };
    for (const listener of listeners.get(type) ?? []) listener(event);
    return { response, waited: Promise.all(waited).then(() => undefined) };
  };
  return { dispatch, added };
}

/** S2: runs the built worker in a fake scope and returns every way its fetch contract is broken. */
async function workerContractFailures(code: string): Promise<string[]> {
  const failures: string[] = [];
  const offline: FetchHandler = () => Promise.reject(new TypeError("Failed to fetch"));

  const installed = fakeWorker(code, offline);
  await (await installed.dispatch("install")).waited;
  if (!installed.added.some((url) => resolveUrl(url) === `${ORIGIN}/index.html`)) {
    failures.push(`precache manifest lacks index.html resolving to /index.html: ${JSON.stringify(installed.added.slice(0, 3))}`);
  }
  const cachedNav = await installed.dispatch("fetch", { request: { url: `${ORIGIN}/g/abc`, method: "GET", mode: "navigate" } });
  if (!cachedNav.response) {
    failures.push("navigation fetch was not intercepted");
  } else {
    try {
      const response = await cachedNav.response;
      const body = await response.text();
      if (response.status !== 200 || body !== SHELL_BODY) {
        failures.push(`cached shell navigation did not serve the precached shell: status ${response.status}, body ${JSON.stringify(body)}`);
      }
    } catch (error) {
      failures.push(`cached shell navigation rejected: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Hosting's /__/ namespace, non-GET and cross-origin requests are not intercepted and must not reach the worker's fetch.
  const calls: string[] = [];
  const online = fakeWorker(code, (request) => {
    calls.push(request.url);
    return Promise.resolve(new Response("network", { status: 200 }));
  });
  await (await online.dispatch("install")).waited;
  const skipped: Array<[string, WorkerRequest]> = [
    ["Hosting /__/ navigation", { url: `${ORIGIN}/__/auth/handler`, method: "GET", mode: "navigate" }],
    ["non-GET request", { url: `${ORIGIN}/not-precached-probe`, method: "POST", mode: "cors" }],
    ["cross-origin request", { url: "https://example.test/not-precached-probe", method: "GET", mode: "cors" }],
  ];
  for (const [label, request] of skipped) {
    const result = await online.dispatch("fetch", { request });
    if (result.response) failures.push(`${label} was intercepted but must reach the network directly`);
  }
  if (calls.length > 0) failures.push(`non-intercepted requests reached the worker fetch: ${calls.join(", ")}`);

  const fresh = fakeWorker(code, offline);
  const probe = await fresh.dispatch("fetch", { request: { url: `${ORIGIN}/not-precached-probe`, method: "GET", mode: "cors" } });
  if (!probe.response) {
    failures.push("non-navigation GET cache miss was not intercepted");
  } else {
    try {
      const response = await probe.response;
      const body = await response.text();
      if (response.status !== 503 || response.statusText !== "Service Unavailable" || response.ok || body !== "") {
        failures.push(
          `non-navigation cache-miss failure did not return the 503 empty response: status ${response.status} ${JSON.stringify(response.statusText)}, ok ${response.ok}, body ${JSON.stringify(body)}`,
        );
      }
    } catch (error) {
      failures.push(`non-navigation cache-miss fetch rejection escaped the worker: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const nav = await fresh.dispatch("fetch", { request: { url: `${ORIGIN}/g/abc`, method: "GET", mode: "navigate" } });
  if (!nav.response) {
    failures.push("offline navigation was not intercepted");
  } else {
    try {
      const response = await nav.response;
      const body = await response.text();
      const contentType = response.headers.get("content-type");
      const cacheControl = response.headers.get("cache-control");
      if (response.status !== 503) failures.push(`offline navigation missing shell did not return 503: status ${response.status}`);
      if (contentType !== "text/html; charset=utf-8") failures.push(`offline navigation missing shell Content-Type is ${JSON.stringify(contentType)}`);
      if (cacheControl !== "no-store") failures.push(`offline navigation missing shell Cache-Control is ${JSON.stringify(cacheControl)}`);
      if (!body.includes("You're offline")) failures.push(`offline navigation missing shell body lacks "You're offline": ${JSON.stringify(body.slice(0, 120))}`);
    } catch (error) {
      failures.push(`offline navigation missing shell rejected: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (/addEventListener\(\s*["']push/.test(code) || code.includes("firebase-messaging")) failures.push("worker carries push code (M7 owns push)");
  return failures;
}

async function allText(dir: string): Promise<string> {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const parts = await Promise.all(files.filter((f) => f.isFile()).map((f) => readFile(join(f.parentPath, f.name), "utf8")));
  return parts.join("\n");
}

const LAZY_MARKERS = ["A surprisingly aggressive pigeon", "How a round works", "Red cards are nouns you write", "No cards yet. Add one below.", "Say something", "data-talk-picker", "data-result-more", "Saved: {text}", "data-bookmark", "/saves/"];

/** The V6/V7 guard over a built dist: every marker lives in a lazy chunk under 60 KB gzip and index.html does not reference it. */
async function lazyMarkerProblems(out: string): Promise<string[]> {
  const html = await readFile(join(out, "index.html"), "utf8");
  const files = await readdir(out, { recursive: true, withFileTypes: true });
  const js = files.filter((f) => f.isFile() && f.name.endsWith(".js")).map((f) => join(f.parentPath, f.name));
  const chunks = await Promise.all(js.map(async (file) => ({ file, text: await readFile(file, "utf8") })));
  const sizes = new Map<string, number>();
  const gzipOf = async (file: string) => {
    let size = sizes.get(file);
    if (size === undefined) sizes.set(file, (size = gzipSync(await readFile(file), { level: 9 }).length));
    return size;
  };
  const problems: string[] = [];
  for (const marker of LAZY_MARKERS) {
    const matches = chunks.filter((c) => c.text.includes(marker));
    if (matches.length === 0) {
      problems.push(`${marker}: marker not found in any chunk`);
      continue;
    }
    for (const chunk of matches) {
      const name = basename(chunk.file);
      if (html.includes(name)) problems.push(`${marker}: marker in entry-referenced chunk ${name}`);
      const gzip = await gzipOf(chunk.file);
      if (gzip > 60_000) problems.push(`${marker}: chunk ${name} is ${gzip} B gzip, over 60 KB`);
    }
  }
  return problems;
}

describe("web build", () => {
  test("V1 vite build --mode staging yields an index.html with the no-referrer meta tag", async () => {
    const b = await build("staging");
    expect({ code: b.code, log: b.code === 0 ? "" : b.log }).toEqual({ code: 0, log: "" });
    const html = await readFile(join(b.out, "index.html"), "utf8");
    expect(html).toMatch(/<meta\s+name="referrer"\s+content="no-referrer"\s*\/?>/);
    expect(html).toContain('id="root"');
  }, SLOW);

  test("V2 a build whose mode has no env file (production, until M9) fails instead of shipping a bundle that throws at boot", async () => {
    const b = await build("production");
    expect(b.code).not.toBe(0);
    expect(b.log).toContain("VITE_APP_ENV");
  }, SLOW);

  test("V4 a staging build with the debug token contains it, and one without does not", async () => {
    const withToken = await build("staging", TOKEN);
    expect(withToken.code).toBe(0);
    expect(await allText(withToken.out)).toContain(TOKEN);
    const without = await build("staging");
    expect(without.code).toBe(0);
    expect(await allText(without.out)).not.toContain(TOKEN);
  }, SLOW);

  test("V4 a production or emulator build with the debug token set fails and writes no token", async () => {
    for (const mode of ["production", "emulator"]) {
      const b = await build(mode, TOKEN);
      expect(b.code).not.toBe(0);
      expect(b.log).toContain("VITE_APPCHECK_DEBUG_TOKEN");
      expect(await allText(b.out).catch(() => "")).not.toContain(TOKEN);
    }
  }, SLOW);

  // LLD 7 section 10.1: `vite.config.ts` aliases `re2js` (Firestore pipelines only) to a stub, to stay in the entry budget.
  test("V5 the re2js alias applies: the bundle holds the stub and none of the library", async () => {
    const b = await build("staging");
    expect(b.code).toBe(0);
    const text = await allText(b.out);
    expect(text.includes("re2js is not bundled")).toBe(true);
    expect(text.includes("error parsing regexp")).toBe(false);
  }, SLOW);

  // LLD 7 section 3.1 (#48): the emulator wiring sits behind a static `import.meta.env.VITE_APP_ENV` gate, so Vite drops it
  // from every other build. The emulator build is the control: the same markers are there.
  test("T2 only the emulator build holds the emulator hosts and the fake App Check token", async () => {
    const markers = ["127.0.0.1", "demo-app"]; // the emulator host; the fake token's subject
    const emulator = await build("emulator");
    expect({ code: emulator.code, log: emulator.code === 0 ? "" : emulator.log }).toEqual({ code: 0, log: "" });
    const staging = await build("staging");
    expect(staging.code).toBe(0);
    const [wired, shipped] = [await allText(emulator.out), await allText(staging.out)];
    expect(markers.map((m) => [m, wired.includes(m), shipped.includes(m)])).toEqual(markers.map((m) => [m, true, false]));
  }, SLOW);

  // A6 (5.8, #52; LLD 7 sections 8.3-8.4): the worker precaches the built shell, denies Hosting's /__/ from the navigation
  // fallback, answers SKIP_WAITING, and carries no push code (M7 owns push).
  test("A6 the build emits a precaching service worker with no push code", async () => {
    const b = await build("staging");
    expect({ code: b.code, log: b.code === 0 ? "" : b.log }).toEqual({ code: 0, log: "" });
    const sw = await readFile(join(b.out, "sw.js"), "utf8");
    expect(sw).toContain("dc-shell-v1");
    expect(sw).toContain("/index.html");
    expect(sw).toContain("__/");
    expect(sw).toContain("SKIP_WAITING");
    expect(sw).not.toMatch(/addEventListener\(\s*["']push/);
    expect(sw).not.toContain("firebase-messaging");
    // A duplicate URL makes `cache.addAll` reject and the whole worker install fail (found in #52's offline e2e).
    const precache = [...sw.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]);
    expect(precache.length).toBeGreaterThan(0);
    expect(new Set(precache).size).toBe(precache.length);
    expect(await readdir(b.out, { recursive: true })).not.toContain("firebase-messaging-sw.js");
    const manifest = JSON.parse(await readFile(join(b.out, "manifest.webmanifest"), "utf8")) as Record<string, unknown>;
    expect(manifest["name"]).toBe("Deep Cuts");
    expect(manifest["start_url"]).toBe("/");
  }, SLOW);

  // LLD 7 section 10.1, WC16 (B1, V6/V7): the prompts, primer copy, table-talk picker/copy and result toast are lazy
  // chunks, absent from the entry and under 60 KB gzip.
  test("V6/V7 the prompts, primer copy, table-talk picker/copy and result toast are lazy chunks, absent from the entry and under 60 KB gzip", async () => {
    const b = await build("staging");
    expect({ code: b.code, log: b.code === 0 ? "" : b.log }).toEqual({ code: 0, log: "" });
    expect(await lazyMarkerProblems(b.out)).toEqual([]);
    // Planted control on a copy of the actual build output: making index.html reference the bookmark chunk fails the same guard.
    const planted = join(await tmp("web"), "dist");
    await cp(b.out, planted, { recursive: true });
    const files = await readdir(planted, { recursive: true, withFileTypes: true });
    const js = files.filter((f) => f.isFile() && f.name.endsWith(".js")).map((f) => join(f.parentPath, f.name));
    let bookmarkChunk: string | undefined;
    for (const file of js) {
      if ((await readFile(file, "utf8")).includes("Saved: {text}")) bookmarkChunk = basename(file);
    }
    expect(bookmarkChunk).toBeDefined();
    const html = await readFile(join(planted, "index.html"), "utf8");
    await writeFile(join(planted, "index.html"), `${html}<script type="module" src="/assets/${bookmarkChunk}"></script>`);
    expect(await lazyMarkerProblems(planted)).toContain(`Saved: {text}: marker in entry-referenced chunk ${bookmarkChunk}`);

    // Duplicate planted control: copy the marker into an entry-referenced chunk while the lazy chunk still carries it.
    const duplicated = join(await tmp("web"), "dist");
    await cp(b.out, duplicated, { recursive: true });
    const dupHtml = await readFile(join(duplicated, "index.html"), "utf8");
    const entryRef = [...dupHtml.matchAll(/(?:src|href)="\/?([^"]+\.js)"/g)].map((m) => m[1]!).find(Boolean);
    expect(entryRef).toBeDefined();
    const entryFile = join(duplicated, entryRef!);
    await writeFile(entryFile, `${await readFile(entryFile, "utf8")}\n;globalThis.__dcPlantedMarker = "Saved: {text}";`);
    const duplicateProblems = await lazyMarkerProblems(duplicated);
    expect(duplicateProblems).toContain(`Saved: {text}: marker in entry-referenced chunk ${basename(entryFile)}`);
    expect(duplicateProblems.some((p) => p.startsWith("Saved: {text}: chunk ") && p.endsWith("over 60 KB"))).toBe(true);
  }, SLOW);

  // S2 (LLD 7 section 8.3): executing the built worker proves both fetch rejection branches answer with a controlled
  // Response, the precached index.html matches the navigation fallback, and a planted no-catch handler fails the guard.
  test("S2 the built service worker answers fetch failures with controlled 503 responses, and a planted no-catch handler fails the same guard", async () => {
    const b = await build("staging");
    expect({ code: b.code, log: b.code === 0 ? "" : b.log }).toEqual({ code: 0, log: "" });
    const sw = await readFile(join(b.out, "sw.js"), "utf8");
    expect(await workerContractFailures(sw)).toEqual([]);

    const planted = `
      self.addEventListener("install", (event) => event.waitUntil(caches.open("dc-shell-v1").then((cache) => cache.addAll(["index.html"]))));
      self.addEventListener("fetch", (event) => {
        const url = new URL(event.request.url);
        if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
        if (event.request.mode === "navigate") {
          if (url.pathname.startsWith("/__/")) return;
          event.respondWith(fetch(event.request).catch(() => caches.match("/index.html", { ignoreVary: true }).then((cached) => cached ?? Response.error())));
          return;
        }
        event.respondWith(caches.match(event.request, { ignoreVary: true }).then((cached) => cached ?? fetch(event.request)));
      });
    `;
    const plantedFailures = await workerContractFailures(planted);
    expect(plantedFailures.some((failure) => failure.includes("non-navigation cache-miss fetch rejection escaped the worker"))).toBe(true);
    expect(plantedFailures.some((failure) => failure.includes("offline navigation missing shell did not return 503"))).toBe(true);
  }, SLOW);
});
