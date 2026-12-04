import { expect, test } from "bun:test";
import { httpsCallable } from "firebase/functions";
import { callableClient } from "./support/emulator";

// Runs against functions/dist through the Auth and Functions emulators (P9).
// The emulator (skipTokenVerification) does not verify an App Check token, but with `enforceAppCheck: true` it still
// rejects a request that carries none, so the client sends a well-formed, unsigned one. Real enforcement, and real
// custom-token signing (the `diag` probe until #15), are proven by the staging smoke test (`scripts/smoke.ts`).
const fns = callableClient("ping");

test("I1 ping returns ok and a Node 22 version (P9)", async () => {
  // `ping` runs through the wrapper since #38: it carries the wire version it gates on.
  const res = await httpsCallable<unknown, { ok: boolean; node: string }>(fns, "ping")({ v: 1 });
  expect(res.data.ok).toBe(true);
  expect(res.data.node.startsWith("v22")).toBe(true);
});
