import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  E2E_BUDGET_SECONDS,
  USAGE,
  budgetWarning,
  parseBudgetArgs,
  runBudgeted,
  type BudgetDeps,
  type SpawnResult,
} from "./e2e-budget";

// Unit and CLI proof for the e2e wall-time budget wrapper (LLD 0 section 8, docs/testing.md section 5, issue #281,
// TT11 TT9). The wrapper times the whole `bun run test:e2e` command and emits a GitHub warning only over 480 s; the
// child's exit status is always preserved, so over-budget never fails a green shard.

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(import.meta.dir, "e2e-budget.ts");

type SpawnCall = { command: string; args: readonly string[]; options: { stdio: "inherit"; env: NodeJS.ProcessEnv } };

function harness(
  times: [number, number],
  result: SpawnResult,
): { deps: BudgetDeps; spawnCalls: SpawnCall[]; warnings: string[]; errors: string[] } {
  let index = 0;
  const spawnCalls: SpawnCall[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const deps: BudgetDeps = {
    now: () => {
      const t = times[index];
      index += 1;
      if (t === undefined) throw new Error("clock read more than twice");
      return t;
    },
    spawn: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return result;
    },
    write: (line) => warnings.push(line),
    writeError: (line) => errors.push(line),
  };
  return { deps, spawnCalls, warnings, errors };
}

describe("e2e budget warning", () => {
  test("budget constant is 480 seconds (8 minutes)", () => {
    expect(E2E_BUDGET_SECONDS).toBe(480);
    expect(USAGE).toContain("--");
  });

  test("warning only over 480 s, naming the shard, elapsed seconds, budget and 8 minutes", () => {
    expect(budgetWarning("2/3", 480_000)).toBeNull();
    expect(budgetWarning("2/3", 479_999)).toBeNull();
    const warning = budgetWarning("2/3", 481_000);
    expect(warning).toBe("::warning title=e2e shard over budget::shard 2/3 took 481s, over the 480s (8 minute) budget");
    expect(budgetWarning(undefined, 481_000)).toContain("shard all took 481s");
    expect(budgetWarning("", 481_000)).toContain("shard all took 481s");
  });

  test("under budget runs the child with inherited stdio/env, emits no warning, preserves 0", () => {
    const env = { ...process.env, E2E_SHARD: "2/3" };
    const { deps, spawnCalls, warnings } = harness([1_000, 101_000], { status: 0 });
    expect(runBudgeted(["bun", "run", "test:e2e"], env, deps)).toBe(0);
    expect(warnings).toEqual([]);
    expect(spawnCalls).toEqual([
      { command: "bun", args: ["run", "test:e2e"], options: { stdio: "inherit", env } },
    ]);
    expect(spawnCalls[0]?.options.env).toBe(env);
  });

  test("at exactly 480 s emits no warning and preserves 0", () => {
    const { deps, warnings } = harness([0, 480_000], { status: 0 });
    expect(runBudgeted(["bun", "run", "test:e2e"], { E2E_SHARD: "1/3" }, deps)).toBe(0);
    expect(warnings).toEqual([]);
  });

  test("over budget emits the warning and preserves exit 0", () => {
    const env = { ...process.env, E2E_SHARD: "3/3" };
    const { deps, spawnCalls, warnings } = harness([0, 481_000], { status: 0 });
    expect(runBudgeted(["bun", "run", "test:e2e"], env, deps)).toBe(0);
    expect(warnings).toEqual([
      "::warning title=e2e shard over budget::shard 3/3 took 481s, over the 480s (8 minute) budget",
    ]);
    expect(spawnCalls).toHaveLength(1);
  });

  test("over budget emits the warning and preserves a non-zero child status", () => {
    const { deps, warnings } = harness([0, 481_000], { status: 7 });
    expect(runBudgeted(["bun", "run", "test:e2e"], { E2E_SHARD: "2/3" }, deps)).toBe(7);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("shard 2/3");
  });

  test("under budget preserves a non-zero child status and emits no warning", () => {
    const { deps, warnings } = harness([0, 100_000], { status: 7 });
    expect(runBudgeted(["bun", "run", "test:e2e"], { E2E_SHARD: "2/3" }, deps)).toBe(7);
    expect(warnings).toEqual([]);
  });

  test("a spawn error reports through the injected error writer and becomes exit 1 without inventing a status", () => {
    const { deps, warnings, errors } = harness([0, 100_000], { status: null, error: new Error("spawn failed") });
    expect(runBudgeted(["bun", "run", "test:e2e"], { E2E_SHARD: "2/3" }, deps)).toBe(1);
    expect(warnings).toEqual([]);
    expect(errors).toEqual(["e2e-budget: spawn failed"]);
  });
});

describe("e2e budget CLI", () => {
  test("parses the command with or without the -- Bun drops from argv, and rejects an empty command", () => {
    expect(parseBudgetArgs(["--", "bun", "run", "test:e2e"])).toEqual(["bun", "run", "test:e2e"]);
    expect(parseBudgetArgs(["bun", "run", "test:e2e"])).toEqual(["bun", "run", "test:e2e"]);
    for (const argv of [[], ["--"]]) {
      const parsed = parseBudgetArgs(argv);
      expect(typeof parsed, JSON.stringify(argv)).toBe("string");
    }
  });

  test("real child statuses propagate through the CLI (0 and 7), and malformed usage exits 2", () => {
    const ok = Bun.spawnSync([process.execPath, SCRIPT, "--", process.execPath, "-e", "process.exit(0)"], { cwd: ROOT });
    expect(ok.exitCode).toBe(0);
    const failing = Bun.spawnSync([process.execPath, SCRIPT, "--", process.execPath, "-e", "process.exit(7)"], { cwd: ROOT });
    expect(failing.exitCode).toBe(7);
    const usage = Bun.spawnSync([process.execPath, SCRIPT], { cwd: ROOT });
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr.toString()).toContain("usage");
  });
});
