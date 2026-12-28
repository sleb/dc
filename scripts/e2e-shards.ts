// Red-phase stub for #281; the green commit replaces this with the shard resolver and runner.
export { E2E_BUDGET_SECONDS } from "./e2e-budget";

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
export type ShardSpawn = (command: string, args: readonly string[], options: { stdio: "inherit"; env: NodeJS.ProcessEnv }) => SpawnResult;
export type ShardRunDeps = { spawn?: ShardSpawn; writeError?: (line: string) => void };

import type { SpawnResult } from "./e2e-budget";

export class ShardArgError extends Error {
  readonly exitCode = 2;
}

export function discoverSpecs(_root = ""): string[] {
  throw new Error("not implemented");
}

export function checkShardPlan(_plan: unknown, _specFiles: readonly string[]): ShardViolation[] {
  throw new Error("not implemented");
}

export function resolveShard(_plan: ShardPlan, _shardEnv: string | undefined): string[] {
  throw new Error("not implemented");
}

export function playwrightArgs(_files: readonly string[]): string[] {
  throw new Error("not implemented");
}

export function runShard(_plan: ShardPlan, _env: NodeJS.ProcessEnv, _deps: ShardRunDeps = {}): number {
  throw new Error("not implemented");
}

if (import.meta.main) {
  console.error("not implemented");
  process.exit(1);
}
