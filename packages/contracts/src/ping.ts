import { z } from "zod";

// The `ping` probe pair (LLD 5 section 3.1, issue #38): the only request/response schemas this step adds. The rest of
// `CALLABLES` is #42. Both arms are strict on the way out: an extra field never leaves the server (API8).

const V = z.object({ v: z.number().int().min(1) });

/** `ping` takes nothing but the wire version; any other field is stripped by the parse (API9). */
export const PingRequestSchema = V;
export type PingRequest = z.infer<typeof PingRequestSchema>;

export const PingResponseSchema = z.strictObject({
  ok: z.literal(true),
  /** The Node runtime the bundle runs on, e.g. `v22.23.5`: the probe's whole purpose (LLD 0 section 11). */
  node: z.string().max(32),
  sv: z.number().int(),
});
export type PingResponse = z.infer<typeof PingResponseSchema>;
