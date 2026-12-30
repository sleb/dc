// Shared setup for the deck and claim callable suites (LLD 8 sections 3.1, 3.2, 4 and 8; #265, #266): a seeded game
// through the emulator-only store harness (host seated, seats joined with the `testSeat` recipe), seat sessions, and the
// rate counter helpers. Nothing here logs card text, deck names, deck ids or tickets.
import { beforeAll } from "bun:test";
import { appendFile } from "node:fs/promises";
import { Timestamp } from "firebase-admin/firestore";
import { keyHash } from "../../src/api/hash";
import { EMULATOR_SECRETS } from "../../../scripts/write-emulator-secrets";
import { db, hostSession, seatSession } from "../host/support";
import type { Session } from "../host/support";
import { create as harnessCreate, run as harnessRun } from "../store/support/harness";
import { pid, seatUid } from "../store/support/ids";

export { db, hostSession, seatSession };
export type { Session };

export interface SeededSeat { playerId: string; uid: string; session: Session }
export interface SeededGame { gameId: string; seats: SeededSeat[] }

/** A game created by the real Store path with the host seated, plus `seatCount` joined seats with live seat docs and sessions. */
export async function seedGame(hostUid: string, seatCount = 0): Promise<SeededGame> {
  const created = await harnessCreate({ hostId: hostUid, hostName: "NAME-SENTINEL-host", idemKey: crypto.randomUUID() });
  if (created.outcome.kind !== "accepted") throw new Error(`createGame failed: ${created.outcome.kind}`);
  const gameId = created.outcome.gameId;
  const seats: SeededSeat[] = [];
  for (let k = 1; k <= seatCount; k += 1) {
    const playerId = pid(k);
    const uid = seatUid(gameId, playerId);
    const joined = await harnessRun({
      gameId,
      cmd: { type: "join", playerId, name: `NAME-SENTINEL-seat-${k}` },
      actor: { kind: "user", uid },
      idemKey: crypto.randomUUID(),
      extraWrites: { recipe: "testSeat", keyHash: crypto.randomUUID() },
    });
    if (joined.outcome.kind !== "accepted") throw new Error(`join failed: ${joined.outcome.kind}`);
    seats.push({ playerId, uid, session: await seatSession(gameId, playerId) });
  }
  return { gameId, seats };
}

export const gameDoc = (gameId: string) => db.doc(`games/${gameId}`);
export const savesDoc = (gameId: string, uid: string) => db.doc(`games/${gameId}/saves/${uid}`);
export const deckDoc = (uid: string, deckId: string) => db.doc(`hosts/${uid}/decks/${deckId}`);
export const decksCollection = (uid: string) => db.collection(`hosts/${uid}/decks`);
export const deckCountDoc = (uid: string) => db.doc(`hosts/${uid}/deckMeta/count`);

const RATE_SALT = EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT;
export const counter = (kind: string, raw: string) => db.doc(`rateLimits/${kind}_${keyHash(RATE_SALT, kind, raw)}`);

/** Seed an attempt counter in the current aligned window of `windowMs` (the deck buckets are one-minute windows). */
export async function seedCounter(kind: string, raw: string, count: number, windowMs = 60_000): Promise<void> {
  const ws = Math.floor(Date.now() / windowMs) * windowMs;
  await counter(kind, raw).set({ kind, windowStart: ws, count, lockedUntil: null, expiresAt: Timestamp.fromMillis(ws + 2 * windowMs) });
}

/** P19 dynamic sentinel hand-off: values the log harness must not find in any emulator output line. */
export async function recordSentinels(values: string[]): Promise<void> {
  const path = process.env["DC_SENTINEL_VALUES"];
  if (path === undefined || path === "") return;
  await appendFile(path, `${values.join("\n")}\n`, "utf8");
}

// Persistent-harness reruns share the rate counters: clear the deck and claim buckets once per suite file.
beforeAll(async () => {
  const snap = await db.collection("rateLimits").where("kind", "in", ["save_uid", "deck_uid", "claim_uid"]).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
});
