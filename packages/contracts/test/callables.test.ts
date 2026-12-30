import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { CALLABLES, CommandResponseLooseSchema, LOOSE_RESPONSES, CommandResponseSchema, CommandEnvelopeSchema, GameViewSchema, RejectionSchema } from "../src/index";
import type { CommandResponse } from "../src/index";

// V2 (LLD 5 sections 3.3 and 6.1, API3, API8): the `command` response is a union of a strict success arm and the strict
// `Rejection`, and `CALLABLES` is the one place a callable's request/response pair lives. The success arm names exactly
// `ok, version, view, draftSeq?, replay, sv`; the view is the server's strict `GameView` (never a uid).

const views = join(import.meta.dir, "..", "fixtures", "views");
const view = (): Record<string, unknown> => {
  const doc = JSON.parse(readFileSync(join(views, "lobby__host.json"), "utf8")) as { view: unknown };
  return doc.view as Record<string, unknown>;
};
const uuid = (...p: string[]) => p.join("-");
const envelope = {
  v: 1,
  gameId: "a".repeat(20),
  idempotencyKey: uuid("123e4567", "e89b", "42d3", "a456", "426614174000"),
  type: "startGame",
  payload: {},
};
const success = (extra: Record<string, unknown> = {}) => ({ ok: true, version: 4, view: view(), replay: false, sv: 1, ...extra });
const ok = (v: unknown) => CommandResponseSchema.safeParse(v).success;

describe("V2 CommandResponseSchema", () => {
  test("the success arm parses with and without draftSeq, and the view is a strict GameView", () => {
    expect(ok(success())).toBe(true);
    expect(GameViewSchema.safeParse(view()).success).toBe(true);
    const parsed = CommandResponseSchema.parse(success({ draftSeq: 9 })) as CommandResponse;
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.draftSeq).toBe(9);
      expect(parsed.version).toBe(4);
      expect(parsed.replay).toBe(false);
      expect(parsed.sv).toBe(1);
    }
  });

  test("the rejection arm is RejectionSchema", () => {
    const body = { ok: false as const, reason: "STALE" as const, version: 7, sv: 1 };
    expect(ok(body)).toBe(true);
    expect(RejectionSchema.parse(body)).toEqual(body);
    // `detail` must belong to its reason; `retryAfterMs` is RATE_LIMITED's.
    expect(ok({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "seat_revoked", sv: 1 })).toBe(true);
    expect(ok({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "no_submissions", sv: 1 })).toBe(false);
    expect(ok({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 2000, sv: 1 })).toBe(true);
  });

  test("an extra field on the success arm fails", () => {
    expect(ok(success({ extra: "LEAK" }))).toBe(false);
    // A field the wrapper never sends is refused even when its value is plausible.
    expect(ok(success({ principalKind: "host" }))).toBe(false);
  });

  test("a negative version, draftSeq or sv fails on the success arm (matching RejectionSchema.version)", () => {
    expect(ok(success({ version: -1 }))).toBe(false);
    expect(ok(success({ draftSeq: -1 }))).toBe(false);
    expect(ok(success({ sv: -1 }))).toBe(false);
    // The bounds mirror the rejection arm's, which already refuses a negative decision version.
    expect(ok({ ok: false, reason: "STALE", version: -1, sv: 1 })).toBe(false);
  });

  test("a missing key on the success arm fails", () => {
    for (const key of ["ok", "version", "view", "replay", "sv"]) {
      const body: Record<string, unknown> = success();
      delete body[key];
      expect(ok(body)).toBe(false);
    }
  });

  test("a view carrying a uid fails (PJ7)", () => {
    const leaky = { ...view(), uid: "host-uid" };
    expect(ok(success({ view: leaky }))).toBe(false);
    expect(GameViewSchema.safeParse(leaky).success).toBe(false);
  });
});

describe("V2 CALLABLES", () => {
  test("CALLABLES has the command pair, the four host pairs, the join/lobby pairs, #43's four pairs and the five deck and claim callables, and command's request is the envelope", () => {
    expect(Object.keys(CALLABLES)).toEqual(["command", "createGame", "hostProfile", "listGamesByHost", "signOutEverywhere", "joinGame", "lobbyInfo", "rejoin", "spectate", "reissueRejoinLink", "deleteGame", "saveCard", "editDeck", "startClaim", "previewClaim", "claimCards"]);
    expect(CALLABLES.command.req).toBe(CommandEnvelopeSchema);
    expect(CALLABLES.command.res).toBe(CommandResponseSchema);
    expect(CALLABLES.command.req.safeParse(envelope).success).toBe(true);
    // A server-only type never arrives through `command` (API4).
    expect(CALLABLES.command.req.safeParse({ ...envelope, type: "deleteGame" }).success).toBe(false);
  });
});

describe("T13 CommandResponseLooseSchema (LLD 5 section 2.6)", () => {
  const loose = (v: unknown) => CommandResponseLooseSchema.safeParse(v).success;

  test("added fields, unknown enum values, reasons and details parse on both arms", () => {
    expect(loose(success({ added: 1, view: { ...view(), phase: "NEW_PHASE", added: 2 } }))).toBe(true);
    expect(loose({ ok: false, reason: "SOMETHING_NEW", version: 0, detail: "odd", sv: 2, added: 1 })).toBe(true);
  });

  test("the shape is still checked, and CALLABLES keeps the strict response", () => {
    expect(loose(success({ version: -1 }))).toBe(false);
    expect(loose({ ok: true, sv: 1 })).toBe(false);
    expect(loose({ ok: false, version: 0, sv: 1 })).toBe(false);
    expect(CALLABLES.command.res).toBe(CommandResponseSchema);
  });
});

// T1 (LLD 5 section 2.6, LLD 7 section 5.1; #48): the web parses these eight responses leniently. `CALLABLES` stays the
// server's strict pair (the compat snapshot is built from it).
describe("T1 LOOSE_RESPONSES", () => {
  const G = "AbCdEfGhIjKlMnOpQrSt";
  const bodies: Record<keyof typeof LOOSE_RESPONSES, unknown[]> = {
    rejoin: [{ ok: true, playerId: "p_abcdefgh", customToken: "t", sv: 1 }],
    joinGame: [{ ok: true, gameId: G, playerId: "p_abcdefgh", customToken: "t", rejoinUrl: "u", version: 1, replay: false, sv: 1 }],
    lobbyInfo: [{ ok: true, joinable: false, sv: 1 }, { ok: true, joinable: true, playerCount: 3, sv: 1 }],
    spectate: [{ ok: true, available: true, vote: false, sv: 1 }],
    createGame: [{ ok: true, gameId: G, roomCode: "BCDF", inviteUrl: "u", replay: false, sv: 1 }],
    hostProfile: [{ ok: true, hostId: "h", createdAt: 1, sv: 1 }],
    listGamesByHost: [{ ok: true, games: [{ gameId: G, roomCode: null, phase: "SOMETHING_NEW", playerCount: 1, createdAt: 1 }], next: null, sv: 1 }],
    signOutEverywhere: [{ ok: true, sv: 1 }],
    reissueRejoinLink: [{ ok: true, rejoinUrl: "u", sv: 1 }],
    deleteGame: [{ ok: true, deleting: true, sv: 1 }],
    saveCard: [{ ok: true, sv: 1 }],
    editDeck: [{ ok: true, deckId: "a".repeat(20), sv: 1 }, { ok: true, sv: 1 }],
    startClaim: [{ ok: true, ticket: "t".repeat(22), sv: 1 }],
    previewClaim: [{ ok: true, cards: ["a card"], sv: 1 }],
    claimCards: [{ ok: true, sv: 1 }],
  };
  const names = Object.keys(bodies) as (keyof typeof LOOSE_RESPONSES)[];

  test("covers exactly the callables the web calls from 5.4's screens, the session and 5.7's console", () => {
    expect(Object.keys(LOOSE_RESPONSES).sort()).toEqual([...names].sort());
  });
  test("every arm passes with an added field, and keeps it out of the way of the known ones", () => {
    for (const name of names) {
      for (const body of bodies[name]) {
        const added = { ...(body as object), added: 1 };
        expect([name, LOOSE_RESPONSES[name].safeParse(added).success]).toEqual([name, true]);
      }
    }
  });
  test("a rejection with an unknown reason, detail and field passes; a body of neither arm does not", () => {
    for (const name of names) {
      const no = { ok: false, reason: "SOMETHING_NEW", version: 0, detail: "odd", retryAfterMs: 5, sv: 2, added: "x" };
      expect([name, LOOSE_RESPONSES[name].safeParse(no).data]).toEqual([name, no]);
      expect([name, LOOSE_RESPONSES[name].safeParse({ nonsense: 1 }).success]).toEqual([name, false]);
      expect([name, LOOSE_RESPONSES[name].safeParse({ ok: true }).success]).toEqual([name, false]);
    }
  });
  test("ids and numbers stay exact", () => {
    expect(LOOSE_RESPONSES.joinGame.safeParse({ ...(bodies.joinGame[0] as object), gameId: "short" }).success).toBe(false);
    expect(LOOSE_RESPONSES.rejoin.safeParse({ ...(bodies.rejoin[0] as object), playerId: "x" }).success).toBe(false);
    expect(LOOSE_RESPONSES.editDeck.safeParse({ ok: true, deckId: "short", sv: 1 }).success).toBe(false);
    expect(LOOSE_RESPONSES.startClaim.safeParse({ ok: true, ticket: 1, sv: 1 }).success).toBe(false);
    expect(LOOSE_RESPONSES.previewClaim.safeParse({ ok: true, cards: "not-an-array", sv: 1 }).success).toBe(false);
    expect(LOOSE_RESPONSES.previewClaim.safeParse({ ok: true, cards: [1], sv: 1 }).success).toBe(false);
  });
  test("the server's pairs are still strict", () => {
    expect(CALLABLES.rejoin.res.safeParse({ ...(bodies.rejoin[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.deleteGame.res.safeParse({ ...(bodies.deleteGame[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.reissueRejoinLink.res.safeParse({ ...(bodies.reissueRejoinLink[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.saveCard.res.safeParse({ ...(bodies.saveCard[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.editDeck.res.safeParse({ ...(bodies.editDeck[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.startClaim.res.safeParse({ ...(bodies.startClaim[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.previewClaim.res.safeParse({ ...(bodies.previewClaim[0] as object), added: 1 }).success).toBe(false);
    expect(CALLABLES.claimCards.res.safeParse({ ...(bodies.claimCards[0] as object), added: 1 }).success).toBe(false);
  });
});
