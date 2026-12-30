import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  E2E_BUDGET_SECONDS,
  checkShardPlan,
  discoverSpecs,
  playwrightArgs,
  resolveShard,
  runShard,
  type ShardPlan,
  type ShardViolation,
} from "./e2e-shards";

// Policy and unit proof for the duration-grouped e2e shard plan (LLD 0 sections 6 and 8, docs/testing.md section 5,
// issue #281, TT9 TT11 B1). Every `e2e/**/*.spec.ts` must be assigned to exactly one of three shards in
// `e2e/shards.json`; planted controls prove unassigned, stale, duplicate, shape and duration/budget faults fail naming
// the offender. The resolver runs all specs locally and one shard in CI; explicit Playwright file args preserve local
// unsharded behavior and exit status.

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const SCRIPT = join(import.meta.dir, "e2e-shards.ts");

/** The text under a markdown heading, up to the next heading of the same or a higher level. */
function sectionStarting(md: string, prefix: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(prefix));
  if (start < 0) return "";
  const level = /^#+/.exec(lines[start]!)![0].length;
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && /^#+ /.exec(l)![0].length <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

const manifest = (): ShardPlan => JSON.parse(readFileSync(join(ROOT, "e2e/shards.json"), "utf8")) as ShardPlan;
const clone = (plan: ShardPlan): ShardPlan => JSON.parse(JSON.stringify(plan)) as ShardPlan;
const realSpecs = (): string[] => discoverSpecs(ROOT);
const report = (violations: readonly ShardViolation[]): string =>
  violations
    .map((v) => `${v.code}${v.file === undefined ? "" : ` ${v.file}`}${v.shardId === undefined ? "" : ` shard ${v.shardId}`} — ${v.message}`)
    .join("\n");
const recompute = (plan: ShardPlan): ShardPlan => {
  for (const shard of plan.shards) {
    const sum = shard.specs.reduce((total, s) => total + (typeof s.durationSeconds === "number" && Number.isFinite(s.durationSeconds) ? s.durationSeconds : 0), 0);
    shard.recordedSeconds = Math.round(sum * 10) / 10;
  }
  return plan;
};
const codes = (violations: readonly ShardViolation[]): ShardViolation["code"][] => violations.map((v) => v.code);

describe("e2e duration shard plan", () => {
  test("the real manifest covers every e2e spec exactly once and carries recorded durations and CI provenance", () => {
    const plan = manifest();
    const files = realSpecs();
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      expect(file.startsWith("e2e/")).toBe(true);
      expect(file.endsWith(".spec.ts")).toBe(true);
    }
    const violations = checkShardPlan(plan, files);
    expect(report(violations), `e2e shard plan violations:\n${report(violations)}`).toBe("");

    expect(plan.budgetSeconds).toBe(E2E_BUDGET_SECONDS);
    expect(E2E_BUDGET_SECONDS).toBe(480);
    expect(plan.shards.map((s) => s.id)).toEqual([1, 2, 3]);
    expect(plan.shards).toHaveLength(3);
    for (const shard of plan.shards) {
      expect(shard.specs.length).toBeGreaterThan(0);
      expect(shard.recordedSeconds).toBeGreaterThan(0);
      for (const entry of shard.specs) expect(entry.durationSeconds).toBeGreaterThanOrEqual(0);
    }
    expect(plan.provenance.source).toBe("ci");
    expect(plan.provenance.workflow).toBe("ci");
    expect(plan.provenance.job).toBe("e2e");
    expect(plan.provenance.runId).toBe(52388246467);
    expect(plan.provenance.commit.startsWith("305ee37")).toBe(true);
    expect(plan.provenance.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(plan.provenance.runner).toBe("ubuntu-24.04");
    expect(plan.provenance.method.length).toBeGreaterThan(10);
  });

  test("planted S1: a spec missing from every shard fails naming the file", () => {
    const plan = clone(manifest());
    const removed = plan.shards[0]!.specs.shift()!;
    recompute(plan);
    const violations = checkShardPlan(plan, realSpecs());
    expect(codes(violations)).toEqual(["S1"]);
    expect(violations[0]?.file).toBe(removed.file);
    expect(violations[0]?.message).toContain(removed.file);

    const extra = checkShardPlan(manifest(), [...realSpecs(), "e2e/nested/new.spec.ts"]);
    expect(codes(extra)).toEqual(["S1"]);
    expect(extra[0]?.file).toBe("e2e/nested/new.spec.ts");
    expect(extra[0]?.message).toContain("e2e/nested/new.spec.ts");
  });

  test("planted S2: a stale entry naming a nonexistent spec fails naming the file", () => {
    const plan = clone(manifest());
    plan.shards[0]!.specs.push({ file: "e2e/gone.spec.ts", durationSeconds: 1 });
    recompute(plan);
    const violations = checkShardPlan(plan, realSpecs());
    expect(codes(violations)).toEqual(["S2"]);
    expect(violations[0]?.file).toBe("e2e/gone.spec.ts");
    expect(violations[0]?.message).toContain("e2e/gone.spec.ts");
  });

  test("planted S3: a duplicated spec across shards or within one shard fails naming the file", () => {
    const across = clone(manifest());
    const moved = across.shards[1]!.specs[0]!;
    across.shards[0]!.specs.push({ ...moved });
    recompute(across);
    const violations = checkShardPlan(across, realSpecs());
    expect(codes(violations)).toEqual(["S3"]);
    expect(violations[0]?.file).toBe(moved.file);

    const within = clone(manifest());
    const repeated = within.shards[0]!.specs[0]!;
    within.shards[0]!.specs.push({ ...repeated });
    recompute(within);
    expect(codes(checkShardPlan(within, realSpecs()))).toEqual(["S3"]);
  });

  test("planted S4: wrong shard count, out-of-range or duplicate ids, empty shard and malformed plan fail", () => {
    const two = clone(manifest());
    two.shards.pop();
    recompute(two);
    const twoFiles = two.shards.flatMap((s) => s.specs.map((spec) => spec.file));
    expect(codes(checkShardPlan(two, twoFiles))).toEqual(["S4"]);

    const outOfRange = clone(manifest());
    outOfRange.shards[0]!.id = 4;
    expect(codes(checkShardPlan(outOfRange, realSpecs()))).toEqual(["S4"]);

    const duplicateIds = clone(manifest());
    duplicateIds.shards[1]!.id = 1;
    expect(codes(checkShardPlan(duplicateIds, realSpecs()))).toEqual(["S4"]);

    const empty = clone(manifest());
    const emptyShard = empty.shards[0]!;
    emptyShard.specs = [];
    emptyShard.recordedSeconds = 0;
    const remaining = empty.shards.slice(1).flatMap((s) => s.specs.map((spec) => spec.file));
    expect(codes(checkShardPlan(empty, remaining))).toEqual(["S4"]);

    for (const bad of [null, {}, { budgetSeconds: 480, shards: "nope" }]) {
      expect(codes(checkShardPlan(bad, realSpecs()))).toContain("S4");
    }
  });

  test("discoverSpecs follows symlinked spec files and symlinked directories without looping", () => {
    const root = mkdtempSync(join(tmpdir(), "dc-e2e-shards-"));
    try {
      mkdirSync(join(root, "e2e", "nested"), { recursive: true });
      mkdirSync(join(root, "shared"));
      writeFileSync(join(root, "e2e", "real.spec.ts"), "");
      writeFileSync(join(root, "e2e", "nested", "real-nested.spec.ts"), "");
      writeFileSync(join(root, "shared", "from-link.spec.ts"), "");
      symlinkSync(join(root, "e2e", "real.spec.ts"), join(root, "e2e", "link.spec.ts"));
      symlinkSync(join(root, "shared"), join(root, "e2e", "linked"), "dir");
      symlinkSync(join(root, "e2e"), join(root, "e2e", "loop"), "dir");
      expect(discoverSpecs(root)).toEqual([
        "e2e/link.spec.ts",
        "e2e/linked/from-link.spec.ts",
        "e2e/nested/real-nested.spec.ts",
        "e2e/real.spec.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("planted S5: bad duration, recorded total, budget and missing/non-CI provenance fail", () => {
    const negative = clone(manifest());
    const badSpec = negative.shards[0]!.specs[0]!;
    badSpec.durationSeconds = -1;
    recompute(negative);
    const negativeViolations = checkShardPlan(negative, realSpecs());
    expect(codes(negativeViolations)).toEqual(["S5"]);
    expect(negativeViolations[0]?.message).toContain(badSpec.file);

    const nonNumeric = clone(manifest());
    nonNumeric.shards[0]!.specs[0]!.durationSeconds = "fast" as unknown as number;
    expect(codes(checkShardPlan(nonNumeric, realSpecs()))).toContain("S5");

    const wrongTotal = clone(manifest());
    wrongTotal.shards[0]!.recordedSeconds += 10;
    const totalViolations = checkShardPlan(wrongTotal, realSpecs());
    expect(codes(totalViolations)).toEqual(["S5"]);
    expect(totalViolations[0]?.message).toContain("shard 1");

    const budget = clone(manifest());
    budget.budgetSeconds = 400;
    const budgetViolations = checkShardPlan(budget, realSpecs());
    expect(codes(budgetViolations)).toEqual(["S5"]);
    expect(budgetViolations[0]?.message).toContain("480");

    const local = clone(manifest());
    local.provenance.source = "local";
    expect(codes(checkShardPlan(local, realSpecs()))).toEqual(["S5"]);

    const missing = clone(manifest());
    delete (missing as Partial<ShardPlan>).provenance;
    expect(codes(checkShardPlan(missing, realSpecs()))).toEqual(["S5"]);
  });
});

describe("e2e shard resolver and runner", () => {
  test("unset E2E_SHARD returns every spec once; i/3 returns exactly shard i; shards partition the suite", () => {
    const plan = manifest();
    const all = realSpecs();
    const resolvedAll = resolveShard(plan, undefined);
    expect(resolvedAll).toEqual([...all].sort());
    expect(new Set(resolvedAll).size).toBe(all.length);

    const union: string[] = [];
    for (const shard of plan.shards) {
      const resolved = resolveShard(plan, `${shard.id}/3`);
      expect(resolved).toEqual(shard.specs.map((s) => s.file).sort());
      expect(resolved.length).toBeGreaterThan(0);
      union.push(...resolved);
    }
    expect(union.sort()).toEqual([...all].sort());
    expect(new Set(union).size).toBe(all.length);
  });

  test("invalid E2E_SHARD format, index or total fails with exit code 2 naming the allowed shards", () => {
    const plan = manifest();
    for (const bad of ["4/3", "0/3", "1/2", "1/4", "1/3/3", "one/3", "1/three", "1", "1/3 "]) {
      let caught: unknown;
      try {
        resolveShard(plan, bad);
      } catch (error) {
        caught = error;
      }
      expect(caught, bad).toBeInstanceOf(Error);
      const error = caught as Error & { exitCode?: number };
      expect(error.exitCode, bad).toBe(2);
      expect(error.message, bad).toContain("1/3, 2/3, 3/3");
    }
  });

  test("playwrightArgs passes explicit files after bunx playwright test", () => {
    expect(playwrightArgs(["e2e/a.spec.ts", "e2e/b.spec.ts"])).toEqual([
      "bunx",
      "playwright",
      "test",
      "e2e/a.spec.ts",
      "e2e/b.spec.ts",
    ]);
  });

  test("runner spawns Playwright with explicit files, inherits stdio/env, and propagates the child status", () => {
    const plan = manifest();
    const env = { ...process.env, E2E_SHARD: "2/3" };
    const files = resolveShard(plan, "2/3");
    let seen: { command: string; args: readonly string[]; options: { stdio: string; env: NodeJS.ProcessEnv } } | undefined;
    const status = runShard(plan, env, {
      spawn: (command, args, options) => {
        seen = { command, args, options };
        return { status: 0 };
      },
    });
    expect(status).toBe(0);
    expect(seen?.command).toBe("bunx");
    expect(seen?.args).toEqual(playwrightArgs(files).slice(1));
    expect(seen?.options.stdio).toBe("inherit");
    expect(seen?.options.env).toBe(env);

    const failing = runShard(plan, env, { spawn: () => ({ status: 7 }) });
    expect(failing).toBe(7);
  });

  test("invalid E2E_SHARD in runShard exits 2 without spawning Playwright, and the CLI exits 2", () => {
    const plan = manifest();
    const errors: string[] = [];
    let spawned = false;
    const status = runShard(plan, { E2E_SHARD: "4/3" } as NodeJS.ProcessEnv, {
      spawn: () => {
        spawned = true;
        return { status: 0 };
      },
      writeError: (line) => errors.push(line),
    });
    expect(status).toBe(2);
    expect(spawned).toBe(false);
    expect(errors.join("\n")).toContain("4/3");
    expect(errors.join("\n")).toContain("1/3, 2/3, 3/3");

    const cli = Bun.spawnSync([process.execPath, SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, E2E_SHARD: "4/3" },
    });
    expect(cli.exitCode).toBe(2);
    expect(cli.stderr.toString()).toContain("1/3, 2/3, 3/3");
  });
});

describe("duration shard docs and budget stay in sync", () => {
  test("docs/testing.md section 5 agrees the 8-minute budget and warn-not-fail; section 6 drops the count-split gap", () => {
    const testing = read("docs/testing.md");
    const budget = sectionStarting(testing, "## 5. ");
    expect(budget).toContain("Agreed");
    expect(budget).toContain("8 minutes");
    expect(budget).toContain("480");
    expect(budget).toContain("warning");
    expect(budget).toContain("does not fail");
    expect(budget).toContain("duration");
    expect(budget).toContain("e2e/shards.json");
    expect(budget).not.toMatch(/Proposed/i);

    const gaps = sectionStarting(testing, "## 6. ");
    expect(gaps).not.toContain("CI shards split by test count");
    expect(gaps).not.toContain("Screenshots are captured on every run");
    expect(gaps).toContain("None.");
  });

  test("LLD 0, LLD 7, README and scripts README describe the duration-grouped shards and budget wrapper", () => {
    const lld0 = read("docs/lld/00-platform-build-deploy.md");
    expect(lld0).toContain("e2e/shards.json");
    expect(lld0).toContain("scripts/e2e-shards.ts");
    expect(lld0).toContain("bun scripts/e2e-budget.ts -- bun run test:e2e");
    expect(lld0).toContain("480");

    const lld7 = sectionStarting(read("docs/lld/07-web-client.md"), "### 11.2 ");
    expect(lld7).toContain("duration-grouped");
    expect(lld7).toContain("e2e/shards.json");

    const readme = read("README.md");
    expect(readme).toContain("duration-grouped");
    expect(readme).toContain("e2e/shards.json");
    expect(readme).toContain("480");

    const scriptsReadme = read("scripts/README.md");
    expect(scriptsReadme).toContain("e2e/shards.json");
    expect(scriptsReadme).toMatch(/`e2e-shards\.ts`, `e2e-shards\.test\.ts`/);
    expect(scriptsReadme).toMatch(/`e2e-budget\.ts`, `e2e-budget\.test\.ts`/);
    expect(scriptsReadme).toContain("S1");
    expect(scriptsReadme).toContain("480");
  });
});
