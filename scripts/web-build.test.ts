import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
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

async function allText(dir: string): Promise<string> {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const parts = await Promise.all(files.filter((f) => f.isFile()).map((f) => readFile(join(f.parentPath, f.name), "utf8")));
  return parts.join("\n");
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
    const html = await readFile(join(b.out, "index.html"), "utf8");
    const files = await readdir(b.out, { recursive: true, withFileTypes: true });
    const js = files.filter((f) => f.isFile() && f.name.endsWith(".js")).map((f) => join(f.parentPath, f.name));
    const chunks = await Promise.all(js.map(async (file) => ({ file, text: await readFile(file, "utf8") })));
    for (const marker of ["A surprisingly aggressive pigeon", "How a round works", "Say something", "data-talk-picker", "data-result-more"]) {
      const chunk = chunks.find((c) => c.text.includes(marker));
      expect(chunk, marker).toBeDefined();
      // The entry is what `index.html` references; none of these lazy chunks may be one of those files.
      expect(html, marker).not.toContain(basename(chunk!.file));
      const gzip = gzipSync(await readFile(chunk!.file), { level: 9 }).length;
      expect(gzip, marker).toBeLessThanOrEqual(60_000);
    }
  }, SLOW);
});
