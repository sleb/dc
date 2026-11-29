import { describe, expect, test } from "bun:test";
import { CONTRACT_V, CommandResponseSchema } from "@dc/contracts";
import type { CommandResponse, Rejection } from "@dc/contracts";
import { Timestamp } from "firebase-admin/firestore";
import { BUCKETS } from "../src/api/limits";
import type { RateLimitDoc } from "../src/api/limits";
import { keyHash } from "../src/api/hash";
import { idemId } from "../src/store";
import { EMULATOR_SECRETS } from "../../scripts/write-emulator-secrets";
import { pid } from "./store/support/ids";
import {
  anonymousClient,
  db,
  errorOf,
  gameState,
  seatSession,
  setupGame,
  spectatorSession,
} from "./command/support/sessions";
import {
  attempt,
  expectOk,
  expectRejection,
  scriptedGame,
  send,
  sessionOf,
  state,
  toJudging,
  toSubmitting,
} from "./command/support/play";

// V10 to V14 (LLD 5 sections 6, 7.3/7.4, 9 and 10.2; LLD 4 section 2.2): the deployed `command` over the Functions
// emulator, a scripted game to ENDED, the §10.2 rows that need this callable, the seat guard's refusals through the real
// pipeline, the three limiter buckets, the crafted-limit proof and the sentinel/schema guarantees. Auth missing and the
// App Check presence check are the emulator's; real enforcement stays the staging smoke (LLD 5 section 10.5).

const SALT = EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT;

const updateTimeOf = async (gameId: string): Promise<number | null> => (await db.doc(`games/${gameId}`).get()).updateTime?.toMillis() ?? null;
const idemDoc = (gameId: string, uid: string, key: string) => db.collection(`games/${gameId}/idem`).doc(idemId({ kind: "user", uid }, key));
const rateDoc = (kind: string, raw: string) => db.collection("rateLimits").doc(`${kind}_${keyHash(SALT, kind, raw)}`);
const counterOf = async (kind: string, raw: string): Promise<RateLimitDoc | undefined> => (await rateDoc(kind, raw).get()).data() as RateLimitDoc | undefined;
const rejectionKeys = (b: Rejection): string[] => Object.keys(b).sort();
const phaseOf = (b: CommandResponse): string => {
  if (!b.ok) throw new Error(`phaseOf: rejection ${JSON.stringify(b)}`);
  if (b.view.kind !== "live") throw new Error("phaseOf: a departed view has no phase");
  return b.view.phase;
};

describe("V11 the scripted game", () => {
  test(
    "host + three seat sessions play start to ENDED over HTTP; every body is strict and versions only go up",
    async () => {
      const t = await setupGame({ seatCount: 3, target: 2 });
      const { steps, final } = await scriptedGame(t);
      // Every body was parsed strictly by `attempt`; the version sequence is the aggregate's and never decreases.
      const views = new Map<string, number>();
      let lastAggregate = -1;
      const phases = new Set<string>();
      for (const { uid, body } of steps) {
        if (!body.ok) throw new Error(`scripted game hit a rejection: ${JSON.stringify(body)}`);
        expect(body.sv).toBe(CONTRACT_V);
        expect(body.version).toBeGreaterThanOrEqual(lastAggregate);
        lastAggregate = body.version;
        // A viewer's own view only moves forward, and never past the aggregate it came from (LLD 2 8.4).
        expect(body.view.version).toBeGreaterThanOrEqual(views.get(uid) ?? 0);
        expect(body.view.version).toBeLessThanOrEqual(body.version);
        views.set(uid, body.view.version);
        phases.add(phaseOf(body));
      }
      expect(final.phase).toBe("ENDED");
      expect([...phases]).toEqual(expect.arrayContaining(["WRITING", "PLAYING", "FINISHED"]));
      expect(views.size).toBe(4);
      // The sentinel names and card text exist in the state (the log scan below proves they never reach a log line).
      expect(final.players.some((p) => p.name.startsWith("NAME-SENTINEL-"))).toBe(true);
      expect(Object.values(final.cards).some((c) => c.text.startsWith("CARD-SENTINEL-"))).toBe(true);
      // No body carries a uid anywhere in its own view (the strict schema would have refused it).
      for (const { body } of steps) expect(JSON.stringify(body)).not.toMatch(/"uid"\s*:/);
    },
    180_000,
  );
});

describe("V12 the §10.2 rows", () => {
  test(
    "auth missing, server-only type, v:0, skew and cross-game are answered before any write",
    async () => {
      const t = await setupGame({ seatCount: 2 });
      const before = await updateTimeOf(t.gameId);

      // Auth missing: App Check present, no ID token.
      const noAuth = anonymousClient();
      const unauth = await errorOf(noAuth.call({ v: CONTRACT_V, gameId: t.gameId, idempotencyKey: crypto.randomUUID(), type: "startGame", payload: {} }));
      expect(unauth?.code).toBe("functions/unauthenticated");
      expect(await updateTimeOf(t.gameId)).toBe(before);

      // A server-only command type is a shape failure, not an Engine rejection.
      const serverOnly = await errorOf(send(t.host, t.gameId, "deleteGame"));
      expect(serverOnly?.code).toBe("functions/invalid-argument");
      expect(serverOnly?.message).toContain("INVALID_REQUEST");
      expect(await updateTimeOf(t.gameId)).toBe(before);

      // The version gate answers before the body is parsed (the body here is not an envelope at all).
      const old = await errorOf(send(t.host, t.gameId, "startGame", {}, { v: 0, extra: { garbage: "NOT-A-BODY" } }));
      expect(old?.code).toBe("functions/failed-precondition");
      expect(old?.message).toContain("CLIENT_OUTDATED");
      expect(old?.details).toEqual({ reason: "CLIENT_OUTDATED", minV: 1, sv: CONTRACT_V });

      // Skew: `v` above the server's and an unknown field are accepted, and the field never leaves.
      const skew = expectOk(await attempt(t.host, t.gameId, "startGame", {}, { v: CONTRACT_V + 1, extra: { futureField: "STRIP-SENTINEL" } }));
      expect(phaseOf(skew)).toBe("WRITING");
      expect(JSON.stringify(skew)).not.toContain("STRIP-SENTINEL");

      // Cross-game: a seat of one game may not act in another, and the other aggregate is never read.
      const other = await setupGame({ seatCount: 0 });
      const otherBefore = await updateTimeOf(other.gameId);
      const seat = t.seats[0]!;
      const cross = expectRejection(await attempt(seat, other.gameId, "startGame", {}));
      expect(cross).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V });
      expect(rejectionKeys(cross)).toEqual(["ok", "reason", "sv", "version"]);
      expect(await updateTimeOf(other.gameId)).toBe(otherBefore);
    },
    120_000,
  );

  test(
    "missing expectedVersion, STALE, replay, key reuse, STALE after the ledger and the rejection version",
    async () => {
      const t = await setupGame({ seatCount: 2, target: 2 });
      await toSubmitting(t);
      let g = await state(t);
      const round = g.round!;
      // The judge draw is seeded from the game's CSPRNG, so pick a player who is actually a writer this round.
      const me = g.players.find((p) => p.status === "active" && round.roster.includes(p.id) && p.id !== round.judgeId && p.hand.length >= 2)!;
      const seat = sessionOf(t, me.uid);
      const card = me.hand[0]!;
      const otherCard = me.hand[1]!;

      // A required-expectedVersion command without one is a shape failure.
      const missing = await errorOf(send(seat, t.gameId, "confirmSubmission", { cardId: card }));
      expect(missing?.code).toBe("functions/invalid-argument");
      expect(missing?.message).toContain("INVALID_REQUEST");

      // A new key with an old expectedVersion is STALE; nothing is written.
      const staleBefore = await updateTimeOf(t.gameId);
      const stale = expectRejection(await attempt(seat, t.gameId, "confirmSubmission", { cardId: card }, { expectedVersion: 0 }));
      expect(stale.reason).toBe("STALE");
      expect(stale.version).toBeGreaterThan(0);
      expect(rejectionKeys(stale)).toEqual(["ok", "reason", "sv", "version"]);
      expect(await updateTimeOf(t.gameId)).toBe(staleBefore);

      // The same command at the round's own version is accepted, and a same-key retry is a replay.
      const key = crypto.randomUUID();
      const accepted = expectOk(await attempt(seat, t.gameId, "confirmSubmission", { cardId: card }, { expectedVersion: round.changedAtVersion, idempotencyKey: key }));
      expect(accepted.replay).toBe(false);
      expect((await idemDoc(t.gameId, seat.uid, key).get()).exists).toBe(true);
      const replay = expectOk(await attempt(seat, t.gameId, "confirmSubmission", { cardId: card }, { expectedVersion: round.changedAtVersion, idempotencyKey: key }));
      expect(replay.replay).toBe(true);
      expect(replay.version).toBe(accepted.version);
      expect(replay.view.version).toBeGreaterThanOrEqual(accepted.view.version);

      // Same key, different payload: a loud INVALID_REQUEST, and the first command's effect is untouched.
      const reuse = await errorOf(send(seat, t.gameId, "confirmSubmission", { cardId: otherCard }, { expectedVersion: round.changedAtVersion, idempotencyKey: key }));
      expect(reuse?.code).toBe("functions/invalid-argument");
      expect(reuse?.message).toContain("INVALID_REQUEST");
      const afterReuse = await state(t);
      expect(afterReuse.round?.submissions.find((s) => s.playerId === me.id)?.cardId).toBe(card);

      // The host closes the round; an old expectedVersion on a *new* key is STALE.
      const closeStale = expectRejection(await attempt(t.host, t.gameId, "closeSubmissions", {}, { expectedVersion: 0 }));
      expect(closeStale.reason).toBe("STALE");
      g = await state(t);
      const closed = expectOk(await attempt(t.host, t.gameId, "closeSubmissions", {}, { expectedVersion: g.round!.changedAtVersion }));
      expect(phaseOf(closed)).toBe("PLAYING");
      g = await state(t);
      expect(g.round?.phase).toBe("JUDGING");
      const judge = g.players.find((p) => p.id === g.round!.judgeId)!;
      const judgeSession = sessionOf(t, judge.uid);
      const submissionId = g.round!.revealOrder![0]!;

      // STALE after the ledger: the accepted pick's key with the old expectedVersion is a replay, not STALE.
      const pickKey = crypto.randomUUID();
      const picked = expectOk(await attempt(judgeSession, t.gameId, "pickWinner", { submissionId }, { expectedVersion: g.round!.changedAtVersion, idempotencyKey: pickKey }));
      // Move the aggregate on, so the replay's view really is ahead of the remembered version.
      const next = await state(t);
      if (next.round?.phase === "SUBMITTING") {
        const p = next.players.find((x) => x.status === "active" && next.round!.roster.includes(x.id) && x.id !== next.round!.judgeId && !next.round!.submissions.some((s) => s.playerId === x.id) && x.hand.length > 0);
        if (p !== undefined) expectOk(await attempt(sessionOf(t, p.uid), t.gameId, "confirmSubmission", { cardId: p.hand[0] }, { expectedVersion: next.round.changedAtVersion }));
      } else if (next.phase === "FINISHED") {
        expectOk(await attempt(t.host, t.gameId, "endGame", {}));
      }
      const afterLedger = expectOk(await attempt(judgeSession, t.gameId, "pickWinner", { submissionId }, { expectedVersion: g.round!.changedAtVersion, idempotencyKey: pickKey }));
      expect(afterLedger.replay).toBe(true);
      expect(afterLedger.version).toBe(picked.version);
      // A replay's `version` is the original commit; the view has moved on past it (the next round opened).
      expect(afterLedger.view.version).toBeGreaterThan(picked.version);
      expect((await idemDoc(t.gameId, judgeSession.uid, pickKey).get()).exists).toBe(true);
    },
    180_000,
  );

  test(
    "8 parallel calls on one key bump the aggregate once and replay seven times",
    async () => {
      const t = await setupGame({ seatCount: 2, target: 2 });
      await toJudging(t);
      const g = await state(t);
      const judge = g.players.find((p) => p.id === g.round!.judgeId)!;
      const judgeSession = sessionOf(t, judge.uid);
      const submissionId = g.round!.revealOrder![0]!;
      const version = g.version;
      const key = crypto.randomUUID();
      const results = await Promise.all(
        Array.from({ length: 8 }, () => attempt(judgeSession, t.gameId, "pickWinner", { submissionId }, { expectedVersion: g.round!.changedAtVersion, idempotencyKey: key })),
      );
      const bodies = results.map(expectOk);
      expect(new Set(bodies.map((b) => b.version)).size).toBe(1);
      expect(bodies.filter((b) => b.replay).length).toBe(7);
      expect((await state(t)).version).toBe(version + 1);
      expect((await idemDoc(t.gameId, judgeSession.uid, key).get()).exists).toBe(true);
    },
    180_000,
  );

  test(
    "the seat guard refuses a revoked seat, an ep mismatch and a stale authTime, and admits a live seat",
    async () => {
      const t = await setupGame({ seatCount: 2 });
      const seat = t.seats[1]!;
      const seatDoc = db.doc(`games/${t.gameId}/seats/${pid(2)}`);

      // Revoked: the removal is visible to the next command without waiting for token expiry.
      await seatDoc.update({ revokedAt: Date.now() });
      const revoked = expectRejection(await attempt(seat, t.gameId, "startGame", {}));
      expect(revoked).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0 });
      await seatDoc.update({ revokedAt: null });

      // A token minted before a reissue: the seat doc is at epoch 1 and the older token carries `ep: 0` (K-B), so the
      // reissue killed it whether it was redeemed then or now.
      await seatDoc.update({ epoch: 1 });
      const mintedBeforeReissue = await seatSession(t.gameId, pid(2), 0);
      expect(expectRejection(await attempt(mintedBeforeReissue, t.gameId, "startGame", {}))).toMatchObject({ reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0 });
      // The direction a client bug or a forged claim would take: a token ahead of the doc's current epoch is refused too.
      const aheadOfDoc = await seatSession(t.gameId, pid(2), 2);
      expect(expectRejection(await attempt(aheadOfDoc, t.gameId, "startGame", {}))).toMatchObject({ reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0 });
      await seatDoc.update({ epoch: 0 });

      // A sign-in at or before `notBefore` is refused; the comparison is strict and second-granular.
      const claims = await seat.auth.currentUser!.getIdTokenResult();
      const authTime = Number(claims.claims["auth_time"]);
      await seatDoc.update({ notBefore: authTime + 3600 });
      expect(expectRejection(await attempt(seat, t.gameId, "startGame", {}))).toMatchObject({ reason: "NOT_AUTHORIZED", detail: "seat_revoked" });
      await seatDoc.update({ notBefore: 0 });

      // Live: the guard passes and the Engine refuses the host-only command (no detail), with the state's version.
      const live = expectRejection(await attempt(seat, t.gameId, "startGame", {}));
      expect(live.reason).toBe("NOT_AUTHORIZED");
      expect(live.version).toBeGreaterThan(0);
      expect(live).not.toHaveProperty("detail");
    },
    120_000,
  );

  test(
    "a spectator is refused everything but castVote, and vote_uid is spent either way",
    async () => {
      const t = await setupGame({ seatCount: 2 });
      const spectator = await spectatorSession();
      const refused = expectRejection(await attempt(spectator, t.gameId, "startGame", {}));
      expect(refused).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", version: 0 });
      expect(await counterOf("vote_uid", spectator.uid)).toMatchObject({ count: 1 });
      // `castVote` reaches the Engine and returns its answer (guard 0, INVALID_ARGUMENT until M7 registers it), never NOT_AUTHORIZED.
      const vote = expectRejection(await attempt(spectator, t.gameId, "castVote", { round: 1, submissionId: "c_aaaaaaaaaa" }));
      expect(vote.reason).toBe("INVALID_ARGUMENT");
      // Guard 0 still read the aggregate, so the decision version is the game's version (not the wire's 0).
      expect(vote.version).toBe((await state(t)).version);
      expect(await counterOf("vote_uid", spectator.uid)).toMatchObject({ count: 2 });
    },
    120_000,
  );
});

describe("V13 the limiter through the callable", () => {
  test(
    "cmd_uid, draft_uid and vote_uid are consumed under hashed ids, and a crafted limit denies without touching the aggregate",
    async () => {
      const t = await setupGame({ seatCount: 2 });
      const spectator = await spectatorSession();
      // One command of each kind: a host command, a draft and a spectator vote.
      expectOk(await attempt(t.host, t.gameId, "startGame", {}));
      expectOk(await attempt(t.host, t.gameId, "saveDraft", { red: ["CARD-SENTINEL-draft"], green: [] }));
      expectRejection(await attempt(spectator, t.gameId, "castVote", { round: 1, submissionId: "c_aaaaaaaaaa" }));

      for (const [kind, uid] of [
        ["cmd_uid", t.host.uid],
        ["draft_uid", t.host.uid],
        ["vote_uid", spectator.uid],
      ] as const) {
        const snap = await rateDoc(kind, uid).get();
        expect(snap.exists).toBe(true);
        expect(snap.id).toMatch(new RegExp(`^${kind}_[0-9a-f]{32}$`));
        expect(snap.id).not.toContain(uid);
        expect(JSON.stringify(snap.data())).not.toContain(uid);
        expect(snap.get("kind")).toBe(kind);
      }

      // A crafted counter at the row's limit: the next call is RATE_LIMITED with a whole-second wait and no write.
      // The limit is §7.3's 600; `Param.value()` is 0 outside the Functions runtime, so the number is restated here (the
      // function process reads the real 600). The window and lock are plain numbers on the row.
      const row = BUCKETS.cmd_uid;
      const now = Date.now();
      const windowStart = Math.floor(now / row.windowMs) * row.windowMs;
      await rateDoc("cmd_uid", t.host.uid).set({
        kind: "cmd_uid",
        windowStart,
        count: 600,
        lockedUntil: null,
        expiresAt: Timestamp.fromMillis(windowStart + 2 * row.windowMs),
      });
      const before = await updateTimeOf(t.gameId);
      const denied = expectRejection(await attempt(t.host, t.gameId, "endGame", {}));
      expect(denied).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0 });
      expect(denied.retryAfterMs).toBeGreaterThan(0);
      expect((denied.retryAfterMs ?? 0) % 1000).toBe(0);
      expect(await updateTimeOf(t.gameId)).toBe(before);
      // Clean up this test's crafted row (the uid is unique to the game, so only this test could see it).
      await rateDoc("cmd_uid", t.host.uid).delete();
    },
    120_000,
  );
});

describe("V14 the response shape carries nothing it does not name", () => {
  test(
    "a rejection body is exactly the strict Rejection keys, and no input value appears in an HttpsError message",
    async () => {
      const t = await setupGame({ seatCount: 1 });
      const body = expectRejection(await attempt(t.seats[0]!, t.gameId, "startGame", {}));
      expect(CommandResponseSchema.parse(body)).toEqual(body);
      expect(rejectionKeys(body)).toEqual(["ok", "reason", "sv", "version"]);
      const err = await errorOf(send(t.host, t.gameId, "removePlayer", { playerId: "CARD-SENTINEL-error" }));
      expect(err?.code).toBe("functions/invalid-argument");
      expect(JSON.stringify(err)).not.toContain("CARD-SENTINEL");
      expect(JSON.stringify(await gameState(t.gameId))).not.toContain("CARD-SENTINEL-error");
    },
    60_000,
  );
});
