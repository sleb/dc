// The sessions of the scripted `command` game (LLD 5 sections 3.1, 3.3, 10.2; #40): a verified-email host and one
// `seat:` custom-token session per seat, signed in against the Auth emulator and calling `command` over the Functions
// emulator. The game and its seats are created through the emulator-only `storeHarness` (the real createGame/join are
// #41/#42), so the suite is about the callable, not the join flow.
import type { Auth, User } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import type { getFunctions } from "firebase/functions";
import { CONTRACT_V } from "@dc/contracts";
import type { Command } from "@dc/contracts";
import { authAdmin, db, errorOf, freshClient, signInHost, signInSeat, signInSpectator } from "../../support/emulator";
import { create, db as harnessDb, run } from "../../store/support/harness";
import { HOST_NAME, pid, seatUid } from "../../store/support/ids";

export { authAdmin, db, errorOf };
export const gameHarness = { create, db: harnessDb, run };

export interface Session {
  uid: string;
  auth: Auth;
  user: User | null;
  /** One `command` call; the SDK throws a `FunctionsError` for an HttpsError, and returns the body for a rejection. */
  call(data: unknown): Promise<unknown>;
}

function sessionOf(uid: string, auth: Auth, user: User, fns: ReturnType<typeof getFunctions>): Session {
  const callable = httpsCallable<unknown, unknown>(fns, "command");
  return { uid, auth, user, call: async (data) => (await callable(data)).data };
}

/** A host: an Auth user with a verified email, signed in with a password. */
export async function hostSession(): Promise<Session> {
  const { uid, auth, fns, user } = await signInHost();
  return sessionOf(uid, auth, user, fns);
}

/** A seat: the game-scoped `seat:` uid signed in with a custom token carrying only `ep`. */
export async function seatSession(gameId: string, playerId: string, ep = 0): Promise<Session> {
  const { uid, auth, fns, user } = await signInSeat(gameId, playerId, ep);
  return sessionOf(uid, auth, user, fns);
}

/** A spectator: an anonymous Auth user (LLD 4 section 7). */
export async function spectatorSession(): Promise<Session> {
  const { uid, auth, fns, user } = await signInSpectator();
  return sessionOf(uid, auth, user, fns);
}

/** No Auth at all, but App Check present: the auth-missing row. */
export function anonymousClient(): { call(data: unknown): Promise<unknown> } {
  const { fns } = freshClient("command-session");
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

/** The aggregate with the Store's own map dropped (the Engine's `Game`). */
export async function gameState(gameId: string): Promise<Record<string, unknown>> {
  const snap = await db.doc(`games/${gameId}`).get();
  const data = snap.data() as Record<string, unknown> | undefined;
  if (data === undefined) throw new Error(`game ${gameId} is missing`);
  const { store: _store, ...game } = data;
  return game;
}
