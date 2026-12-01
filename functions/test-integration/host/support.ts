// The host suites' sessions (LLD 4 sections 3 and 12.2, LLD 5 section 10.2; #41): real Auth users and seat/anonymous
// sessions against the Auth emulator, calling the deployed bundle over the Functions emulator. The host is a
// verified-email password user (the emulator's email-link flow is H8's own test); a seat is a `seat:` custom-token user.
import { beforeAll } from "bun:test";
import { initializeApp as clientInit } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { connectAuthEmulator, getAuth, signInAnonymously, signInWithCustomToken, signInWithEmailAndPassword } from "firebase/auth";
import type { Auth } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApps, initializeApp as adminInit } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export const PROJECT = "demo-deepcuts";
/** The emulator origin: keep in step with `APP_ORIGIN` in `functions/.env.demo-deepcuts` (hosting port 5002). */
export const APP_ORIGIN = "http://127.0.0.1:5002";
export const AUTH_EMULATOR = "http://127.0.0.1:9099";
export const FUNCTIONS_PORT = 5001;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeAppCheck = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;
const appCheck = { provider: new CustomProvider({ getToken: async () => ({ token: fakeAppCheck, expireTimeMillis: 4_102_444_800_000 }) }) };

const adminApp = getApps().find((a) => a.name === "host-tests") ?? adminInit({ projectId: PROJECT }, "host-tests");
export const db = getFirestore(adminApp);
export const authAdmin = getAdminAuth(adminApp);

// The Auth emulator invokes `beforeEmailSent` for its own sign-in emails from one shared address, so the guard's
// `email_ip` (20/h) cap is global to a run. Each host suite starts with that bucket clean; the cap itself is H6's unit
// table, not a suite-order accident.
beforeAll(async () => {
  const snap = await db.collection("rateLimits").where("kind", "==", "email_ip").get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
});

let seq = 0;
export function freshClient(): { auth: Auth; fns: ReturnType<typeof getFunctions> } {
  seq += 1;
  const app = clientInit({ projectId: PROJECT, apiKey: "demo", appId: "demo-app" }, `host-session-${seq}`);
  initializeAppCheck(app, appCheck);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_EMULATOR, { disableWarnings: true });
  const fns = getFunctions(app, "us-central1");
  connectFunctionsEmulator(fns, "127.0.0.1", FUNCTIONS_PORT);
  return { auth, fns };
}

export interface Session {
  uid: string;
  auth: Auth;
  /** One callable call: the SDK throws a FunctionsError for an HttpsError, and returns the body for a rejection. */
  call(name: string, data: unknown): Promise<unknown>;
}

export function sessionOf(uid: string, auth: Auth, fns: ReturnType<typeof getFunctions>): Session {
  return { uid, auth, call: async (name, data) => (await httpsCallable<unknown, unknown>(fns, name)(data)).data };
}

/** A host: a verified-email Auth user signed in with a password (the host principal of LLD 4 section 2.2). */
export async function hostSession(): Promise<Session> {
  const uid = `host-${crypto.randomUUID()}`;
  const email = `${uid}@example.test`;
  const password = `pw-${crypto.randomUUID()}`;
  await authAdmin.createUser({ uid, email, password, emailVerified: true });
  const { auth, fns } = freshClient();
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const token = await cred.user.getIdTokenResult();
  if (token.claims["email_verified"] !== true) throw new Error("the Auth emulator did not put email_verified in the host token");
  return sessionOf(uid, auth, fns);
}

/** A seat: the game-scoped `seat:` uid signed in with a custom token carrying only `ep` (LLD 4 section 2.2). */
export async function seatSession(gameId = "g".repeat(20), playerId = "p_abcdef27", ep = 0): Promise<Session> {
  const uid = `seat:${gameId}:${playerId}`;
  const token = await authAdmin.createCustomToken(uid, { ep });
  const { auth, fns } = freshClient();
  const cred = await signInWithCustomToken(auth, token);
  return sessionOf(uid, auth, fns);
}

/** A spectator: an anonymous Auth user (LLD 4 section 7). */
export async function spectatorSession(): Promise<Session> {
  const { auth, fns } = freshClient();
  const cred = await signInAnonymously(auth);
  return sessionOf(cred.user.uid, auth, fns);
}

/** No Auth at all, but App Check present: the guest row. */
export function guestClient(): { call(name: string, data: unknown): Promise<unknown> } {
  const { fns } = freshClient();
  return { call: async (name, data) => (await httpsCallable<unknown, unknown>(fns, name)(data)).data };
}

/** An HttpsError from the SDK, or null. */
export async function errorOf(p: Promise<unknown>): Promise<{ code: string; message: string; details?: unknown } | null> {
  return p.then(
    () => null,
    (e: unknown) => {
      const err = e as { code?: string; message?: string; details?: unknown };
      return { code: err.code ?? "unknown", message: err.message ?? "", ...(err.details === undefined ? {} : { details: err.details }) };
    },
  );
}

/** The Auth emulator's pending one-time codes (send/redeem flow, LLD 4 section 12.2). */
export async function oobCodes(): Promise<{ email: string; oobCode: string; oobLink: string; requestType: string }[]> {
  const res = await fetch(`${AUTH_EMULATOR}/emulator/v1/projects/${PROJECT}/oobCodes`);
  const body = (await res.json()) as { oobCodes?: { email: string; oobCode: string; oobLink: string; requestType: string }[] };
  return body.oobCodes ?? [];
}

/** A raw callable POST, so a test can set `X-Forwarded-For` (the Functions emulator sets none, so an IP-keyed bucket is
 * otherwise skipped as `ip.unresolved`). The callable protocol answers `{result}` or `{error}`. */
export async function callHttp(session: Session, name: string, data: unknown, forwardedFor: string): Promise<unknown> {
  const token = await session.auth.currentUser?.getIdToken();
  if (token === undefined) throw new Error("callHttp needs a signed-in session");
  const res = await fetch(`http://127.0.0.1:${FUNCTIONS_PORT}/${PROJECT}/us-central1/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Firebase-AppCheck": fakeAppCheck, "X-Forwarded-For": forwardedFor },
    body: JSON.stringify({ data }),
  });
  const body = (await res.json()) as { result?: unknown; error?: { status?: string; message?: string } };
  if (body.error !== undefined) throw Object.assign(new Error(body.error.message ?? "callable error"), { code: `functions/${body.error.status ?? "unknown"}` });
  return body.result;
}
