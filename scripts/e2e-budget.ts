import { spawnSync } from "node:child_process";

// Wall-time budget wrapper for the CI e2e step (LLD 0 section 8, docs/testing.md section 5, issue #281, TT11 TT9).
// It times the whole `bun run test:e2e` command with an injectable clock/spawn, emits a GitHub warning only when
// elapsed exceeds 480 s, and always exits with the child's status so an over-budget green shard never fails the job.

export const E2E_BUDGET_SECONDS = 480;
export const USAGE = "usage: bun scripts/e2e-budget.ts -- <command...>";

export type SpawnResult = { status: number | null; signal?: NodeJS.Signals | null | undefined; error?: Error | undefined };
export type BudgetDeps = {
  now: () => number;
  spawn: (command: string, args: readonly string[], options: { stdio: "inherit"; env: NodeJS.ProcessEnv }) => SpawnResult;
  write: (line: string) => void;
  writeError: (line: string) => void;
};

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: { stdio: "inherit"; env: NodeJS.ProcessEnv },
): SpawnResult {
  const result = spawnSync(command, [...args], { stdio: options.stdio, env: options.env });
  return { status: result.status, signal: result.signal, error: result.error };
}

function defaultWrite(line: string): void {
  console.log(line);
}

function defaultWriteError(line: string): void {
  console.error(line);
}

/** Parses the CLI; a string is a usage error. Bun drops the `--` separator from process.argv, so accept either form. */
export function parseBudgetArgs(argv: readonly string[]): string[] | string {
  const command = argv[0] === "--" ? argv.slice(1) : argv;
  if (command.length === 0 || command[0] === undefined || command[0] === "") return "expected a command after --";
  return [...command];
}

/** The GitHub workflow warning line for an over-budget run, or null at or under the budget. */
export function budgetWarning(shard: string | undefined, elapsedMs: number, budgetSeconds = E2E_BUDGET_SECONDS): string | null {
  if (elapsedMs <= budgetSeconds * 1000) return null;
  const elapsedSeconds = Math.ceil(elapsedMs / 1000);
  const label = shard !== undefined && shard.trim() !== "" ? shard : "all";
  const minutes = Math.round(budgetSeconds / 60);
  return `::warning title=e2e shard over budget::shard ${label} took ${elapsedSeconds}s, over the ${budgetSeconds}s (${minutes} minute) budget`;
}

/** Runs the child command, writes a warning only over budget, and returns the child's exit status untouched. */
export function runBudgeted(
  command: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: Partial<BudgetDeps> = {},
): number {
  const now = deps.now ?? Date.now;
  const spawn = deps.spawn ?? defaultSpawn;
  const write = deps.write ?? defaultWrite;
  const writeError = deps.writeError ?? defaultWriteError;
  const [executable, ...args] = command;
  if (executable === undefined) return 2;
  const start = now();
  const result = spawn(executable, args, { stdio: "inherit", env });
  const elapsedMs = now() - start;
  const warning = budgetWarning(env["E2E_SHARD"], elapsedMs);
  if (warning !== null) write(warning);
  if (result.error !== undefined) {
    writeError(`e2e-budget: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

if (import.meta.main) {
  const parsed = parseBudgetArgs(process.argv.slice(2));
  if (typeof parsed === "string") {
    console.error(`e2e-budget: ${parsed}\n${USAGE}`);
    process.exit(2);
  }
  process.exit(runBudgeted(parsed));
}
