// Red-phase stub for #281; the green commit replaces this with the budget wrapper.
export const E2E_BUDGET_SECONDS = 480;
export const USAGE = "";

export type SpawnResult = { status: number | null; signal?: NodeJS.Signals | null; error?: Error };
export type BudgetDeps = {
  now: () => number;
  spawn: (command: string, args: readonly string[], options: { stdio: "inherit"; env: NodeJS.ProcessEnv }) => SpawnResult;
  write: (line: string) => void;
};

export function budgetWarning(_shard: string | undefined, _elapsedMs: number, _budgetSeconds = E2E_BUDGET_SECONDS): string | null {
  throw new Error("not implemented");
}

export function parseBudgetArgs(_argv: readonly string[]): string[] | string {
  throw new Error("not implemented");
}

export function runBudgeted(_command: readonly string[], _env: NodeJS.ProcessEnv = process.env, _deps: Partial<BudgetDeps> = {}): number {
  throw new Error("not implemented");
}

if (import.meta.main) {
  console.error("not implemented");
  process.exit(1);
}
