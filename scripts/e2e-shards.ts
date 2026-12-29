import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { E2E_BUDGET_SECONDS, type SpawnResult } from "./e2e-budget";

// Duration-grouped e2e shard plan and runner (LLD 0 sections 6 and 8, docs/testing.md section 5, issue #281, TT9 TT11
// B1). `e2e/shards.json` lists the three shards explicitly with recorded per-spec durations and CI provenance.
// `checkShardPlan` fails the static plan unless every `e2e/**/*.spec.ts` appears in exactly one shard, no entry is
// stale/duplicated, shard IDs are 1..3 with non-empty lists, durations are non-negative, the budget is 480 s and CI
// provenance is present. `resolveShard` runs all specs locally when E2E_SHARD is unset, one shard for `i/3`, and exits
// 2 naming allowed shards for any other value; `playwrightArgs` passes explicit files to Playwright so local unsharded
// behavior and exit codes are preserved.

export { E2E_BUDGET_SECONDS };

export type ShardSpec = { file: string; durationSeconds: number };
export type Shard = { id: number; recordedSeconds: number; specs: ShardSpec[] };
export type ShardProvenance = {
  source: string;
  workflow: string;
  job: string;
  runId: number;
  commit: string;
  date: string;
  runner: string;
  method: string;
};
export type ShardPlan = { budgetSeconds: number; provenance: ShardProvenance; shards: Shard[] };
export type ShardViolationCode = "S1" | "S2" | "S3" | "S4" | "S5";
export type ShardViolation = { code: ShardViolationCode; file?: string; shardId?: number; message: string };
export type ShardSpawn = (
  command: string,
  args: readonly string[],
  options: { stdio: "inherit"; env: NodeJS.ProcessEnv },
) => SpawnResult;
export type ShardRunDeps = { spawn?: ShardSpawn; writeError?: (line: string) => void };

const EXPECTED_SHARDS = 3;
const SHARD_IDS = [1, 2, 3] as const;

export class ShardArgError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "ShardArgError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every `e2e/**\/*.spec.ts` under the repo root, sorted with forward slashes. Follows symlinked spec files and
 * symlinked directories (a Dirent does not report their target type), guarding against symlink cycles by real path.
 */
export function discoverSpecs(root = join(import.meta.dir, "..")): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string, ancestors: ReadonlySet<string>): void => {
    const real = realpathSync(dir);
    if (ancestors.has(real)) return;
    const next = new Set(ancestors);
    next.add(real);
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      const relative = `${prefix}/${entry.name}`;
      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(full);
          isDirectory = target.isDirectory();
          isFile = target.isFile();
        } catch {
          // A broken symlink named *.spec.ts still names an e2e spec path that must be accounted for.
          isFile = true;
        }
      }
      if (isDirectory) walk(full, relative, next);
      else if (isFile && entry.name.endsWith(".spec.ts")) out.push(relative);
    }
  };
  walk(join(root, "e2e"), "e2e", new Set());
  return out.sort();
}

/** Static policy over `e2e/shards.json` and the real spec list: empty means the plan covers the suite exactly once. */
export function checkShardPlan(plan: unknown, specFiles: readonly string[]): ShardViolation[] {
  const violations: ShardViolation[] = [];
  const add = (code: ShardViolationCode, message: string, extra: { file?: string; shardId?: number } = {}): void => {
    violations.push({ code, message, ...extra });
  };
  if (!isRecord(plan)) {
    add("S4", "shard plan must be a JSON object");
    return violations;
  }

  if (plan.budgetSeconds !== E2E_BUDGET_SECONDS) {
    add("S5", `budgetSeconds is ${JSON.stringify(plan.budgetSeconds)}, expected ${E2E_BUDGET_SECONDS}`);
  }

  const provenance = plan.provenance;
  if (!isRecord(provenance)) {
    add("S5", "provenance is missing; record the CI run, commit, date, runner and method");
  } else {
    if (provenance.source !== "ci") add("S5", `provenance.source is ${JSON.stringify(provenance.source)}, expected "ci"`);
    for (const field of ["workflow", "job", "commit", "date", "runner", "method"] as const) {
      if (typeof provenance[field] !== "string" || provenance[field].trim() === "") {
        add("S5", `provenance.${field} is missing or empty`);
      }
    }
    if (typeof provenance.runId !== "number" || !Number.isInteger(provenance.runId) || provenance.runId <= 0) {
      add("S5", `provenance.runId is ${JSON.stringify(provenance.runId)}, expected a positive integer CI run id`);
    }
    if (typeof provenance.commit === "string" && provenance.commit.trim() !== "" && !/^[0-9a-f]{7,40}$/.test(provenance.commit)) {
      add("S5", `provenance.commit ${JSON.stringify(provenance.commit)} is not a git SHA`);
    }
    if (typeof provenance.date === "string" && provenance.date.trim() !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(provenance.date)) {
      add("S5", `provenance.date ${JSON.stringify(provenance.date)} is not YYYY-MM-DD`);
    }
  }

  const shards = plan.shards;
  if (!Array.isArray(shards)) {
    add("S4", "shards must be an array");
    return violations;
  }
  if (shards.length !== EXPECTED_SHARDS) add("S4", `expected ${EXPECTED_SHARDS} shards, found ${shards.length}`);

  const seenIds = new Set<number>();
  const assignments = new Map<string, number[]>();
  for (const [index, rawShard] of shards.entries()) {
    if (!isRecord(rawShard)) {
      add("S4", `shard at index ${index} must be an object`);
      continue;
    }
    const rawId = rawShard.id;
    const id = typeof rawId === "number" && Number.isInteger(rawId) && rawId >= 1 && rawId <= EXPECTED_SHARDS ? rawId : undefined;
    if (id === undefined) {
      add("S4", `shard id ${JSON.stringify(rawId)} must be an integer in ${SHARD_IDS[0]}..${SHARD_IDS[EXPECTED_SHARDS - 1]}`);
    } else if (seenIds.has(id)) {
      add("S4", `duplicate shard id ${id}`, { shardId: id });
    } else {
      seenIds.add(id);
    }
    const label = id === undefined ? `shard id ${JSON.stringify(rawId)}` : `shard ${id}`;
    const specs = rawShard.specs;
    if (!Array.isArray(specs)) {
      add("S4", `${label} specs must be an array`, id === undefined ? {} : { shardId: id });
      continue;
    }
    if (specs.length === 0) add("S4", `${label} has no specs`, id === undefined ? {} : { shardId: id });
    let sum = 0;
    let sumValid = true;
    for (const rawEntry of specs) {
      if (!isRecord(rawEntry)) {
        add("S4", `${label} has a spec entry that is not an object`, id === undefined ? {} : { shardId: id });
        continue;
      }
      const file = rawEntry.file;
      if (typeof file !== "string" || file.trim() === "") {
        add("S4", `${label} has a spec entry without a file`, id === undefined ? {} : { shardId: id });
        continue;
      }
      const duration = rawEntry.durationSeconds;
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
        add("S5", `invalid duration for ${file} in ${label}: ${JSON.stringify(duration)}`, {
          file,
          ...(id === undefined ? {} : { shardId: id }),
        });
        sumValid = false;
      } else {
        sum += duration;
      }
      const ids = assignments.get(file) ?? [];
      ids.push(id ?? -1);
      assignments.set(file, ids);
    }
    const recorded = rawShard.recordedSeconds;
    if (typeof recorded !== "number" || !Number.isFinite(recorded) || recorded < 0) {
      add("S5", `invalid recordedSeconds for ${label}: ${JSON.stringify(recorded)}`, id === undefined ? {} : { shardId: id });
    } else if (sumValid && Math.abs(recorded - sum) > 0.05) {
      add("S5", `${label} recordedSeconds ${recorded} does not match its spec durations ${Math.round(sum * 10) / 10}`, id === undefined ? {} : { shardId: id });
    }
  }

  const actual = new Set(specFiles);
  for (const [file, ids] of assignments) {
    if (!actual.has(file)) add("S2", `stale shard entry ${file} names no existing spec (shard ${ids.join(", ")})`, { file });
    if (ids.length > 1) add("S3", `duplicate shard assignment for ${file} (shards ${ids.join(", ")})`, { file });
  }
  for (const file of specFiles) {
    if (!assignments.has(file)) add("S1", `spec ${file} is not assigned to any shard`, { file });
  }
  return violations;
}

/** All specs when `E2E_SHARD` is unset, otherwise exactly the `i/3` shard's files; bad values throw exit 2. */
export function resolveShard(plan: ShardPlan, shardEnv: string | undefined): string[] {
  const total = plan.shards.length;
  const allowed = plan.shards.map((shard) => `${shard.id}/${total}`).join(", ");
  if (shardEnv === undefined || shardEnv.trim() === "") return plan.shards.flatMap((shard) => shard.specs.map((s) => s.file)).sort();
  const match = /^(\d+)\/(\d+)$/.exec(shardEnv);
  if (match === null) {
    throw new ShardArgError(`invalid E2E_SHARD ${JSON.stringify(shardEnv)}: expected <shard>/<total>; allowed shards: ${allowed}`);
  }
  const shardId = Number(match[1]);
  const requestedTotal = Number(match[2]);
  if (requestedTotal !== total) {
    throw new ShardArgError(
      `invalid E2E_SHARD ${JSON.stringify(shardEnv)}: total ${requestedTotal} does not match the ${total}-shard plan; allowed shards: ${allowed}`,
    );
  }
  const shard = plan.shards.find((candidate) => candidate.id === shardId);
  if (shard === undefined) {
    throw new ShardArgError(
      `invalid E2E_SHARD ${JSON.stringify(shardEnv)}: shard ${shardId} is not in the plan; allowed shards: ${allowed}`,
    );
  }
  return shard.specs.map((s) => s.file).sort();
}

/** The Playwright command with explicit spec files (no count-based `--shard` split). */
export function playwrightArgs(files: readonly string[]): string[] {
  if (files.length === 0) throw new ShardArgError("no e2e specs selected");
  return ["bunx", "playwright", "test", ...files];
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: { stdio: "inherit"; env: NodeJS.ProcessEnv },
): SpawnResult {
  const result = spawnSync(command, [...args], { stdio: options.stdio, env: options.env });
  return { status: result.status, signal: result.signal, error: result.error };
}

/** Runs the resolved Playwright command, inheriting stdio/env, and returns its exit status (or 2 on bad E2E_SHARD). */
export function runShard(plan: ShardPlan, env: NodeJS.ProcessEnv, deps: ShardRunDeps = {}): number {
  const spawn = deps.spawn ?? defaultSpawn;
  const writeError = deps.writeError ?? ((line: string) => console.error(line));
  let files: string[];
  try {
    files = resolveShard(plan, env["E2E_SHARD"]);
  } catch (error) {
    if (error instanceof ShardArgError) {
      writeError(`e2e-shards: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
  const [command, ...args] = playwrightArgs(files);
  if (command === undefined) return 2;
  const result = spawn(command, args, { stdio: "inherit", env });
  if (result.error !== undefined) {
    writeError(`e2e-shards: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  let plan: unknown;
  try {
    plan = JSON.parse(readFileSync(join(root, "e2e", "shards.json"), "utf8"));
  } catch (error) {
    console.error(`e2e-shards: cannot read e2e/shards.json: ${(error as Error).message}`);
    process.exit(1);
  }
  const violations = checkShardPlan(plan, discoverSpecs(root));
  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`e2e-shards: ${violation.code}${violation.file === undefined ? "" : ` ${violation.file}`}: ${violation.message}`);
    }
    process.exit(1);
  }
  process.exit(runShard(plan as ShardPlan, process.env));
}
