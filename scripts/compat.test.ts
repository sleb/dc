import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { BigIntSchema, DefaultedObjectSchema, DiscriminatedUnionSchema, ReusedObjectSchema } from "../packages/contracts/test/fixtures/json-schema";
import {
  COMPAT_DIR,
  SCHEMA_OPTIONS,
  compareSnapshots,
  checkCompat,
  exportViolations,
  generateJsonSchema,
  generateSnapshot,
  serializeSnapshot,
  snapshotPath,
  writeSnapshot,
} from "./compat";
import type { JsonSchema, Snapshot } from "./compat";
import { CONTRACT_V } from "../packages/contracts/src/version";

// CT1 to CT16 (issue #44): the client/server compatibility gate. Every rule is asserted against a synthetic snapshot
// pairs; the committed baseline is compared with a fresh generation once (CT2). A rule that is not load-bearing is
// caught in the mutation pass (phase 5).

const DRAFT = "https://json-schema.org/draft/2020-12/schema";
const ZOD = "4.6.7";
const int = (extra: Record<string, unknown> = {}): JsonSchema => ({ type: "integer", ...extra });
const str = (extra: Record<string, unknown> = {}): JsonSchema => ({ type: "string", ...extra });
const obj = (properties: Record<string, JsonSchema>, required: string[] = Object.keys(properties), extra: Record<string, unknown> = {}): JsonSchema => ({
  $schema: DRAFT,
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...extra,
});
const pair = (req: JsonSchema, res: JsonSchema = obj({ ok: { type: "boolean", const: true } })): { req: JsonSchema; res: JsonSchema } => ({ req, res });
const one = (req: JsonSchema, res?: JsonSchema): Snapshot => ({ contractV: 1, zod: ZOD, callables: { thing: pair(req, res) } });
const named = (callables: Record<string, { req: JsonSchema; res: JsonSchema }>): Snapshot => ({ contractV: 1, zod: ZOD, callables });
const compare = (base: Snapshot, next: Snapshot): string[] => compareSnapshots(base, next);
const messages = (base: Snapshot, next: Snapshot): string => compare(base, next).join("\n");

/** A temp directory containing `v{version}.json`; the gate never writes, so tests own every byte. */
function baseline(snapshot: Snapshot): { dir: string; path: string; text: string } {
  const dir = mkdtempSync(join(tmpdir(), "dc-compat-"));
  const path = join(dir, `v${snapshot.contractV}.json`);
  const text = serializeSnapshot(snapshot);
  writeFileSync(path, text);
  return { dir, path, text };
}

test("CT1 every shipped callable has a contract pair, ping is the only exemption, and a pair that is not shipped fails", () => {
  expect(exportViolations()).toEqual([]);

  const missing = exportViolations({ exports: ["ping", "command", "mystery", "beforeEmailSent"] });
  expect(missing.join("\n")).toContain("mystery");
  expect(missing.join("\n")).toContain("callables.ts");

  const unshipped = exportViolations({ exports: ["ping", "beforeEmailSent"] });
  expect(unshipped.join("\n")).toContain("command");
  expect(unshipped.join("\n")).toContain("exports.json");
});

test("CT2 the committed v1 baseline is byte-identical to a fresh generation and a stale snapshot fails", () => {
  const path = snapshotPath(COMPAT_DIR, CONTRACT_V);
  const text = readFileSync(path, "utf8");
  const base = JSON.parse(text) as Snapshot;
  expect(base.contractV).toBe(CONTRACT_V);
  expect(base.zod).toBe(ZOD);
  // Byte-identical, not merely compatible: the committed file is the frozen baseline, so any drift is stale.
  expect(text).toBe(serializeSnapshot(generateSnapshot()));
  expect(Object.keys(base.callables).sort()).toEqual(Object.keys(generateSnapshot().callables).sort());

  // An additive change that forgot `contracts:snapshot` is stale; CT3 to CT13 stay the diagnostic for what changed.
  const { dir } = baseline(one(obj({ v: int() })));
  const stale = checkCompat({ dir, contractV: 1, generate: () => one(obj({ v: int(), note: str() }, ["v"])) });
  expect(stale.ok).toBe(false);
  expect(stale.violations.join("\n")).toContain("stale");
  expect(stale.violations.join("\n")).toContain("contracts:snapshot");
});

test("CT3 a request may gain an optional property", () => {
  const base = one(obj({ v: int() }));
  const next = one(obj({ v: int(), note: str() }, ["v"]));
  expect(compare(base, next)).toEqual([]);
});

test("CT4 adding a required request property fails, naming the callable, side and path", () => {
  const base = one(obj({ v: int() }));
  const next = one(obj({ v: int(), note: str() }, ["v", "note"]));
  const out = compare(base, next);
  expect(out).toHaveLength(1);
  expect(out[0]).toContain("thing");
  expect(out[0]).toContain("request");
  expect(out[0]).toContain("note");
  expect(out[0]).toContain("required");
});

test("CT5 removing a request property, or a required one from the required set, fails", () => {
  const removed = compare(one(obj({ v: int(), note: str() })), one(obj({ v: int() })));
  expect(removed.join("\n")).toContain("note");
  expect(removed.join("\n")).toContain("removed");

  const requiredLoss = compare(one(obj({ v: int(), note: str() }, ["v", "note"])), one(obj({ v: int(), note: str() }, ["v"])));
  expect(requiredLoss.join("\n")).toContain("note");
  expect(requiredLoss.join("\n")).toContain("required");
});

test("CT6 a changed type, const, pattern, format or default fails on either side", () => {
  const cases: { name: string; base: JsonSchema; next: JsonSchema }[] = [
    { name: "type", base: int(), next: str() },
    { name: "const", base: { type: "boolean", const: true }, next: { type: "boolean", const: false } },
    { name: "pattern", base: str({ pattern: "^a$" }), next: str({ pattern: "^b$" }) },
    { name: "format", base: str({ format: "email" }), next: str({ format: "uri" }) },
    { name: "default", base: str({ default: "a" }), next: str({ default: "b" }) },
  ];
  for (const c of cases) {
    const request = messages(one(obj({ v: c.base })), one(obj({ v: c.next })));
    expect([c.name, request]).not.toEqual([c.name, ""]);
    expect([c.name, request.includes(c.name === "const" ? "const" : c.name)]).toEqual([c.name, true]);

    const response = messages(one(obj({ v: int() }), obj({ ok: c.base })), one(obj({ v: int() }), obj({ ok: c.next })));
    expect([c.name, response]).not.toEqual([c.name, ""]);
  }
});

test("CT7 an enum member may be added on either side; removing one fails on either side", () => {
  expect(compare(one(obj({ v: { type: "string", enum: ["A"] } })), one(obj({ v: { type: "string", enum: ["A", "B"] } })))).toEqual([]);
  expect(messages(one(obj({ v: { type: "string", enum: ["A", "B"] } })), one(obj({ v: { type: "string", enum: ["A"] } })))).toContain("enum");

  expect(compare(one(obj({ v: int() }), obj({ ok: { type: "string", enum: ["A"] } })), one(obj({ v: int() }), obj({ ok: { type: "string", enum: ["A", "B"] } })))).toEqual([]);
  expect(messages(one(obj({ v: int() }), obj({ ok: { type: "string", enum: ["A", "B"] } })), one(obj({ v: int() }), obj({ ok: { type: "string", enum: ["A"] } })))).toContain("enum");
});

test("CT8 a narrowed request bound fails and a widened one passes", () => {
  const narrowed: [JsonSchema, JsonSchema][] = [
    [int({ minimum: 0 }), int({ minimum: 1 })],
    [int({ maximum: 10 }), int({ maximum: 9 })],
    [str({ minLength: 1 }), str({ minLength: 2 })],
    [str({ maxLength: 10 }), str({ maxLength: 9 })],
    [{ type: "array", items: str(), maxItems: 3 }, { type: "array", items: str(), maxItems: 2 }],
  ];
  for (const [base, next] of narrowed) expect([JSON.stringify(next), messages(one(obj({ v: base })), one(obj({ v: next })))]).not.toEqual([JSON.stringify(next), ""]);

  const widened: [JsonSchema, JsonSchema][] = [
    [int({ minimum: 1 }), int({ minimum: 0 })],
    [int({ maximum: 9 }), int({ maximum: 10 })],
    [str({ maxLength: 9 }), str({ maxLength: 10 })],
    [str({ maxLength: 10 }), str()],
  ];
  for (const [base, next] of widened) expect(messages(one(obj({ v: base })), one(obj({ v: next })))).toBe("");

  // Adding a bound where there was none narrows; removing one widens.
  expect(messages(one(obj({ v: int() })), one(obj({ v: int({ maximum: 10 }) })))).not.toBe("");
  expect(messages(one(obj({ v: int({ maximum: 10 }) })), one(obj({ v: int() })))).toBe("");
});

test("CT9 a response may gain a property; removing one or changing additionalProperties fails", () => {
  const base = obj({ ok: { type: "boolean", const: true }, v: int() });
  const added = obj({ ok: { type: "boolean", const: true }, v: int(), note: str() });
  expect(compare(one(obj({ v: int() }), base), one(obj({ v: int() }), added))).toEqual([]);

  const removed = compare(one(obj({ v: int() }), base), one(obj({ v: int() }), obj({ ok: { type: "boolean", const: true } })));
  expect(removed.join("\n")).toContain("v");
  expect(removed.join("\n")).toContain("removed");

  const changed = compare(one(obj({ v: int() }), base), one(obj({ v: int() }), obj({ ok: { type: "boolean", const: true }, v: int() }, ["ok", "v"], { additionalProperties: true })));
  expect(changed.join("\n")).toContain("additionalProperties");
});

test("CT10 removing a callable fails; adding one passes", () => {
  const a = obj({ v: int() });
  const b = obj({ v: str() });
  const removed = compare(named({ a: pair(a), b: pair(b) }), named({ a: pair(a) }));
  expect(removed.join("\n")).toContain('"b"');
  expect(removed.join("\n")).toContain("removed");
  expect(compare(named({ a: pair(a) }), named({ a: pair(a), b: pair(b) }))).toEqual([]);
});

test("CT11 CONTRACT_V bumped with no snapshot fails, naming contracts:snapshot", () => {
  const dir = mkdtempSync(join(tmpdir(), "dc-compat-"));
  const out = checkCompat({ dir, contractV: 2, generate: () => one(obj({ v: int() })) });
  expect(out.ok).toBe(false);
  expect(out.violations.join("\n")).toContain("v2.json");
  expect(out.violations.join("\n")).toContain("contracts:snapshot");
});

test("CT12 a snapshot above CONTRACT_V fails (a rollback needs its own bump)", () => {
  const future = { contractV: 2, zod: ZOD, callables: {} };
  const { dir } = baseline(future);
  const out = checkCompat({ dir, contractV: 1, generate: () => ({ contractV: 1, zod: ZOD, callables: {} }) });
  expect(out.ok).toBe(false);
  expect(out.violations.join("\n")).toContain("v2.json");
  expect(out.violations.join("\n")).toContain("CONTRACT_V");
});

test("CT13 anyOf and oneOf arms are a set, side-aware: a request may gain an arm, a response may not", () => {
  const a = obj({ kind: { const: "a" }, v: int() });
  const b = obj({ kind: { const: "b" }, v: int() });
  const union = (keyword: "anyOf" | "oneOf", ...arms: JsonSchema[]): JsonSchema => ({ $schema: DRAFT, [keyword]: arms });

  for (const keyword of ["anyOf", "oneOf"] as const) {
    // Reordering is not a change.
    expect(compare(one(union(keyword, a, b)), one(union(keyword, b, a)))).toEqual([]);
    // Request: a new arm passes (an old client only sends shapes it already knows) ...
    expect(compare(one(union(keyword, a)), one(union(keyword, a, b)))).toEqual([]);
    // ... and a removed arm fails, naming the keyword.
    const removed = compare(one(union(keyword, a, b)), one(union(keyword, a)));
    expect(removed.join("\n")).toContain(keyword);
    expect(removed.join("\n")).toContain("arm");
    // A widened new arm still fits the old one (an added optional property).
    const wider = obj({ kind: { const: "a" }, v: int(), note: str() }, ["kind", "v"]);
    expect(compare(one(union(keyword, a)), one(union(keyword, wider)))).toEqual([]);
    expect(messages(one(union(keyword, a)), one(union(keyword, obj({ kind: { const: "a" }, v: str() }))))).not.toBe("");

    // Response: old clients are the ones parsing, so the rule runs the other way. An added arm can emit a shape no
    // old client can parse; a removed arm only narrows what the server emits, and an arm may gain a response field.
    const before = obj({ v: int() });
    expect(compare(one(before, union(keyword, a, b)), one(before, union(keyword, b, a)))).toEqual([]);
    const added = compare(one(before, union(keyword, a)), one(before, union(keyword, a, b)));
    expect(added.join("\n")).toContain("arm");
    expect(added.join("\n")).toContain("response");
    expect(compare(one(before, union(keyword, a, b)), one(before, union(keyword, a)))).toEqual([]);
    expect(compare(one(before, union(keyword, a)), one(before, union(keyword, wider)))).toEqual([]);
  }

  // A request union that becomes oneOf narrows: a value matching two arms is refused by oneOf and accepted by anyOf.
  expect(messages(one(union("anyOf", a, b)), one(union("oneOf", a, b)))).toContain("oneOf");

  // zod emits `oneOf` for a discriminated union; the generator's own output proves the keyword is the real one.
  const generated = generateJsonSchema(DiscriminatedUnionSchema, "input");
  expect(Array.isArray(generated["oneOf"])).toBe(true);
  const arms = generated["oneOf"] as JsonSchema[];
  expect(arms).toHaveLength(2);
  expect(compare(one(generated), one(generated))).toEqual([]);
  expect(messages(one(generated), one({ ...generated, oneOf: arms.slice(0, 1) }))).toContain("oneOf");
});

test("CT14 the generator is pinned: draft 2020-12, no $ref/$defs, throw on unrepresentable, io per side", () => {
  // The option object itself, not only its current effects: `reused:"inline"` and `unrepresentable:"throw"` already
  // happen to be zod's defaults, so a weakened or dropped option would pass the assertions below.
  expect(SCHEMA_OPTIONS).toEqual({ target: "draft-2020-12", unrepresentable: "throw", reused: "inline" });

  const generated = generateJsonSchema(DefaultedObjectSchema, "input");
  expect(generated["$schema"]).toBe(DRAFT);
  const text = JSON.stringify(generated);
  expect(text).not.toContain("$ref");
  expect(text).not.toContain("$defs");

  const reused = JSON.stringify(generateJsonSchema(ReusedObjectSchema, "input"));
  expect(reused).not.toContain("$ref");
  expect(reused).not.toContain("$defs");

  expect(() => generateJsonSchema(BigIntSchema, "input")).toThrow("BigInt");

  const input = generateJsonSchema(DefaultedObjectSchema, "input") as { required?: string[] };
  const output = generateJsonSchema(DefaultedObjectSchema, "output") as { required?: string[] };
  expect(input.required ?? []).toEqual([]);
  expect(output.required).toEqual(["a"]);

  const all = generateSnapshot();
  for (const name of Object.keys(all.callables)) {
    for (const side of ["req", "res"] as const) expect(JSON.stringify(all.callables[name]?.[side])).not.toMatch(/\$ref|\$defs/);
  }
});

test("CT15 the gate is read-only: a check leaves the baseline byte-identical", () => {
  const { dir, path, text } = baseline(one(obj({ v: int() })));
  const out = checkCompat({ dir, contractV: 1, generate: () => one(obj({ v: int() })) });
  expect(out).toEqual({ ok: true, violations: [] });
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("CT16 contracts:snapshot is idempotent: a second write changes no byte and reports changed:false", () => {
  const dir = mkdtempSync(join(tmpdir(), "dc-compat-"));
  const first = writeSnapshot({ dir });
  expect(first.changed).toBe(true);
  const bytes = readFileSync(first.path, "utf8");

  const second = writeSnapshot({ dir });
  expect(second.changed).toBe(false);
  expect(second.path).toBe(first.path);
  expect(readFileSync(second.path, "utf8")).toBe(bytes);
  expect(bytes).toBe(serializeSnapshot(generateSnapshot()));
});

test("CT18 a schema keyword the comparator does not implement fails closed on either side", () => {
  const cases: [string, unknown][] = [
    ["allOf", [int()]],
    ["not", int()],
    ["prefixItems", [int()]],
    ["if", int()],
    ["patternProperties", { "^x_": int() }],
    ["$ref", "#/$defs/thing"],
    ["$defs", { thing: int() }],
  ];
  for (const [keyword, value] of cases) {
    const request = messages(one(obj({ v: int() })), one({ ...obj({ v: int() }), [keyword]: value }));
    expect([keyword, request.includes(keyword)]).toEqual([keyword, true]);
    expect([keyword, request.includes("not implemented")]).toEqual([keyword, true]);

    const response = messages(one(obj({ v: int() })), one(obj({ v: int() }), { ...obj({ ok: { type: "boolean", const: true } }), [keyword]: value }));
    expect([keyword, response.includes(keyword)]).toEqual([keyword, true]);
  }

  // A tuple-form `items` (draft-07) is not compared either.
  const tuple = messages(one(obj({ v: int() })), one(obj({ v: { type: "array", items: [int()] } })));
  expect(tuple).toContain("items");
  expect(tuple).toContain("not implemented");

  // A pattern-keyed record is a value schema per pattern: a change under it must not pass silently.
  const patterned = (value: JsonSchema): JsonSchema => ({ type: "object", patternProperties: { "^x_": value }, additionalProperties: false });
  const changedPattern = messages(one(obj({ v: patterned(str()) })), one(obj({ v: patterned(int()) })));
  expect(changedPattern).toContain("patternProperties");
  expect(changedPattern).toContain("not implemented");

  // The guard is fail-closed, not fail-loud-on-known-good: supported nodes pass.
  expect(compare(one(obj({ v: int() })), one(obj({ v: int() })))).toEqual([]);

  // `propertyNames` is implemented (zod emits it for a record's key), so it is compared rather than refused.
  const record = (names: JsonSchema): JsonSchema => ({ type: "object", propertyNames: names, additionalProperties: { type: "string" } });
  expect(compare(one(obj({ v: record({ type: "string" }) })), one(obj({ v: record({ type: "string" }) })))).toEqual([]);
  expect(messages(one(obj({ v: record({ type: "string", pattern: "^[1-9][0-9]*$" }) })), one(obj({ v: record({ type: "string", pattern: "^[0-9]+$" }) })))).toContain("propertyNames");
});

test("CT19 a response array that loses its items schema is a violation", () => {
  const array = (items?: JsonSchema): JsonSchema => (items === undefined ? { type: "array" } : { type: "array", items });
  const response = (list: JsonSchema) => one(obj({ v: int() }), obj({ ok: { type: "boolean", const: true }, list }));

  const dropped = messages(response(array(str())), response(array()));
  expect(dropped).toContain("items");
  expect(dropped).toContain("response");
  expect(compare(response(array(str())), response(array(int())))).not.toEqual([]);

  // A request gaining an items schema narrows the accepted values (the pre-existing rule, still true).
  expect(messages(one(obj({ v: array() })), one(obj({ v: array(str()) })))).toContain("items");
});
