import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { HttpsError } from "firebase-functions/v2/https";
import type { CallableRequest } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { z } from "zod";
import { StoreError, mapStoreError } from "../store";
import { REGISTRY, RT, defineCallable } from "./callable";
import type { CallableSpec } from "./callable";
import { NO_LIMITS } from "./limits";

// W5 forced-abort row (LLD 5 sections 5.1 and 10.2, API11): a CONTENTION raised by the Store's own error mapping (the
// forced ABORTED of the store harness) reaches the client as `aborted`, logged as `error` with reason CONTENTION,
// carrying no body and no StoreError message. A resource-exhausted StoreError keeps its own HttpsError message.

const input = z.object({ v: z.number().int().min(1) });
const output = z.strictObject({ ok: z.literal(true), sv: z.number().int() });
const req = (data: unknown): CallableRequest => ({ data, auth: undefined, rawRequest: { headers: {} } }) as unknown as CallableRequest;

const lines: Record<string, unknown>[] = [];
let writeSpy: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  lines.length = 0;
  writeSpy = spyOn(logger, "write").mockImplementation((e: unknown) => void lines.push({ ...(e as Record<string, unknown>) }));
});
afterEach(() => {
  writeSpy?.mockRestore();
  writeSpy = null;
  for (const k of [...REGISTRY.keys()]) if (k.startsWith("test-")) REGISTRY.delete(k);
});
const done = () => lines.filter((l) => l.event === "api.done");
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

type In = { v: number };
type Out = z.infer<typeof output>;
function throwing(e: unknown): CallableSpec<In, Out> {
  return {
    name: "test-w5",
    input,
    output,
    allow: ["guest"],
    limits: () => NO_LIMITS,
    runtime: RT.command,
    handler: async () => {
      throw e;
    },
  };
}

test("W5 a CONTENTION from the real mapping (ABORTED after the retries) is aborted, no body, no message", async () => {
  const e = mapStoreError(Object.assign(new Error("transaction aborted SENTINEL"), { code: 10 }), 8);
  expect(e.kind).toBe("CONTENTION");
  const err = (await errorOf(defineCallable(throwing(e)).run(req({ v: CONTRACT_V })))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(err.code).toBe("aborted");
  expect(String(err.message)).not.toContain("SENTINEL");
  expect(err.details).toBeUndefined();
  expect(done()[0]).toMatchObject({ event: "api.done", callable: "test-w5", outcome: "error", reason: "CONTENTION", principalKind: "guest", clientV: CONTRACT_V });
});

test("W5 resource-exhausted keeps its own HttpsError message", async () => {
  const err = (await errorOf(defineCallable(throwing(new StoreError("ROOM_CODES_EXHAUSTED", "x"))).run(req({ v: CONTRACT_V })))) as HttpsError;
  expect(err.code).toBe("resource-exhausted");
  expect(err.message).toBe("LIMIT_REACHED");
  expect(done()[0]).toMatchObject({ outcome: "error", reason: "ROOM_CODES_EXHAUSTED" });
});
