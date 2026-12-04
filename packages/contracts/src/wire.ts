// The wire scalars every callable pair repeats (LLD 5 sections 3.1 and 3.3): the non-negative integer used for versions,
// counts and `sv`, and the request's wire version `v` (an integer at or above one).
import { z } from "zod";

export const NonNegInt = z.number().int().min(0);

/** Spread into a request object: `z.object({ ...V, ... })`. */
export const V = { v: z.number().int().min(1) } as const;
