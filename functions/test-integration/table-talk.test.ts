// #167 S1: table talk through the real `command` callable, the Store and the Functions emulator (LLD 1 7.1/7.2,
// LLD 5 2.4/6.1, LLD 3): strict payload parsing, every catalog id accepted, ALREADY_TALKED, views carrying talk,
// talk cleared at the next round, no talk in a RoundDoc or history, and no new collection.
import { describe, expect, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import type { CommandResponse } from "@dc/contracts";
import { attempt, expectOk, expectRejection, pick, send, sessionOf, state, submitAll, toSubmitting } from "./command/support/play";
import type { Step } from "./command/support/play";
import { db, errorOf, setupGame } from "./command/support/sessions";
import type { Game as Table, Session } from "./command/support/sessions";

const TALK_EMOTES = ["Ha!", "Nice", "Ouch", "Hmm…", "Hurry up", "Good luck", "Wow", "GG"] as const; // pinned to the contracts const by packages/contracts/test/talk.test.ts
const livePlayers = (body: CommandResponse): { id: string; talk: string | null }[] => {
  const ok = expectOk(body);
  if (ok.view.kind !== "live") throw new Error("expected a live view");
  return ok.view.players.map((p) => ({ id: p.id, talk: p.talk }));
};
const rejectionKeys = (b: { ok: false }): string[] => Object.keys(b).sort();

/** The session for a player id: seats 1..3 are their own sessions; the host's own seat is the host session. */
const sessionFor = (t: Table, g: Awaited<ReturnType<typeof state>>, playerId: string): Session => {
  const p = g.players.find((x) => x.id === playerId);
  if (p === undefined) throw new Error(`no player ${playerId}`);
  if (p.uid === t.host.uid) return t.host;
  return sessionOf(t, p.uid);
};

describe("#167 setTableTalk through command", () => {
  test(
    "strict payload rejects unknown id, wrong type and extra payload field before any write",
    async () => {
      const t = await setupGame({ seatCount: 3 });
      await toSubmitting(t);
      const before = await state(t);
      const hostPlayer = before.players.find((p) => p.uid === t.host.uid)!;
      for (const payload of [{ emote: "Dance" }, { emote: 5 }, { emote: "Nice", extra: "x" }, {}]) {
        const e = await errorOf(send(t.host, t.gameId, "setTableTalk", payload));
        expect([JSON.stringify(payload), e?.code]).toEqual([JSON.stringify(payload), "functions/invalid-argument"]);
        expect(e?.message).toContain("INVALID_REQUEST");
      }
      const after = await state(t);
      expect(after.version).toBe(before.version);
      expect(after.players.find((p) => p.id === hostPlayer.id)?.talk).toBeUndefined();
    },
    120_000,
  );

  test(
    "accepts every catalog id, writes views carrying talk, rejects a second emote ALREADY_TALKED, clears talk at the next round and writes no talk into a RoundDoc",
    async () => {
      const t = await setupGame({ seatCount: 3, target: 2 });
      await toSubmitting(t);
      let g = await state(t);
      expect(g.players).toHaveLength(4);
      const seatIds = g.players.map((p) => p.id);

      // Round 1: the four seats talk the first four catalog ids, each accepted and visible in the caller's view.
      for (let i = 0; i < 4; i++) {
        const playerId = seatIds[i]!;
        const body = expectOk(await attempt(sessionFor(t, g, playerId), t.gameId, "setTableTalk", { emote: TALK_EMOTES[i]! }));
        expect(body.version).toBeGreaterThan(0);
        expect(livePlayers(body).find((x) => x.id === playerId)?.talk).toBe(TALK_EMOTES[i]!);
      }
      // A second emote in the same round is ALREADY_TALKED with no detail and no body change.
      const talker = seatIds[3]!;
      const beforeSecond = await state(t);
      const second = expectRejection(await attempt(sessionFor(t, beforeSecond, talker), t.gameId, "setTableTalk", { emote: TALK_EMOTES[4]! }));
      expect(second).toEqual({ ok: false, reason: "ALREADY_TALKED", version: beforeSecond.version, sv: CONTRACT_V });
      expect(rejectionKeys(second)).toEqual(["ok", "reason", "sv", "version"]);
      expect(second).not.toHaveProperty("detail");
      expect((await state(t)).version).toBe(beforeSecond.version);

      // Stored views: every live player/host view carries talk on every player and the four talks.
      g = await state(t);
      const views = await db.collection(`games/${t.gameId}/views`).get();
      let liveDocs = 0;
      for (const doc of views.docs) {
        const view = doc.get("view") as { kind?: string; players?: { id: string; talk: string | null }[] } | null;
        if (view === null || view.kind !== "live" || view.players === undefined) continue;
        liveDocs++;
        for (const p of view.players) expect(Object.hasOwn(p, "talk"), `${doc.id} ${p.id}`).toBe(true);
        const fourth = view.players.find((p) => p.id === talker);
        expect(fourth?.talk, `${doc.id} ${talker}`).toBe(TALK_EMOTES[3]!);
      }
      expect(liveDocs).toBeGreaterThanOrEqual(4);

      // Resolve round 1: the RoundDoc and history carry no talk; views at round 2 have talk cleared.
      const steps: Step[] = [];
      steps.push(...(await submitAll(t)));
      steps.push(await pick(t));
      expect(steps.length).toBeGreaterThan(0);
      const roundDoc = await db.doc(`games/${t.gameId}/rounds/1`).get();
      expect(roundDoc.exists).toBe(true);
      expect(JSON.stringify(roundDoc.data())).not.toMatch(/"talk"|"emote"/);
      const afterPick = await state(t);
      expect(afterPick.round?.number).toBe(2);
      expect(JSON.stringify(afterPick.history)).not.toMatch(/"talk"|"emote"/);
      expect(afterPick.players.every((p) => !Object.hasOwn(p, "talk"))).toBe(true);
      const clearedViews = await db.collection(`games/${t.gameId}/views`).get();
      for (const doc of clearedViews.docs) {
        const view = doc.get("view") as { kind?: string; players?: { id: string; talk: string | null }[] } | null;
        if (view === null || view.kind !== "live" || view.players === undefined) continue;
        for (const p of view.players) expect([doc.id, p.id, p.talk]).toEqual([doc.id, p.id, null]);
      }

      // Round 2 is a new epoch: the remaining four catalog ids are accepted.
      g = await state(t);
      for (let i = 0; i < 4; i++) {
        const playerId = seatIds[i]!;
        const emote = TALK_EMOTES[4 + i]!;
        const body = expectOk(await attempt(sessionFor(t, g, playerId), t.gameId, "setTableTalk", { emote }));
        expect(livePlayers(body).find((x) => x.id === playerId)?.talk).toBe(emote);
      }
      // No new collection: the game's subcollections stay the existing Store ones.
      const cols = (await db.doc(`games/${t.gameId}`).listCollections()).map((c) => c.id);
      expect(cols).not.toContain("talk");
      expect(cols.sort()).toEqual(expect.arrayContaining(["events", "rounds", "views"]));
    },
    240_000,
  );
});
