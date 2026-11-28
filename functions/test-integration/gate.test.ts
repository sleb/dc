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

test("G1 v below MIN_V is failed-precondition CLIENT_OUTDATED with {reason, minV, sv}, and the body is never parsed (garbage passes the gate and fails the parse)", async () => {
  const err = await errorOf(gate({ v: 0, garbage: "NOT-A-BODY" }));
  expect(err.code).toBe("failed-precondition");
  expect(err.message).toBe("CLIENT_OUTDATED");
  expect(err.details).toEqual({ reason: "CLIENT_OUTDATED", minV: 1, sv: CONTRACT_V });
  // The same body with a current v reaches the parse: proof the gate, not the schema, refused the first one.
  const parsed = await errorOf(gate({ v: CONTRACT_V, garbage: "NOT-A-BODY" }));
  expect(parsed.code).toBe("invalid-argument");
  expect(parsed.message).toBe("INVALID_REQUEST");
});

test("G2 v above CONTRACT_V with an unknown field is accepted and the field is stripped", async () => {
  const res = await gate({ v: CONTRACT_V + 1, extra: "STRIP-SENTINEL" });
  expect(res.data).toEqual({ ok: true, echo: "probe", sv: CONTRACT_V });
  expect(JSON.stringify(res.data)).not.toContain("STRIP-SENTINEL");
});

test("G3 the gate answers without a Firestore read (API2)", async () => {
  // The probe's whole handler is constant, so the witness is declarative: its spec declares no seat guard and its
  // `limits` builder is the allow-all stub, and the Admin SDK proves no document under `probes/` appears (#39 reads rates).
  expect((await adminDb.collection("probes").limit(1).get()).size).toBe(0);
  await errorOf(gate({ v: 0 }));
  await gate({ v: CONTRACT_V });
  expect((await adminDb.collection("probes").limit(1).get()).size).toBe(0);
});
