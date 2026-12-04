// The one place `packages/contracts` exposes zod's JSON Schema generator (LLD 5 sections 2.1, 2.6 and 10.4). The
// compatibility gate compares frozen snapshots with a fresh generation, so the generator's options are pinned here and
// nowhere else. It is a build-time helper, not a wire type: `index.ts` re-exports it only because the isolation test
// requires every `src` module to be reachable from the index.

import { z } from "zod";

export type ZodType = z.ZodType;

/** The pinned generator options, without the side: the compatibility gate imports this rather than restating it. */
export const SCHEMA_OPTIONS = { target: "draft-2020-12", unrepresentable: "throw", reused: "inline" } as const;

export type ToJsonSchemaOptions = typeof SCHEMA_OPTIONS & { io: "input" | "output" };

/** JSON Schema for one schema side. Unrepresentable types throw instead of being silently dropped. */
export function toJsonSchema(schema: ZodType, options: ToJsonSchemaOptions): Record<string, unknown> {
  return z.toJSONSchema(schema, options) as Record<string, unknown>;
}
