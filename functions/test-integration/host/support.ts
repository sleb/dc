// The host suites' sessions (LLD 4 sections 3 and 12.2, LLD 5 section 10.2; #41): a thin wrapper over the shared emulator
// wiring, giving each session the `call(name, data)` shape the identity suites use. The host is a verified-email password
// user; a seat is a `seat:` custom-token user.
import { beforeAll } from "bun:test";
import type { Auth } from "firebase/auth";
import type { getFunctions } from "firebase/functions";
import { callHttp as rawCallHttp, errorOf, oobCodes, PROJECT, signInHost, signInSeat, signInSpectator } from "../support/emulator";
import { authAdmin, callOn, db, freshClient } from "../support/emulator";

export { APP_ORIGIN, authAdmin, db, errorOf, freshClient, oobCodes } from "../support/emulator";

// The Auth emulator invokes `beforeEmailSent` for its own sign-in emails from one shared address, so the guard's
// `email_ip` (20/h) cap is global to a run. Each host suite starts with that bucket clean; the cap itself is H6's unit
// table, not a suite-order accident.
beforeAll(async () => {
  const snap = await db.collection("rateLimits").where("kind", "==", "email_ip").get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
});

export interface Session {
  uid: string;
  auth: Auth;
  /** One callable call: the SDK throws a FunctionsError for an HttpsError, and returns the body for a rejection. */
  call(name: string, data: unknown): Promise<unknown>;
}

export function sessionOf(uid: string, auth: Auth, fns: ReturnType<typeof getFunctions>): Session {
  return { uid, auth, call: (name, data) => callOn(fns, name, data) };
}

/** A host: a verified-email Auth user signed in with a password (the host principal of LLD 4 section 2.2). */
export async function hostSession(): Promise<Session> {
  const { uid, auth, fns } = await signInHost();
  return sessionOf(uid, auth, fns);
}

/** A seat: the game-scoped `seat:` uid signed in with a custom token carrying only `ep` (LLD 4 section 2.2). */
export async function seatSession(gameId = "g".repeat(20), playerId = "p_abcdef27", ep = 0): Promise<Session> {
  const { uid, auth, fns } = await signInSeat(gameId, playerId, ep);
  return sessionOf(uid, auth, fns);
}

/** A spectator: an anonymous Auth user (LLD 4 section 7). */
export async function spectatorSession(): Promise<Session> {
  const { uid, auth, fns } = await signInSpectator();
  return sessionOf(uid, auth, fns);
}

/** No Auth at all, but App Check present: the guest row. */
export function guestClient(): { call(name: string, data: unknown): Promise<unknown> } {
  const { fns } = freshClient("guest-session");
  return { call: (name, data) => callOn(fns, name, data) };
}

/** A raw callable POST, so a test can set `X-Forwarded-For`. */
export async function callHttp(session: Session, name: string, data: unknown, forwardedFor: string): Promise<unknown> {
  return rawCallHttp(session.auth, name, data, forwardedFor);
}

export { PROJECT };
