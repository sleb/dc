import { describe, expect, test } from "bun:test";
import { CONTRACT_V, JoinResponseSchema, LobbyResponseSchema, RejectionSchema } from "@dc/contracts";
import { callHttp, spectatorSession } from "../host/support";
import {
  counter,
  createGame,
  ipCounter,
  newKey,
  seedCounter,
  seedIpCounter,
} from "./support";

// J21 (LLD 4 section 9, LLD 5 sections 7.1 and 7.3; A4, ID11): the identity buckets through the real HTTP path, with an
// explicit X-Forwarded-For so the per-IP rows are not skipped. Counters are seeded at the limit where the plan says the
// N+1th call denies; the refund row uses ten real hits.

const body = (over: Record<string, unknown>) => ({ v: CONTRACT_V, ...over });
const codeJoin = (code: string, key = newKey()) => body({ target: { code }, displayName: "Player", idempotencyKey: key });
const idJoin = (gameId: string, key = newKey()) => body({ target: { gameId }, displayName: "Player", idempotencyKey: key });

describe("J21 identity rate limits", () => {
  test("code_ip refunds ten lobbyInfo hits to zero", async () => {
    const c = await createGame();
    const session = await spectatorSession();
    const ip = "203.0.113.201";
    for (let i = 0; i < 10; i += 1) {
      expect(LobbyResponseSchema.parse(await callHttp(session, "lobbyInfo", body({ target: { code: c.roomCode } }), ip))).toMatchObject({ ok: true, joinable: true });
    }
    const doc = await ipCounter("code_ip", ip).get();
    expect(doc.exists).toBe(true);
    expect(doc.data()?.["count"]).toBe(0);
  });

  test("code_ip denies at the 31st miss with RATE_LIMITED and version 0", async () => {
    const session = await spectatorSession();
    const ip = "203.0.113.202";
    await seedIpCounter("code_ip", ip, 30);
    expect(RejectionSchema.parse(await callHttp(session, "lobbyInfo", body({ target: { code: "ZZZZ" } }), ip))).toMatchObject({
      ok: false,
      reason: "RATE_LIMITED",
      version: 0,
    });
  });

  test("a same-key code retry refunds code_ip instead of spending the NAT budget", async () => {
    const c = await createGame();
    const session = await spectatorSession();
    const ip = "203.0.113.208";
    const key = newKey();
    const body = codeJoin(c.roomCode, key);
    expect(JoinResponseSchema.parse(await callHttp(session, "joinGame", body, ip))).toMatchObject({ ok: true, replay: false });
    expect((await ipCounter("code_ip", ip).get()).data()?.["count"]).toBe(0);
    expect(JoinResponseSchema.parse(await callHttp(session, "joinGame", body, ip))).toMatchObject({ ok: true, replay: true });
    expect((await ipCounter("code_ip", ip).get()).data()?.["count"]).toBe(0);
  });

  test("a normal code miss spends code_ip (the charge the kill switch refunds)", async () => {
    const session = await spectatorSession();
    const ip = "203.0.113.209";
    expect(RejectionSchema.parse(await callHttp(session, "joinGame", codeJoin("ZZZZ"), ip))).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    expect((await ipCounter("code_ip", ip).get()).data()?.["count"]).toBe(1);
  });

  test("join_ip denies at 21 before any code resolve", async () => {
    const c = await createGame();
    const session = await spectatorSession();
    const ip = "203.0.113.203";
    await seedIpCounter("join_ip", ip, 20);
    expect(RejectionSchema.parse(await callHttp(session, "joinGame", codeJoin(c.roomCode), ip))).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
  });

  test("join_game_code is consumed only after a resolve, is keyed by the game, and does not block the invite", async () => {
    const c = await createGame();
    const session = await spectatorSession();
    await seedCounter("join_game_code", c.gameId, 15);
    expect(RejectionSchema.parse(await callHttp(session, "joinGame", codeJoin(c.roomCode), "203.0.113.204"))).toMatchObject({ ok: false, reason: "RATE_LIMITED" });

    // A miss never resolves a game, so it cannot touch that game's join_game_code counter.
    expect(RejectionSchema.parse(await callHttp(session, "joinGame", codeJoin("ZZZZ"), "203.0.113.205"))).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    expect((await counter("join_game_code", c.gameId).get()).data()?.["count"]).toBe(15);

    // The invite path has its own row and is unaffected.
    expect(JoinResponseSchema.parse(await callHttp(session, "joinGame", idJoin(c.gameId), "203.0.113.206"))).toMatchObject({ ok: true, gameId: c.gameId });
  });

  test("join_game_invite denies at 41 and its counter holds no raw game id", async () => {
    const c = await createGame();
    const session = await spectatorSession();
    await seedCounter("join_game_invite", c.gameId, 40);
    expect(RejectionSchema.parse(await callHttp(session, "joinGame", idJoin(c.gameId), "203.0.113.207"))).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
    const doc = await counter("join_game_invite", c.gameId).get();
    expect(doc.exists).toBe(true);
    expect(JSON.stringify(doc.data())).not.toContain(c.gameId);
  });
});
