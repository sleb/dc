import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { CALLABLES, CommandResponseLooseSchema, CommandResponseSchema, CommandEnvelopeSchema, GameViewSchema, RejectionSchema } from "../src/index";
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
  test("CALLABLES has the command pair, the four host pairs, the join/lobby pairs and #43's four pairs, and command's request is the envelope", () => {
    expect(Object.keys(CALLABLES)).toEqual(["command", "createGame", "hostProfile", "listGamesByHost", "signOutEverywhere", "joinGame", "lobbyInfo", "rejoin", "spectate", "reissueRejoinLink", "deleteGame"]);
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
