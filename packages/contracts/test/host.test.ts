import { describe, expect, test } from "bun:test";
import { CALLABLES, RejectionSchema } from "../src/index";
import {
  CreateGameRequestSchema,
  CreateGameResponseSchema,
  HostGameRowSchema,
  HostProfileRequestSchema,
  HostProfileResponseSchema,
  ListGamesByHostRequestSchema,
  ListGamesByHostResponseSchema,
  SignOutEverywhereRequestSchema,
  SignOutEverywhereResponseSchema,
} from "../src/host";

// H1 (LLD 5 sections 2.6, 3.3 and API8, issue #41): the four host request/response pairs are in `CALLABLES`; every
// success arm is strict, `after` is `{createdAt, gameId}`, `limit` is at most 50, and no request carries an authority
// field (the caller's uid comes from the verified token, never the body).

const V = 1;
const KEY = crypto.randomUUID();
const GID = "a".repeat(20);
const rejection = { ok: false as const, reason: "RATE_LIMITED" as const, version: 0, retryAfterMs: 1000, sv: V };

describe("H1 host request/response pairs", () => {
  test("H1 all four pairs are in CALLABLES and parse their success arms", () => {
    for (const name of ["createGame", "hostProfile", "listGamesByHost", "signOutEverywhere"] as const) expect(CALLABLES[name]).toBeDefined();
    expect(CALLABLES.createGame.req).toBe(CreateGameRequestSchema);
    expect(CALLABLES.createGame.res).toBe(CreateGameResponseSchema);
    expect(CALLABLES.hostProfile.req).toBe(HostProfileRequestSchema);
    expect(CALLABLES.hostProfile.res).toBe(HostProfileResponseSchema);
    expect(CALLABLES.listGamesByHost.req).toBe(ListGamesByHostRequestSchema);
    expect(CALLABLES.listGamesByHost.res).toBe(ListGamesByHostResponseSchema);
    expect(CALLABLES.signOutEverywhere.req).toBe(SignOutEverywhereRequestSchema);
    expect(CALLABLES.signOutEverywhere.res).toBe(SignOutEverywhereResponseSchema);

    expect(CreateGameResponseSchema.safeParse({ ok: true, gameId: GID, roomCode: "BCDF", inviteUrl: "https://example.test/g/x", replay: false, sv: V }).success).toBe(true);
    expect(HostProfileResponseSchema.safeParse({ ok: true, hostId: "host-uid", createdAt: 7, sv: V }).success).toBe(true);
    expect(SignOutEverywhereResponseSchema.safeParse({ ok: true, sv: V }).success).toBe(true);
    const row = { gameId: GID, roomCode: "BCDF" as string | null, phase: "LOBBY", playerCount: 3, createdAt: 7 };
    expect(HostGameRowSchema.safeParse(row).success).toBe(true);
    expect(ListGamesByHostResponseSchema.safeParse({ ok: true, games: [row], next: { createdAt: 7, gameId: GID }, sv: V }).success).toBe(true);
    expect(ListGamesByHostResponseSchema.safeParse({ ok: true, games: [], next: null, sv: V }).success).toBe(true);
  });

  test("H1 every success arm is strict: an extra field fails", () => {
    const cases = [
      [CreateGameResponseSchema, { ok: true, gameId: GID, roomCode: "BCDF", inviteUrl: "u", replay: false, sv: V, extra: 1 }],
      [HostProfileResponseSchema, { ok: true, hostId: "h", createdAt: 1, sv: V, extra: 1 }],
      [SignOutEverywhereResponseSchema, { ok: true, sv: V, extra: 1 }],
      [ListGamesByHostResponseSchema, { ok: true, games: [], next: null, sv: V, extra: 1 }],
    ] as const;
    for (const [schema, body] of cases) expect(schema.safeParse(body).success).toBe(false);
  });

  test("H1 the rejection arm is RejectionSchema on all four", () => {
    expect(RejectionSchema.safeParse(rejection).success).toBe(true);
    for (const schema of [CreateGameResponseSchema, HostProfileResponseSchema, ListGamesByHostResponseSchema, SignOutEverywhereResponseSchema]) {
      expect(schema.safeParse(rejection).success).toBe(true);
    }
  });

  test("H1 list `after` is the strict {createdAt, gameId} cursor and round-trips", () => {
    const body = { v: V, limit: 10, after: { createdAt: 7, gameId: GID } };
    const parsed = ListGamesByHostRequestSchema.parse(body);
    expect(parsed.after).toEqual({ createdAt: 7, gameId: GID });
    expect(ListGamesByHostRequestSchema.safeParse({ ...body, after: { createdAt: 7, gameId: GID, extra: 1 } }).success).toBe(false);
    expect(ListGamesByHostRequestSchema.safeParse({ ...body, after: { createdAt: 7 } }).success).toBe(false);
    expect(ListGamesByHostRequestSchema.safeParse({ ...body, after: { gameId: GID } }).success).toBe(false);
    // The response's `next` is the same shape, or null.
    const page = ListGamesByHostResponseSchema.parse({ ok: true, games: [], next: { createdAt: 7, gameId: GID }, sv: V });
    expect(page.ok && page.next).toEqual({ createdAt: 7, gameId: GID });
    expect(ListGamesByHostResponseSchema.safeParse({ ok: true, games: [], next: { createdAt: 7 }, sv: V }).success).toBe(false);
  });

  test("H1 limit is at most 50 and at least 1", () => {
    expect(ListGamesByHostRequestSchema.safeParse({ v: V, limit: 50 }).success).toBe(true);
    expect(ListGamesByHostRequestSchema.safeParse({ v: V, limit: 51 }).success).toBe(false);
    expect(ListGamesByHostRequestSchema.safeParse({ v: V, limit: 0 }).success).toBe(false);
    expect(ListGamesByHostRequestSchema.safeParse({ v: V, limit: 1.5 }).success).toBe(false);
  });

  test("H1 no request carries an authority field: hostId/uid are stripped, not trusted", () => {
    const create = CreateGameRequestSchema.parse({ v: V, idempotencyKey: KEY, hostName: "Host", hostId: "somebody-else", uid: "x" });
    expect(create).toEqual({ v: V, idempotencyKey: KEY, hostName: "Host" });
    for (const schema of [HostProfileRequestSchema, SignOutEverywhereRequestSchema]) expect(schema.parse({ v: V, hostId: "x" })).toEqual({ v: V });
    expect(ListGamesByHostRequestSchema.parse({ v: V, hostId: "x" })).toEqual({ v: V });
  });

  test("H1 createGame accepts an optional settings patch and keeps only its keys", () => {
    const parsed = CreateGameRequestSchema.parse({ v: V, idempotencyKey: KEY, hostName: "Host", settings: { profanity: "off", extra: true } });
    expect(parsed.settings).toEqual({ profanity: "off" });
    expect(CreateGameRequestSchema.safeParse({ v: V, idempotencyKey: "not-a-uuid", hostName: "Host" }).success).toBe(false);
    expect(CreateGameRequestSchema.safeParse({ v: V, idempotencyKey: KEY, hostName: "x".repeat(401) }).success).toBe(false);
  });

  test("C3 createGame carries the pack in settings: family and adult pass, an unknown id fails, the request stays non-strict", () => {
    for (const pack of ["family", "adult"] as const) {
      const parsed = CreateGameRequestSchema.parse({ v: V, idempotencyKey: KEY, hostName: "Host", settings: { pack, extra: true } });
      expect(parsed.settings).toEqual({ pack });
    }
    expect(CreateGameRequestSchema.safeParse({ v: V, idempotencyKey: KEY, hostName: "Host", settings: { pack: "teen" } }).success).toBe(false);
    // An unknown envelope key is still stripped, not rejected.
    expect(CreateGameRequestSchema.parse({ v: V, idempotencyKey: KEY, hostName: "Host", settings: { pack: "adult" }, extra: 1 })).toEqual({ v: V, idempotencyKey: KEY, hostName: "Host", settings: { pack: "adult" } });
  });
});
