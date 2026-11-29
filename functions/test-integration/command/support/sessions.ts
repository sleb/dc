// The sessions of the scripted `command` game (LLD 5 sections 3.1, 3.3, 10.2; #40): a verified-email host and one
// `seat:` custom-token session per seat, signed in against the Auth emulator and calling `command` over the Functions
// emulator. The game and its seats are created through the emulator-only `storeHarness` (the real createGame/join are
// #41/#42), so the suite is about the callable, not the join flow.
import { initializeApp as clientInit } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { connectAuthEmulator, getAuth, signInAnonymously, signInWithCustomToken, signInWithEmailAndPassword } from "firebase/auth";
import type { Auth, User } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApps, initializeApp as adminInit } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { CONTRACT_V } from "@dc/contracts";
import type { Command } from "@dc/contracts";
import { create, db as harnessDb, run } from "../../store/support/harness";
import { HOST_NAME, pid, seatUid } from "../../store/support/ids";

// The Auth and Functions emulator ports from firebase.json.
const PROJECT = "demo-deepcuts";
const AUTH_EMULATOR = "http://127.0.0.1:9099";
const FUNCTIONS_EMULATOR = "127.0.0.1";
const FUNCTIONS_PORT = 5001;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeAppCheck = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;
const appCheck = { provider: new CustomProvider({ getToken: async () => ({ token: fakeAppCheck, expireTimeMillis: 4_102_444_800_000 }) }) };

const adminApp = getApps().find((a) => a.name === "command-tests") ?? adminInit({ projectId: PROJECT }, "command-tests");
export const db = getFirestore(adminApp);
export const authAdmin = getAdminAuth(adminApp);
export const gameHarness = { create, db: harnessDb, run };

let seq = 0;
/** A fresh client app (Auth is per app, and a seat and a host must not share one). */
function client(): { auth: Auth; fns: ReturnType<typeof getFunctions> } {
  seq += 1;
  const app = clientInit({ projectId: PROJECT, apiKey: "demo", appId: "demo-app" }, `command-session-${seq}`);
  initializeAppCheck(app, appCheck);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_EMULATOR, { disableWarnings: true });
  const fns = getFunctions(app, "us-central1");
  connectFunctionsEmulator(fns, FUNCTIONS_EMULATOR, FUNCTIONS_PORT);
  return { auth, fns };
}

export interface Session {
  uid: string;
  auth: Auth;
  user: User | null;
  /** One `command` call; the SDK throws a `FunctionsError` for an HttpsError, and returns the body for a rejection. */
  call(data: unknown): Promise<unknown>;
}

function sessionOf(uid: string, auth: Auth, user: User | null, fns: ReturnType<typeof getFunctions>): Session {
  const callable = httpsCallable<unknown, unknown>(fns, "command");
  return { uid, auth, user, call: async (data) => (await callable(data)).data };
}

/** A host: an Auth user with a verified email, signed in with a password. */
export async function hostSession(): Promise<Session> {
  const uid = `host-${crypto.randomUUID()}`;
  const email = `${uid}@example.test`;
  const password = `pw-${crypto.randomUUID()}`;
  await authAdmin.createUser({ uid, email, password, emailVerified: true });
  const { auth, fns } = client();
  const cred = await signInWithEmailAndPassword(auth, email, password);
  // `principalOf` calls a verified email a host; if the emulator dropped the claim the whole game would be a seat-ish
  // custom user and could not start (the plan's risk note). Fail here, loudly, rather than later.
  const token = await cred.user.getIdTokenResult();
  if (token.claims["email_verified"] !== true) throw new Error("the Auth emulator did not put email_verified in the host token");
  return sessionOf(uid, auth, cred.user, fns);
}

/** A seat: the game-scoped `seat:` uid signed in with a custom token carrying only `ep`. */
export async function seatSession(gameId: string, playerId: string, ep = 0): Promise<Session> {
  const uid = seatUid(gameId, playerId);
  const token = await authAdmin.createCustomToken(uid, { ep });
  const { auth, fns } = client();
  const cred = await signInWithCustomToken(auth, token);
  return sessionOf(uid, auth, cred.user, fns);
}

/** A spectator: an anonymous Auth user (LLD 4 section 7). */
export async function spectatorSession(): Promise<Session> {
  const { auth, fns } = client();
  const cred = await signInAnonymously(auth);
  return sessionOf(cred.user.uid, auth, cred.user, fns);
}

/** No Auth at all, but App Check present: the auth-missing row. */
export function anonymousClient(): { call(data: unknown): Promise<unknown> } {
  const { fns } = client();
  const callable = httpsCallable<unknown, unknown>(fns, "command");
  return { call: async (data) => (await callable(data)).data };
}

export interface Game {
  gameId: string;
  host: Session;
  /** Seat k is `pid(k)`; the host's own player has a createGame-derived id. */
  seats: Session[];
  sessions: Map<string, Session>;
}

/** A created game with `seatCount` joined seats and one signed-in session per player (host included). */
export async function setupGame(o: { seatCount: number; target?: number; settings?: Record<string, unknown> }): Promise<Game> {
  const host = await hostSession();
  const created = await gameHarness.create({
    hostId: host.uid,
    hostName: HOST_NAME,
    idemKey: crypto.randomUUID(),
    settings: { targetOverride: o.target ?? 2, ...(o.settings ?? {}) },
  });
  if (created.outcome.kind !== "accepted") throw new Error(`createGame: ${JSON.stringify(created.outcome)}`);
  const gameId = created.outcome.gameId;
  const seats: Session[] = [];
  for (let k = 1; k <= o.seatCount; k += 1) {
    const playerId = pid(k);
    const joined = await gameHarness.run({
      gameId,
      cmd: { type: "join", playerId, name: `NAME-SENTINEL-${k}` } as Command,
      actor: { kind: "user", uid: seatUid(gameId, playerId) },
      idemKey: crypto.randomUUID(),
      extraWrites: { recipe: "testSeat", keyHash: crypto.randomUUID() },
    });
    if (joined.outcome.kind !== "accepted") throw new Error(`join ${k}: ${JSON.stringify(joined.outcome)}`);
    seats.push(await seatSession(gameId, playerId));
  }
  const sessions = new Map<string, Session>([[host.uid, host], ...seats.map((s) => [s.uid, s] as [string, Session])]);
  return { gameId, host, seats, sessions };
}

/** The envelope every call carries; `expectedVersion` is only included when the caller supplies it. */
export function envelope(gameId: string, type: string, payload: Record<string, unknown> = {}, expectedVersion?: number): Record<string, unknown> {
  return {
    v: CONTRACT_V,
    gameId,
    idempotencyKey: crypto.randomUUID(),
    type,
    payload,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  };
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

/** The aggregate with the Store's own map dropped (the Engine's `Game`). */
export async function gameState(gameId: string): Promise<Record<string, unknown>> {
  const snap = await db.doc(`games/${gameId}`).get();
  const data = snap.data() as Record<string, unknown> | undefined;
  if (data === undefined) throw new Error(`game ${gameId} is missing`);
  const { store: _store, ...game } = data;
  return game;
}
