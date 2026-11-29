import { z } from "zod";
import { defineCallable, RT } from "./api/callable";
import type { CallableSpec } from "./api/callable";
import { noLimits } from "./api/limits";

// The emulator-only `gate` probe (#38): registered through `defineCallable` like a deployed callable, so the pipeline in
// front of it is the one a real callable gets. It exists because no deployed *game-scoped* callable carried a version-gated
// request when it landed (`ping` does, but exercises nothing else; #40 adds `command`, #42 the identity callables). Its
// request schema closes the set of handler inputs (`v` plus optional `nested`): a plain `z.object` strips every other key
// before the handler runs (API9), and the handler reads only the parsed input, never `req.data`. The point is that the gate
// answers before this schema sees the body. Listed in exports.emulator.json, never deployed: `undefined` outside the
// Functions emulator, as `storeHarness` is (#33). Since #40 it carries the small probe shape (`RT.probe`), the same one
// `ping` uses; its spec object is exported so the registry test can assert that without the emulator gate being open.
const GATE_REQ = z.object({ v: z.number().int().min(1), nested: z.number().int().optional() });
const GATE_RES = z.strictObject({ ok: z.literal(true), echo: z.literal("probe"), received: z.number().int(), sv: z.number().int() });

export const gateSpec: CallableSpec<z.infer<typeof GATE_REQ>, z.infer<typeof GATE_RES>> = {
  name: "gate",
  input: GATE_REQ,
  output: GATE_RES,
  allow: ["guest"],
  limits: noLimits,
  runtime: RT.probe,
  // Echoes how many keys the parsed input kept (`v`, and `nested` when a test sends it): a field the schema does not
  // name never reaches the handler, and the strict output still names only these four keys (API8, API9).
  handler: ({ input }) => Promise.resolve({ ok: true as const, echo: "probe" as const, received: Object.keys(input).length }),
};

export const gate = process.env["FUNCTIONS_EMULATOR"] === "true" ? defineCallable(gateSpec) : undefined;
