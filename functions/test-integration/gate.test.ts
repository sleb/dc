import { expect, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { initializeApp } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApp, getApps, initializeApp as adminInit } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// V3 over HTTP against the Node bundle (LLD 5 section 10.2, API9, #38). The `gate` probe is exported only under the
// Functions emulator (exports.emulator.json). It registers through `defineCallable` like a deployed callable, so the
// version gate in front of it is the one a real callable gets; a real callable does not exist until #40 and #42.
// App Check is the emulator's presence check, as in ping.test.ts; real enforcement is the staging smoke.
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeToken = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;
const project = "demo-deepcuts";
const client = initializeApp({ projectId: project, apiKey: "demo", appId: "demo-app" }, "gate-probe");
initializeAppCheck(client, { provider: new CustomProvider({ getToken: async () => ({ token: fakeToken, expireTimeMillis: 4_102_444_800_000 }) }) });
const fns = getFunctions(client, "us-central1");
connectFunctionsEmulator(fns, "127.0.0.1", 5001);
const gate = httpsCallable<unknown, unknown>(fns, "gate");

const adminDb = getFirestore(getApps().some((a) => a.name === "gate-tests") ? getApp("gate-tests") : adminInit({ projectId: project }, "gate-tests"));

const errorOf = async (p: Promise<unknown>): Promise<Record<string, unknown>> => p.then(() => ({}), (e: unknown) => e as Record<string, unknown>);
// The SDK appends the HTTP status to a callable error's message; the reason itself is the fixed one.
const startsWith = (v: unknown, s: string) => String(v).startsWith(s);

test("G1 v below MIN_V is failed-precondition CLIENT_OUTDATED with {reason, minV, sv}, answered before the body is parsed", async () => {
  const err = await errorOf(gate({ v: 0, garbage: "NOT-A-BODY" }));
  expect(err.code).toBe("functions/failed-precondition");
  expect(startsWith(err.message, "CLIENT_OUTDATED")).toBe(true);
  expect(err.details).toEqual({ reason: "CLIENT_OUTDATED", minV: 1, sv: CONTRACT_V });
  // A current `v` with a body the schema cannot parse fails at the parse instead: the gate answered the first call
  // before that schema ever saw its body.
  const parsed = await errorOf(gate({ v: CONTRACT_V, nested: { bad: true } } as unknown));
  expect(parsed.code).toBe("functions/invalid-argument");
  expect(startsWith(parsed.message, "INVALID_REQUEST")).toBe(true);
});

test("G2 v above CONTRACT_V with an unknown field is accepted and the field is stripped", async () => {
  // The handler counts the keys of the *parsed* input (never `req.data`): only `v` reaches it, so the parse stripped
  // `extra` before the handler ran, and the success body (strict on the way out) names only `ok`, `echo`, `received`
  // and `sv` (API9).
  const res = await gate({ v: CONTRACT_V + 1, extra: "STRIP-SENTINEL" });
  expect(res.data).toEqual({ ok: true, echo: "probe", received: 1, sv: CONTRACT_V });
  expect(JSON.stringify(res.data)).not.toContain("STRIP-SENTINEL");
});

test("G3 the gate probe declares no buckets, so step 4 writes no counter for it (API2, #39)", async () => {
  // Since #39 the limiter is real and writes counters, and since #40 `command` fills `rateLimits` with its own. The gate
  // uses `noLimits`, so the collection must be byte-identical before and after two gate calls: any new or changed doc
  // would mean step 4 wrote for a callable that declared no bucket.
  const snapshot = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries((await adminDb.collection("rateLimits").get()).docs.map((d) => [d.id, d.get("count") ?? null]));
  const before = await snapshot();
  await errorOf(gate({ v: 0 }));
  await gate({ v: CONTRACT_V });
  expect(await snapshot()).toEqual(before);
});
