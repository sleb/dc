import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

// Policy test for the parallel unit suite (LLD 0 section 5). `bun run test` runs its files in worker processes
// (`--parallel`, one per core) and reads `test-timings.json` so the slowest files start first: the run is as long as
// its longest file, so a slow file that starts last adds its whole length. `bun run test -- --update-timings` rewrites the file.

const ROOT = join(import.meta.dir, "..");
const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
const ROOTS = ["packages", "functions/src", "functions/scripts", "scripts", "lint-test", "privacy-test"];
// The privacy root is the slice/release proof: `test:changed` leaves it out so an engine edit does not rebuild it every step.
const PRIVACY_ROOT = "privacy-test";
const CHANGED_ROOTS = ROOTS.filter((r) => r !== PRIVACY_ROOT);
const TIMINGS = "test-timings.json";
const words = (s: string | undefined) => (s ?? "").trim().split(/\s+/);
const LLD0 = readFileSync(join(ROOT, "docs/lld/00-platform-build-deploy.md"), "utf8");

/** Parse the committed root package.json snapshot from LLD 0 section 3. */
function lld0Snapshot(text: string): { scripts?: Record<string, string> } | null {
  const match = /Root `package\.json` scripts:\n\n```jsonc\n([\s\S]*?)\n```/.exec(text);
  if (!match) return null;
  try {
    return JSON.parse(match[1]!) as { scripts?: Record<string, string> };
  } catch {
    return null;
  }
}

/** Differences between the LLD 0 snapshot scripts object and the real root package.json scripts. */
function snapshotScriptDrift(snapshot: { scripts?: Record<string, string> } | null, actual: Record<string, string>): string[] {
  if (snapshot === null) return ["missing snapshot"];
  const expected = snapshot.scripts ?? {};
  const drift: string[] = [];
  for (const [name, command] of Object.entries(actual)) if (expected[name] !== command) drift.push(`scripts.${name}`);
  for (const name of Object.keys(expected)) if (!(name in actual)) drift.push(`scripts.${name} (extra)`);
  return drift.sort();
}

/** The files `bun test` finds under the suite's roots: `*.test.*`, `*_test.*`, `*.spec.*`, `*_spec.*`, outside node_modules. */
const testFiles = (): string[] => {
  const out: string[] = [];
  for (const r of ROOTS) for (const f of new Bun.Glob("**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mjs,cjs}").scanSync({ cwd: join(ROOT, r) })) if (!f.split("/").includes("node_modules")) out.push(`${r}/${f}`);
  return out.sort();
};

describe("bun run test runs its files in parallel, slowest first", () => {
  test("the test script: bun test --parallel --timings=test-timings.json --timeout 120000 over the six roots", () => {
    const w = words(scripts.test);
    expect(w.slice(0, 2)).toEqual(["bun", "test"]);
    expect(w).toContain("--parallel");
    expect(w).toContain(`--timings=${TIMINGS}`);
    expect(w.join(" ")).toContain("--timeout 120000");
    expect(w.filter((x) => !x.startsWith("-") && x !== "120000").slice(2)).toEqual(ROOTS);
  });

  test("the one-off aliases are gone: rewrite timings with bun run test -- --update-timings, run lint policies with bun test lint-test", () => {
    expect(scripts["test:timings"]).toBeUndefined();
    expect(scripts["test:lint"]).toBeUndefined();
  });

  test("test:changed is the same roots except privacy-test, and test:policy covers the fs-reading policies --changed misses", () => {
    const changed = words(scripts["test:changed"]);
    expect(changed.slice(0, 2)).toEqual(["bun", "test"]);
    expect(changed).toContain("--changed=${BASE:-main}");
    expect(changed).toContain("--parallel");
    expect(changed).toContain(`--timings=${TIMINGS}`);
    expect(changed.join(" ")).toContain("--timeout 120000");
    expect(changed.filter((x) => !x.startsWith("-") && x !== "120000").slice(2)).toEqual(CHANGED_ROOTS);
    expect(changed).not.toContain(PRIVACY_ROOT);
    expect(words(scripts["test:privacy"])).toEqual(["bun", "test", "--parallel", `--timings=${TIMINGS}`, "--timeout", "120000", PRIVACY_ROOT]);
    expect(scripts["test:changed:web"]).toBe(scripts["test:web"]?.replace("bun test ", "bun test --changed=${BASE:-main} "));
    for (const f of [
      "scripts/test-parallel.test.ts",
      "scripts/e2e-shards.test.ts",
      "scripts/e2e-projects.test.ts",
      "scripts/e2e-seeding.test.ts",
      "scripts/e2e-a11y.test.ts",
      "scripts/e2e-journeys.test.ts",
      "scripts/e2e-output.test.ts",
      "scripts/skills.test.ts",
      "scripts/docs-refs.test.ts",
      "scripts/docs-status.test.ts",
      "scripts/firestore-indexes.test.ts",
      "scripts/ci-policy.test.ts",
      "scripts/emulator-secrets.test.ts",
      "scripts/rules-coverage.test.ts",
      "functions/scripts/firebase-config.test.ts",
    ])
      expect(words(scripts["test:policy"])).toContain(f);
  });

  test("test-timings.json is bun's format and lists every test file of the suite, and nothing else (else run bun run test -- --update-timings)", () => {
    expect(existsSync(join(ROOT, TIMINGS)), TIMINGS).toBe(true);
    const t = JSON.parse(readFileSync(join(ROOT, TIMINGS), "utf8")) as { version: unknown; files: Record<string, unknown> };
    expect(t.version).toBe(1);
    for (const [f, ms] of Object.entries(t.files)) expect([f, Number.isInteger(ms) && (ms as number) >= 0]).toEqual([f, true]);
    const files = testFiles();
    expect(files.length).toBeGreaterThan(50);
    expect(Object.keys(t.files).sort()).toEqual(files);
  });
});

describe("root package.json scripts snapshot (LLD 0 section 3)", () => {
  test("the committed root package.json scripts snapshot equals package.json scripts", () => {
    const snapshot = lld0Snapshot(LLD0);
    expect(snapshot, "LLD 0 root package.json scripts snapshot").not.toBeNull();
    expect(snapshotScriptDrift(snapshot, scripts), "LLD 0 root package.json scripts snapshot drift").toEqual([]);
  });

  test("planted: a stale, missing or extra snapshot script fails", () => {
    const snapshot = lld0Snapshot(LLD0);
    expect(snapshot).not.toBeNull();
    const stale = { ...snapshot!, scripts: { ...snapshot!.scripts, "test:policy": "bun test stale" } };
    expect(snapshotScriptDrift(stale, scripts)).toEqual(["scripts.test:policy"]);
    const missing = { ...snapshot!, scripts: Object.fromEntries(Object.entries(snapshot!.scripts ?? {}).filter(([k]) => k !== "test:policy")) };
    expect(snapshotScriptDrift(missing, scripts)).toEqual(["scripts.test:policy"]);
    const extra = { ...snapshot!, scripts: { ...snapshot!.scripts, ghost: "true" } };
    expect(snapshotScriptDrift(extra, scripts)).toEqual(["scripts.ghost (extra)"]);
  });
});
