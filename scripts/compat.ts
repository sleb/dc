// Client/server compatibility gate (LLD 5 sections 2.6 and 10.4, issue #44).
//
// The gate regenerates the JSON Schema of every `CALLABLES` request and response with the pinned zod and compares it
// with the frozen snapshot for the current `CONTRACT_V` under the additive rules of LLD 5 section 2.6:
//
//   request   may gain optional properties only; the required set may not change; a bound may widen, never narrow.
//   response  may gain properties only; nothing is removed or retyped.
//   both      enum members may be added, never removed; no retype, const, pattern, format or default change.
//   callables may be added, never removed.
//   anyOf     arms are a set: reordering passes, and every old arm must fit some new arm.
//
// Snapshots are per wire version (`compat/v{CONTRACT_V}.json`), so a `CONTRACT_V` bump must commit its own file. The
// gate never writes; `--write` (`bun run contracts:snapshot`) is the only writer and is byte-idempotent.
//
// Zod cannot represent `superRefine` (the `detail`-to-`reason` coupling in `RejectionSchema`) or a transform. That is a
// known structural gap: the coupling stays a contracts test (CT17), and `unrepresentable: "throw"` keeps any new
// unrepresentable type from being dropped silently.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CALLABLES } from "../packages/contracts/src/callables";
import { toJsonSchema } from "../packages/contracts/src/json-schema";
import type { ZodType } from "../packages/contracts/src/json-schema";
import { CONTRACT_V } from "../packages/contracts/src/version";

const ROOT = join(import.meta.dir, "..");
export const COMPAT_DIR = join(ROOT, "packages/contracts/compat");
const CONTRACTS_PACKAGE = join(ROOT, "packages/contracts/package.json");
const EXPORTS_JSON = join(ROOT, "functions/exports.json");

/** One JSON Schema body. */
export type JsonSchema = Record<string, unknown>;

/** The frozen snapshot format: one request and one response schema per callable, plus the header the gate pins. */
export interface Snapshot {
  contractV: number;
  zod: string;
  callables: Record<string, { req: JsonSchema; res: JsonSchema }>;
}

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

/** The zod version the contracts pin. The snapshot header records it so a generator bump is visible in review. */
export function zodVersion(): string {
  const pkg = JSON.parse(readFileSync(CONTRACTS_PACKAGE, "utf8")) as { dependencies?: Record<string, string> };
  const version = pkg.dependencies?.["zod"];
  if (!version) throw new Error("packages/contracts/package.json does not pin zod");
  return version;
}

/** Stable key order, so a snapshot is byte-identical on every machine and every run. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = canonical((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

export function generateJsonSchema(schema: ZodType, io: "input" | "output"): JsonSchema {
  return canonical(toJsonSchema(schema, { ...SCHEMA_OPTIONS, io })) as JsonSchema;
}

/** A fresh generation of every `CALLABLES` pair, request on the input side and response on the output side. */
export function generateSnapshot(): Snapshot {
  const callables: Snapshot["callables"] = {};
  for (const [name, pair] of Object.entries(CALLABLES).sort(([a], [b]) => a.localeCompare(b))) {
    callables[name] = { req: generateJsonSchema(pair.req, "input"), res: generateJsonSchema(pair.res, "output") };
  }
  return { contractV: CONTRACT_V, zod: zodVersion(), callables };
}

export function serializeSnapshot(snapshot: Snapshot): string {
  return `${JSON.stringify(canonical(snapshot), null, 2)}\n`;
}

export function snapshotPath(dir: string, contractV: number): string {
  return join(dir, `v${contractV}.json`);
}

/** The committed file a run should compare against, for a readable failure. */
const displayPath = (dir: string, contractV: number): string => relative(ROOT, snapshotPath(dir, contractV)) || snapshotPath(dir, contractV);

// ---------------------------------------------------------------------------
// The export list (CT1)
// ---------------------------------------------------------------------------

export function exportViolations(options: { exports?: string[] } = {}): string[] {
  const exported = options.exports ?? (JSON.parse(readFileSync(EXPORTS_JSON, "utf8")) as string[]);
  const nonCallables = new Set<string>(NON_CALLABLE_EXPORTS);
  const shipped = exported.filter((name) => !nonCallables.has(name));
  const withPair = new Set<string>([...Object.keys(CALLABLES), ...EXEMPT_CALLABLES]);
  const violations: string[] = [];

  for (const name of shipped) {
    if (!withPair.has(name)) {
      violations.push(`functions/exports.json ships callable "${name}" with no contract pair in packages/contracts/src/callables.ts (and it is not the exempt ping); add the pair before shipping it`);
    }
  }
  for (const name of withPair) {
    if (!shipped.includes(name)) violations.push(`CALLABLES has "${name}" but functions/exports.json does not export it; a contract pair for an unshipped callable is dead`);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The additive comparison (CT3 to CT10, CT13)
// ---------------------------------------------------------------------------

type Side = "request" | "response";
interface CompareContext {
  side: Side;
  name: string;
  out: string[];
}

const fail = (ctx: CompareContext, path: string, message: string): void => {
  ctx.out.push(`${ctx.side} ${ctx.name}${path ? ` at ${path}` : ""}: ${message}`);
};
const child = (path: string, key: string | number): string => (path === "" ? String(key) : `${path}.${key}`);
const objectOf = (value: unknown): Record<string, JsonSchema> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, JsonSchema>) : {};
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function compareEnum(oldSchema: JsonSchema, newSchema: JsonSchema, ctx: CompareContext, path: string): boolean {
  const oldEnum = Array.isArray(oldSchema["enum"]) ? oldSchema["enum"] : undefined;
  const newEnum = Array.isArray(newSchema["enum"]) ? newSchema["enum"] : undefined;
  if (oldEnum === undefined && newEnum === undefined) return false;
  if (oldEnum === undefined) {
    // A new closed set is only safe on the response side (the server emits less). On a request it narrows.
    if (ctx.side === "request") fail(ctx, path, "a request enum was added where any value was accepted; that narrows the accepted set");
    return true;
  }
  if (newEnum === undefined) {
    // Dropping a closed set widens a request (safe) and can emit new members in a response (not safe).
    if (ctx.side === "response") fail(ctx, path, "the response enum was removed; a new member can now reach old clients");
    return true;
  }
  for (const member of oldEnum) {
    if (!newEnum.some((value) => same(value, member))) fail(ctx, child(path, "enum"), `enum member ${JSON.stringify(member)} was removed; enum members may be added, never removed`);
  }
  return true;
}

function compareConst(oldSchema: JsonSchema, newSchema: JsonSchema, ctx: CompareContext, path: string): boolean {
  const hasOld = Object.prototype.hasOwnProperty.call(oldSchema, "const");
  const hasNew = Object.prototype.hasOwnProperty.call(newSchema, "const");
  if (!hasOld && !hasNew) return false;
  if (hasOld && hasNew) {
    if (!same(oldSchema["const"], newSchema["const"])) fail(ctx, path, `const changed from ${JSON.stringify(oldSchema["const"])} to ${JSON.stringify(newSchema["const"])}`);
    return true;
  }
  if (hasNew) {
    if (ctx.side === "request") fail(ctx, path, "a request const was added where any value was accepted; that narrows the accepted set");
  } else if (ctx.side === "response") {
    fail(ctx, path, "the response const was removed; a different value can now reach old clients");
  }
  return true;
}

function compareRequestBounds(oldSchema: JsonSchema, newSchema: JsonSchema, ctx: CompareContext, path: string): void {
  if (ctx.side !== "request") return;
  const lower = ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"];
  const upper = ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"];
  for (const key of lower) {
    const before = oldSchema[key];
    const after = newSchema[key];
    if (typeof before === "number" && typeof after === "number") {
      if (after > before) fail(ctx, path, `${key} narrowed from ${before} to ${after}`);
    } else if (typeof before !== "number" && typeof after === "number") {
      fail(ctx, path, `${key} was added (${after}); that narrows the accepted request`);
    }
  }
  for (const key of upper) {
    const before = oldSchema[key];
    const after = newSchema[key];
    if (typeof before === "number" && typeof after === "number") {
      if (after < before) fail(ctx, path, `${key} narrowed from ${before} to ${after}`);
    } else if (typeof before !== "number" && typeof after === "number") {
      fail(ctx, path, `${key} was added (${after}); that narrows the accepted request`);
    }
  }
  if (!same(oldSchema["multipleOf"], newSchema["multipleOf"])) fail(ctx, path, `multipleOf changed from ${JSON.stringify(oldSchema["multipleOf"])} to ${JSON.stringify(newSchema["multipleOf"])}`);
  if (newSchema["uniqueItems"] === true && oldSchema["uniqueItems"] !== true) fail(ctx, path, "uniqueItems was added; that narrows the accepted request");
}

function compareSchema(oldSchema: JsonSchema, newSchema: JsonSchema, ctx: CompareContext, path: string): void {
  // A union is a set of arms: order is not meaningful, and every old arm must still fit some new arm.
  if (Array.isArray(oldSchema["anyOf"]) || Array.isArray(newSchema["anyOf"])) {
    const oldArms = Array.isArray(oldSchema["anyOf"]) ? (oldSchema["anyOf"] as JsonSchema[]) : [oldSchema];
    const newArms = Array.isArray(newSchema["anyOf"]) ? (newSchema["anyOf"] as JsonSchema[]) : [newSchema];
    oldArms.forEach((arm, index) => {
      const fits = newArms.some((candidate) => {
        const scratch: string[] = [];
        compareSchema(arm, candidate, { ...ctx, out: scratch }, path);
        return scratch.length === 0;
      });
      if (!fits) fail(ctx, child(path, `anyOf[${index}]`), "old anyOf arm no longer fits any new arm");
    });
    return;
  }

  if (!same(oldSchema["$schema"], newSchema["$schema"])) fail(ctx, path, `$schema changed from ${JSON.stringify(oldSchema["$schema"])} to ${JSON.stringify(newSchema["$schema"])}`);
  if (!same(oldSchema["type"], newSchema["type"])) fail(ctx, path, `type changed from ${JSON.stringify(oldSchema["type"])} to ${JSON.stringify(newSchema["type"])}`);
  if (!same(oldSchema["pattern"], newSchema["pattern"])) fail(ctx, path, `pattern changed from ${JSON.stringify(oldSchema["pattern"])} to ${JSON.stringify(newSchema["pattern"])}`);
  if (!same(oldSchema["format"], newSchema["format"])) fail(ctx, path, `format changed from ${JSON.stringify(oldSchema["format"])} to ${JSON.stringify(newSchema["format"])}`);
  if (!same(oldSchema["default"], newSchema["default"])) fail(ctx, path, `default changed from ${JSON.stringify(oldSchema["default"])} to ${JSON.stringify(newSchema["default"])}`);
  if (!same(oldSchema["additionalProperties"], newSchema["additionalProperties"])) {
    fail(ctx, path, `additionalProperties changed from ${JSON.stringify(oldSchema["additionalProperties"])} to ${JSON.stringify(newSchema["additionalProperties"])}`);
  }

  const enumCompared = compareEnum(oldSchema, newSchema, ctx, path);
  if (!enumCompared) compareConst(oldSchema, newSchema, ctx, path);

  const oldIsObject = oldSchema["type"] === "object" || oldSchema["properties"] !== undefined || oldSchema["required"] !== undefined;
  const newIsObject = newSchema["type"] === "object" || newSchema["properties"] !== undefined || newSchema["required"] !== undefined;
  if (oldIsObject || newIsObject) {
    if (!oldIsObject || !newIsObject) {
      fail(ctx, path, "an object schema became a non-object schema (or the reverse)");
      return;
    }
    const oldProperties = objectOf(oldSchema["properties"]);
    const newProperties = objectOf(newSchema["properties"]);
    const oldRequired = strings(oldSchema["required"]);
    const newRequired = strings(newSchema["required"]);

    for (const key of Object.keys(oldProperties)) {
      if (!(key in newProperties)) fail(ctx, child(child(path, "properties"), key), `property "${key}" was removed`);
    }
    for (const key of Object.keys(newProperties)) {
      if (key in oldProperties) continue;
      if (ctx.side === "request" && newRequired.includes(key)) {
        fail(ctx, child(child(path, "properties"), key), `required request property "${key}" was added; a request may gain optional properties only`);
      }
    }
    for (const key of oldRequired) {
      if (!newRequired.includes(key)) fail(ctx, path, `required property "${key}" was removed from required`);
    }
    if (ctx.side === "request") {
      for (const key of newRequired) {
        if (!oldRequired.includes(key) && key in oldProperties) fail(ctx, path, `request property "${key}" became required`);
      }
    }
    for (const [key, oldProperty] of Object.entries(oldProperties)) {
      const newProperty = newProperties[key];
      if (newProperty) compareSchema(oldProperty, newProperty, ctx, child(child(path, "properties"), key));
    }
  }

  if (oldSchema["items"] !== undefined || newSchema["items"] !== undefined) {
    const oldItems = objectOf(oldSchema["items"]);
    const newItems = objectOf(newSchema["items"]);
    if (oldSchema["items"] !== undefined && newSchema["items"] !== undefined) compareSchema(oldItems, newItems, ctx, child(path, "items"));
    else if (ctx.side === "request" && oldSchema["items"] === undefined) fail(ctx, child(path, "items"), "array items were constrained; that narrows the accepted request");
  }

  compareRequestBounds(oldSchema, newSchema, ctx, path);
}

/** Every additive-rule violation between the frozen baseline and a fresh generation. Empty is compatible. */
export function compareSnapshots(base: Snapshot, next: Snapshot): string[] {
  const out: string[] = [];
  for (const name of Object.keys(base.callables).sort()) {
    const before = base.callables[name];
    const after = next.callables[name];
    if (!before) continue;
    if (!after) {
      out.push(`callable "${name}" was removed from CALLABLES; removing a callable is a breaking change (bump CONTRACT_V and keep an adapter)`);
      continue;
    }
    compareSchema(before.req, after.req, { side: "request", name, out }, "");
    compareSchema(before.res, after.res, { side: "response", name, out }, "");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Read and write (CT11, CT12, CT15, CT16)
// ---------------------------------------------------------------------------

function snapshotVersion(file: string): number {
  const match = /^v(\d+)\.json$/.exec(file);
  return match?.[1] === undefined ? Number.NaN : Number(match[1]);
}

/** Write (or leave alone) the snapshot for `CONTRACT_V`. Returns whether any byte changed. */
export function writeSnapshot(options: SnapshotTarget = {}): { path: string; changed: boolean } {
  const dir = options.dir ?? COMPAT_DIR;
  const contractV = options.contractV ?? CONTRACT_V;
  const path = snapshotPath(dir, contractV);
  const text = serializeSnapshot({ ...generateSnapshot(), contractV });
  let before = "";
  try {
    before = readFileSync(path, "utf8");
  } catch {
    before = "";
  }
  mkdirSync(dir, { recursive: true });
  const changed = before !== text;
  if (changed) writeFileSync(path, text);
  return { path, changed };
}

/** The gate. Read-only: it never creates, writes or deletes a file. */
export function checkCompat(options: SnapshotTarget & { generate?: () => Snapshot } = {}): CheckResult {
  const dir = options.dir ?? COMPAT_DIR;
  const contractV = options.contractV ?? CONTRACT_V;
  const generate = options.generate ?? generateSnapshot;
  const violations = exportViolations();

  let files: string[] = [];
  try {
    files = readdirSync(dir);
  } catch {
    files = [];
  }
  for (const file of files) {
    const version = snapshotVersion(file);
    if (!Number.isNaN(version) && version > contractV) {
      violations.push(`packages/contracts/compat/${file} is a snapshot for CONTRACT_V=${version}, above CONTRACT_V=${contractV}; a rollback needs its own CONTRACT_V bump and an adapter, not a newer snapshot`);
    }
  }

  const path = snapshotPath(dir, contractV);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    violations.push(`${displayPath(dir, contractV)} is missing for CONTRACT_V=${contractV}; run bun run contracts:snapshot and commit the file`);
    return { ok: false, violations };
  }

  let base: Snapshot;
  try {
    base = JSON.parse(text) as Snapshot;
  } catch {
    violations.push(`${displayPath(dir, contractV)} is not valid JSON; regenerate it with bun run contracts:snapshot`);
    return { ok: false, violations };
  }
  if (base.contractV !== contractV) violations.push(`${displayPath(dir, contractV)} names CONTRACT_V=${String(base.contractV)}, not ${contractV}`);
  if (base.zod !== zodVersion()) violations.push(`${displayPath(dir, contractV)} was generated with zod ${String(base.zod)}, but packages/contracts pins ${zodVersion()}; regenerate it with bun run contracts:snapshot`);

  violations.push(...compareSnapshots(base, generate()));
  return { ok: violations.length === 0, violations };
}

// ---------------------------------------------------------------------------
// CLI: `bun run test:compat` (check) and `bun run contracts:snapshot` (`--write`)
// ---------------------------------------------------------------------------

const USAGE = "usage: bun scripts/compat.ts [--write]";

if (import.meta.main) {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--write");
  if (unknown.length > 0) {
    console.error(`compat: unknown argument: ${unknown[0] ?? ""}\n${USAGE}`);
    process.exit(2);
  }
  if (args.includes("--write")) {
    const { path, changed } = writeSnapshot();
    console.log(`compat: ${relative(ROOT, path)} ${changed ? "written" : "unchanged"}`);
    process.exit(0);
  }
  const result = checkCompat();
  if (result.ok) {
    console.log(`compat: ok (${Object.keys(CALLABLES).length} callables at CONTRACT_V=${CONTRACT_V})`);
    process.exit(0);
  }
  for (const violation of result.violations) console.error(`compat: FAIL ${violation}`);
  process.exit(1);
}
