import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { BigIntSchema, DefaultedObjectSchema, ReusedObjectSchema } from "../packages/contracts/test/fixtures/json-schema";
import {
  COMPAT_DIR,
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

test("CT2 the committed v1 baseline names CONTRACT_V and zod 4.6.7 and equals a fresh generation", () => {
  const path = snapshotPath(COMPAT_DIR, CONTRACT_V);
  const base = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
  expect(base.contractV).toBe(CONTRACT_V);
  expect(base.zod).toBe(ZOD);
  expect(compare(base, generateSnapshot())).toEqual([]);
  expect(Object.keys(base.callables).sort()).toEqual(Object.keys(generateSnapshot().callables).sort());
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

test("CT13 anyOf arms are a set: reordering passes, every old arm must fit some new arm, a new arm passes", () => {
  const a = obj({ kind: { const: "a" }, v: int() });
  const b = obj({ kind: { const: "b" }, v: int() });
  const union = (...arms: JsonSchema[]): JsonSchema => ({ $schema: DRAFT, anyOf: arms });

  expect(compare(one(union(a, b)), one(union(b, a)))).toEqual([]);
  expect(compare(one(union(a)), one(union(a, b)))).toEqual([]);
  expect(messages(one(union(a, b)), one(union(a)))).toContain("arm");
  // A widened new arm still fits the old one (an added optional property).
  const wider = obj({ kind: { const: "a" }, v: int(), note: str() }, ["kind", "v"]);
  expect(compare(one(union(a)), one(union(wider)))).toEqual([]);
  expect(messages(one(union(a)), one(union(obj({ kind: { const: "a" }, v: str() }))))).not.toBe("");
});

test("CT14 the generator is pinned: draft 2020-12, no $ref/$defs, throw on unrepresentable, io per side", () => {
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
