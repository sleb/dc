// Fixture schemas for the compatibility gate's generator assertions (CT14, issue #44). They live in the contracts
// package because zod is its dependency (LLD 5 section 2.1); no other package imports zod directly.

import { z } from "zod";

/** An unrepresentable type: `unrepresentable: "throw"` must reject it. */
export const BigIntSchema = z.bigint();

/** `.default()` differs between the input side (optional) and the output side (required). */
export const DefaultedObjectSchema = z.object({ a: z.string().default("x") });

/** One object used twice: `reused: "inline"` must inline both uses, never emit `$ref`/`$defs`. */
const shared = z.object({ a: z.string() });
export const ReusedObjectSchema = z.object({ x: shared, y: shared });
