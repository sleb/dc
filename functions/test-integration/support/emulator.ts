// The emulator wiring every integration suite repeats (LLD 0 P9, LLD 5 section 10.2): the Auth/Functions ports, the
// well-formed unsigned App Check token the emulators accept, a fresh client app per session, the Admin handle, and the
// three sign-in shapes (verified-email host, `seat:` custom token, anonymous spectator). Test-only; never shipped.
import { initializeApp as clientInit } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { connectAuthEmulator, getAuth, signInAnonymously, signInWithCustomToken, signInWithEmailAndPassword } from "firebase/auth";
import type { Auth, User } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApps, initializeApp as adminInit } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { HOST, PORT, emulatorHost, emulatorOrigin } from "../../../scripts/emulator-ports";

export const PROJECT = "demo-deepcuts";
/** The emulator origin: keep in step with `APP_ORIGIN` in `functions/.env.demo-deepcuts`. */
export const APP_ORIGIN = emulatorOrigin("hosting");
export const AUTH_EMULATOR = emulatorOrigin("auth");
export const FUNCTIONS_HOST = HOST;
export const FUNCTIONS_PORT = PORT.functions;
export const FIRESTORE_HOST = emulatorHost("firestore");

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** `exp` is 2100-01-01; the emulator checks presence, not the signature. */
export const fakeAppCheck = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;
const appCheck = { provider: new CustomProvider({ getToken: async () => ({ token: fakeAppCheck, expireTimeMillis: 4_102_444_800_000 }) }) };

export type Client = { auth: Auth; fns: ReturnType<typeof getFunctions> };

let seq = 0;
/** A fresh client app with App Check and the Auth/Functions emulators attached. Auth is per app, so sessions never share one. */
export function freshClient(prefix = "session"): Client {
  seq += 1;
  const app = clientInit({ projectId: PROJECT, apiKey: "demo", appId: "demo-app" }, `${prefix}-${seq}`);
  initializeAppCheck(app, appCheck);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_EMULATOR, { disableWarnings: true });
  const fns = getFunctions(app, "us-central1");
  connectFunctionsEmulator(fns, FUNCTIONS_HOST, FUNCTIONS_PORT);
  return { auth, fns };
}

/** A callable-only client (Auth is not signed in). `withAppCheck: false` is the guest/rejection row. */
export function callableClient(name: string, o: { project?: string; withAppCheck?: boolean } = {}): ReturnType<typeof getFunctions> {
  const app = clientInit({ projectId: o.project ?? PROJECT, apiKey: "demo", appId: "demo-app" }, name);
  if (o.withAppCheck !== false) initializeAppCheck(app, appCheck);
  const fns = getFunctions(app, "us-central1");
  connectFunctionsEmulator(fns, FUNCTIONS_HOST, FUNCTIONS_PORT);
  return fns;
}

const adminApp = getApps().find((a) => a.name === "integration-tests") ?? adminInit({ projectId: PROJECT }, "integration-tests");
export const db = getFirestore(adminApp);
export const authAdmin = getAdminAuth(adminApp);

/** The verified-email host, signed in with a password (the host principal of LLD 4 section 2.2). */
export async function signInHost(): Promise<{ uid: string; auth: Auth; fns: Client["fns"]; user: User }> {
  const uid = `host-${crypto.randomUUID()}`;
  const email = `${uid}@example.test`;
  const password = `pw-${crypto.randomUUID()}`;
  await authAdmin.createUser({ uid, email, password, emailVerified: true });
  const { auth, fns } = freshClient("host-session");
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const token = await cred.user.getIdTokenResult();
  if (token.claims["email_verified"] !== true) throw new Error("the Auth emulator did not put email_verified in the host token");
  return { uid, auth, fns, user: cred.user };
}

/** The game-scoped `seat:` uid signed in with a custom token carrying only `ep` (LLD 4 section 2.2). */
export async function signInSeat(gameId: string, playerId: string, ep = 0): Promise<{ uid: string; auth: Auth; fns: Client["fns"]; user: User }> {
  const uid = `seat:${gameId}:${playerId}`;
  const token = await authAdmin.createCustomToken(uid, { ep });
  const { auth, fns } = freshClient("seat-session");
  const cred = await signInWithCustomToken(auth, token);
  return { uid, auth, fns, user: cred.user };
}

/** The anonymous spectator (LLD 4 section 7). */
export async function signInSpectator(): Promise<{ uid: string; auth: Auth; fns: Client["fns"]; user: User }> {
  const { auth, fns } = freshClient("spectator-session");
  const cred = await signInAnonymously(auth);
  return { uid: cred.user.uid, auth, fns, user: cred.user };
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

/** A raw callable POST, so a test can set `X-Forwarded-For` (the Functions emulator sets none, so an IP bucket is skipped).
 * The callable protocol answers `{result}` or `{error}`. */
export async function callHttp(auth: Auth, name: string, data: unknown, forwardedFor: string): Promise<unknown> {
  const token = await auth.currentUser?.getIdToken();
  if (token === undefined) throw new Error("callHttp needs a signed-in session");
  const res = await fetch(`http://${FUNCTIONS_HOST}:${FUNCTIONS_PORT}/${PROJECT}/us-central1/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Firebase-AppCheck": fakeAppCheck, "X-Forwarded-For": forwardedFor },
    body: JSON.stringify({ data }),
  });
  const body = (await res.json()) as { result?: unknown; error?: { status?: string; message?: string } };
  if (body.error !== undefined) throw Object.assign(new Error(body.error.message ?? "callable error"), { code: `functions/${body.error.status ?? "unknown"}` });
  return body.result;
}

/** One callable call on a session's Functions client. */
export async function callOn(fns: ReturnType<typeof getFunctions>, name: string, data: unknown): Promise<unknown> {
  return (await httpsCallable<unknown, unknown>(fns, name)(data)).data;
}
