import { PingRequestSchema as PingRequest, PingResponseSchema as PingResponse } from "@dc/contracts";
import { defineCallable, RT } from "./api/callable";
import { pingLimits } from "./api/limits";

// Every name exported here is also in exports.json (check-bundle), except the emulator-only names of
// exports.emulator.json, which are `undefined` outside the Functions emulator and so never deploy (#33).

// `ping` (LLD 5 section 3.1): proves the Node bundle, the runtime options and the wrapper's pipeline on the deployed runtime.
export const ping = defineCallable({
  name: "ping",
  input: PingRequest,
  output: PingResponse,
  allow: ["guest"],
  limits: pingLimits,
  runtime: RT.command,
  handler: () => Promise.resolve({ ok: true as const, node: process.version }),
});

export { gate } from "./gate";
export { storeHarness } from "./harness/store";
