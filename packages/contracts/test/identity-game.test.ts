import { describe, expect, test } from "bun:test";
import {
  CALLABLES,
  CONTRACT_V,
  DeleteGameRequestSchema,
  DeleteGameResponseSchema,
  ReissueRejoinLinkRequestSchema,
  ReissueRejoinLinkResponseSchema,
  RejoinRequestSchema,
  RejoinResponseSchema,
  SpectateRequestSchema,
  SpectateResponseSchema,
} from "../src";

// V11 (LLD 5 sections 3.1, 3.3; API8, A2): the four request/response pairs of #43 exist under the names 4.7 must not
// rename, every success arm is strict and ends in `sv`, a rejection is the strict union arm, and no request carries an
// authority field. The rejoin pair is deliberately permissive so a malformed value is a handler answer, not a shape
// error.

const SUCCESS = [
  [RejoinResponseSchema, { ok: true, playerId: "p_abcdef27", customToken: "t", sv: CONTRACT_V }],
  [SpectateResponseSchema, { ok: true, available: true, vote: false, sv: CONTRACT_V }],
  [ReissueRejoinLinkResponseSchema, { ok: true, rejoinUrl: "https://x/g/g?k=", sv: CONTRACT_V }],
  [DeleteGameResponseSchema, { ok: true, deleting: true, sv: CONTRACT_V }],
] as const;

describe("V11 the four identity/host contracts", () => {
  test("every success arm is strict, carries sv, and refuses an extra field", () => {
    for (const [schema, body] of SUCCESS) {
      expect(schema.safeParse(body).success).toBe(true);
      expect(schema.safeParse({ ...body, extra: 1 }).success).toBe(false);
      expect(schema.safeParse({ ...body, sv: undefined }).success).toBe(false);
    }
  });

  test("the rejection arm is the strict Rejection body", () => {
    const rejection = { ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V };
    for (const [schema] of SUCCESS) expect(schema.safeParse(rejection).success).toBe(true);
    expect(RejoinResponseSchema.safeParse({ ...rejection, detail: "seat_replaced" }).success).toBe(true);
    expect(DeleteGameResponseSchema.safeParse({ ...rejection, replay: true }).success).toBe(false);
  });

  test("rejoin accepts any gameId/secret value including missing ones, but only a served v", () => {
    expect(RejoinRequestSchema.safeParse({ v: 1, gameId: 5, secret: { x: 1 } }).success).toBe(true);
    expect(RejoinRequestSchema.safeParse({ v: 1 }).success).toBe(true);
    expect(RejoinRequestSchema.safeParse({ v: 0, gameId: "g" }).success).toBe(false);
    expect(RejoinRequestSchema.safeParse({ gameId: "g" }).success).toBe(false);
  });

  test("spectate and reissue require a GameId and the reissue a PlayerId", () => {
    expect(SpectateRequestSchema.safeParse({ v: 1, gameId: "g".repeat(20) }).success).toBe(true);
    expect(SpectateRequestSchema.safeParse({ v: 1, gameId: "short" }).success).toBe(false);
    expect(ReissueRejoinLinkRequestSchema.safeParse({ v: 1, gameId: "g".repeat(20), playerId: "p_abcdef27" }).success).toBe(true);
    expect(ReissueRejoinLinkRequestSchema.safeParse({ v: 1, gameId: "g".repeat(20), playerId: "pA" }).success).toBe(false);
  });

  test("deleteGame carries gameId and an idempotency key, never an authority field", () => {
    const body = { v: 1, gameId: "g".repeat(20), idempotencyKey: "123e4567-e89b-42d3-a456-426614174000" };
    expect(DeleteGameRequestSchema.safeParse(body).success).toBe(true);
    expect(DeleteGameRequestSchema.safeParse({ ...body, hostId: "h" }).success).toBe(true); // z.object strips; see A2 below
    const parsed = DeleteGameRequestSchema.parse({ ...body, hostId: "h" });
    expect("hostId" in parsed).toBe(false);
  });

  test("CALLABLES has the four rows and they are the schema objects", () => {
    expect(CALLABLES.rejoin).toEqual({ req: RejoinRequestSchema, res: RejoinResponseSchema });
    expect(CALLABLES.spectate).toEqual({ req: SpectateRequestSchema, res: SpectateResponseSchema });
    expect(CALLABLES.reissueRejoinLink).toEqual({ req: ReissueRejoinLinkRequestSchema, res: ReissueRejoinLinkResponseSchema });
    expect(CALLABLES.deleteGame).toEqual({ req: DeleteGameRequestSchema, res: DeleteGameResponseSchema });
  });
});
