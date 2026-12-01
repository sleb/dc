// Client/server compatibility gate (LLD 5 sections 2.6 and 10.4, issue #44).
//
// This module is the seam the red phase types and the green phase implements. The gate regenerates the JSON Schema of
// every `CALLABLES` request and response with the pinned zod and compares it with the frozen snapshot for the current
// `CONTRACT_V` under the additive rules of LLD 5 section 2.6. It never writes; `--write` (`bun run contracts:snapshot`)
// is the only writer.
//
// Nothing here is implemented yet: the red tests fail on these throws, not on a missing import.

/** One JSON Schema body. */
export type JsonSchema = Record<string, unknown>;

/** The frozen snapshot format: one request and one response schema per callable, plus the header the gate pins. */
export interface Snapshot {
  contractV: number;
  zod: string;
  callables: Record<string, { req: JsonSchema; res: JsonSchema }>;
}

/** The committed snapshots' directory (one file per released `CONTRACT_V`). */
export const COMPAT_DIR = "";

export interface SnapshotTarget {
  /** The directory holding `v{contractV}.json`; defaults to `packages/contracts/compat`. */
  dir?: string;
  /** Defaults to the contracts' `CONTRACT_V`. */
  contractV?: number;
}

export interface CheckResult {
  ok: boolean;
  violations: string[];
}

/** Exports in `functions/exports.json` that are not callables (triggers and the blocking function). */
export const NON_CALLABLE_EXPORTS = ["beforeEmailSent", "deletionRunner", "identityOutbox"] as const;

/** Callables with a contract pair that is not in `CALLABLES` (asserted to be the only exemption, CT1). */
export const EXEMPT_CALLABLES = ["ping"] as const;

export const SCHEMA_OPTIONS = { target: "draft-2020-12", unrepresentable: "throw", reused: "inline" } as const;

export function zodVersion(): string {
  throw new Error("compat gate is not implemented (green phase)");
}

export function generateJsonSchema(_schema: unknown, _io: "input" | "output"): JsonSchema {
  throw new Error("compat gate is not implemented (green phase)");
}

export function generateSnapshot(): Snapshot {
  throw new Error("compat gate is not implemented (green phase)");
}

export function serializeSnapshot(_snapshot: Snapshot): string {
  throw new Error("compat gate is not implemented (green phase)");
}

export function compareSnapshots(_base: Snapshot, _next: Snapshot): string[] {
  throw new Error("compat gate is not implemented (green phase)");
}

export function exportViolations(_options: { exports?: string[] } = {}): string[] {
  throw new Error("compat gate is not implemented (green phase)");
}

export function snapshotPath(_dir: string, _contractV: number): string {
  throw new Error("compat gate is not implemented (green phase)");
}

export function writeSnapshot(_options: SnapshotTarget = {}): { path: string; changed: boolean } {
  throw new Error("compat gate is not implemented (green phase)");
}

export function checkCompat(_options: SnapshotTarget & { generate?: () => Snapshot } = {}): CheckResult {
  throw new Error("compat gate is not implemented (green phase)");
}
