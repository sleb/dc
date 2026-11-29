import { z } from "zod";
import { defineCallable, RT } from "./api/callable";
import { noLimits } from "./api/limits";

// The emulator-only `gate` probe (#38): registered through `defineCallable` like a deployed callable, so the pipeline in
// front of it is the one a real callable gets. It exists because no deployed callable carries a version-gated request yet
// (#40 adds `command`, #42 the identity callables), and the HTTP half of the gate proof needs one. Its request schema is
// deliberately open (`v` plus optional `nested`, everything else stripped by the parse, never a handler input); the point is
// that the gate answers before this schema sees the body. Listed in exports.emulator.json, never deployed: `undefined`
// outside the Functions emulator, as `storeHarness` is (#33).
const GATE_REQ = z.looseObject({ v: z.number().int().min(1), nested: z.number().int().optional() });
const GATE_RES = z.strictObject({ ok: z.literal(true), echo: z.literal("probe"), received: z.number().int(), sv: z.number().int() });

export const gate =
  process.env["FUNCTIONS_EMULATOR"] === "true"
    ? defineCallable({
        name: "gate",
        input: GATE_REQ,
        output: GATE_RES,
        allow: ["guest"],
        limits: noLimits,
        runtime: RT.command,
        // Echoes how many keys the parsed input kept (`v`, and `nested` when a test sends it): a field the schema does not
        // name never reaches the handler, and the strict output still names only these four keys (API8, API9).
        handler: ({ req }) => Promise.resolve({ ok: true as const, echo: "probe" as const, received: Object.keys(req.data as object).length }),
      })
    : undefined;
