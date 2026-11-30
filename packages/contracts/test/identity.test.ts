import { describe, expect, test } from "bun:test";
import {
  CALLABLES,
  JoinRequestSchema,
  JoinResponseSchema,
  LobbyRequestSchema,
  LobbyResponseSchema,
  RejectionSchema,
} from "../src/index";

// J9 (LLD 5 sections 3.1 and 3.3, LLD 4 sections 4.1 and 8.2): the join and lobby wire pairs. The success arms are strict
// and end in `sv`; a rejection is the shared `RejectionSchema`; the lobby body never names a game id; a code that is not a
// valid room code is still a string on the wire (a miss in the handler), while a structurally wrong target is invalid.

const GAME = "a".repeat(20);
const IDEMPOTENCY_UUID = crypto.randomUUID();
const join = (over: Record<string, unknown> = {}) => ({ v: 1, target: { code: "BCDF" }, displayName: "Player", idempotencyKey: IDEMPOTENCY_UUID, ...over });
const success = (over: Record<string, unknown> = {}) => ({
  ok: true,
  gameId: GAME,
  playerId: "p_abcdef27",
  customToken: "token",
  rejoinUrl: `https://app.test/g/${GAME}#k=secret`,
  version: 3,
  replay: false,
  sv: 1,
  ...over,
});

describe("J9 join contracts", () => {
  test("a code target and a gameId target both parse; a malformed code string is still a request (a miss in the handler)", () => {
    expect(JoinRequestSchema.safeParse(join()).success).toBe(true);
    expect(JoinRequestSchema.safeParse(join({ target: { gameId: GAME } })).success).toBe(true);
    expect(JoinRequestSchema.safeParse(join({ target: { code: "abc" } })).success).toBe(true);
  });

  test("a structurally wrong target, a missing key or a non-UUID key is invalid", () => {
    expect(JoinRequestSchema.safeParse(join({ target: {} })).success).toBe(false);
    expect(JoinRequestSchema.safeParse(join({ target: { code: "BCDF", gameId: GAME } })).success).toBe(false);
    expect(JoinRequestSchema.safeParse(join({ idempotencyKey: "not-a-uuid" })).success).toBe(false);
    expect(JoinRequestSchema.safeParse(join({ idempotencyKey: undefined })).success).toBe(false);
  });

  test("the success arm is strict and carries the secret URL, the token, the version and replay", () => {
    expect(JoinResponseSchema.safeParse(success()).success).toBe(true);
    expect(JoinResponseSchema.safeParse(success({ extra: true })).success).toBe(false);
    expect(JoinResponseSchema.safeParse(success({ sv: undefined })).success).toBe(false);
    expect(JoinResponseSchema.safeParse({ ok: false, reason: "NOT_FOUND", version: 0, sv: 1 }).success).toBe(true);
    expect(JoinResponseSchema.safeParse({ ok: false, reason: "NOT_FOUND", version: 0, detail: "seat_replaced", sv: 1 }).success).toBe(true);
    expect(JoinResponseSchema.safeParse({ ok: false, reason: "NOT_FOUND", version: 0, detail: "nope", sv: 1 }).success).toBe(false);
  });
});

describe("J9 lobby contracts", () => {
  test("a code target is a permissive string; a structurally wrong target is invalid", () => {
    expect(LobbyRequestSchema.safeParse({ v: 1, target: { code: "abc" } }).success).toBe(true);
    expect(LobbyRequestSchema.safeParse({ v: 1, target: { code: "BCDF" } }).success).toBe(true);
    expect(LobbyRequestSchema.safeParse({ v: 1, target: { gameId: GAME } }).success).toBe(true);
    expect(LobbyRequestSchema.safeParse({ v: 1, target: {} }).success).toBe(false);
    expect(LobbyRequestSchema.safeParse({ v: 1, target: { code: 4 } }).success).toBe(false);
  });

  test("the two success arms carry no game id; the rejection arm is the shared schema", () => {
    expect(LobbyResponseSchema.safeParse({ ok: true, joinable: false, sv: 1 }).success).toBe(true);
    expect(LobbyResponseSchema.safeParse({ ok: true, joinable: true, playerCount: 3, sv: 1 }).success).toBe(true);
    expect(LobbyResponseSchema.safeParse({ ok: true, joinable: true, playerCount: 3, gameId: GAME, sv: 1 }).success).toBe(false);
    expect(LobbyResponseSchema.safeParse({ ok: true, joinable: false, playerCount: 3, sv: 1 }).success).toBe(false);
    expect(LobbyResponseSchema.safeParse(RejectionSchema.parse({ ok: false, reason: "NOT_FOUND", version: 0, sv: 1 })).success).toBe(true);
  });

  test("both pairs are in CALLABLES", () => {
    expect(CALLABLES.joinGame.req).toBe(JoinRequestSchema);
    expect(CALLABLES.joinGame.res).toBe(JoinResponseSchema);
    expect(CALLABLES.lobbyInfo.req).toBe(LobbyRequestSchema);
    expect(CALLABLES.lobbyInfo.res).toBe(LobbyResponseSchema);
  });
});
