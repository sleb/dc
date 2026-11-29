import { PingRequestSchema, PingResponseSchema } from "@dc/contracts";
import type { PingResponse } from "@dc/contracts";
import { defineCallable, RT } from "./callable";
import { pingLimits } from "./limits";

/**
 * `ping` (LLD 5 section 3.1): proves the Node bundle, the runtime options and the wrapper's pipeline on the deployed
 * runtime. It is the reference spec on the full `CallableSpec` shape (issue #38).
 */
export const ping = defineCallable<{ v: number }, PingResponse>({
  name: "ping",
  input: PingRequestSchema,
  output: PingResponseSchema,
  allow: ["guest"],
  limits: pingLimits,
  runtime: RT.command,
  handler: async () => ({ ok: true as const, node: process.version }),
});
