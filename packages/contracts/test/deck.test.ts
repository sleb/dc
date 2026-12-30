// #262 M10 10.1: deck library contracts (LLD 8 sections 2-5, LLD 5 sections 2.2, 3.3, 10.1).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import * as contracts from "../src";
import type { DeckDoc, DeckId, SavesDoc } from "../src";

interface Parser { safeParse(v: unknown): { success: boolean } }
const ok = (s: Parser | undefined, v: unknown): boolean => {
  if (s === undefined) throw new Error("schema is missing from @dc/contracts");
  return s.safeParse(v).success;
};

const deckId = "a".repeat(20);
const gameId = "g".repeat(20);
const ticket = "t".repeat(22);
const arr = (n: number, v = "c"): string[] => Array.from({ length: n }, () => v);
const text = (n: number): string => "x".repeat(n);

// V4: the contracts-owned deck types are compiled here; the store owns ClaimDoc beside IdemDoc/OutboxRow.
const sampleDeck: DeckDoc = { name: "In jokes", cards: ["the dolphin one"], createdAt: 1, updatedAt: 2 };
const sampleSaves: SavesDoc = { cards: ["the dolphin one"] };
const sampleDeckId: DeckId = deckId;

describe("V1 deck caps and deck id", () => {
  test("caps are the LLD 8 section 2 values", () => {
    expect(contracts.MAX_DECKS).toBe(20);
    expect(contracts.MAX_DECK_CARDS).toBe(500);
    expect(contracts.MAX_HELD_CARDS).toBe(100);
    expect(contracts.SHARE_CAP).toBe(10);
    expect(contracts.WIRE_DRAFT_MAX).toBeGreaterThanOrEqual(contracts.SHARE_CAP);
  });
  test("DeckId is exactly 20 alphanumerics", () => {
    expect(ok(contracts.DeckIdSchema, deckId)).toBe(true);
    expect(ok(contracts.DeckIdSchema, "aB3".repeat(6) + "Zz")).toBe(true);
    expect(ok(contracts.DeckIdSchema, "a".repeat(19))).toBe(false);
    expect(ok(contracts.DeckIdSchema, "a".repeat(21))).toBe(false);
    expect(ok(contracts.DeckIdSchema, "a".repeat(19) + "-")).toBe(false);
  });
  test("the deck types compile and carry no authority or provenance fields", () => {
    expect(sampleDeck).toEqual({ name: "In jokes", cards: ["the dolphin one"], createdAt: 1, updatedAt: 2 });
    expect(sampleSaves).toEqual({ cards: ["the dolphin one"] });
    expect(sampleDeckId).toHaveLength(20);
    expect("uid" in sampleDeck).toBe(false);
    expect("gameId" in sampleDeck).toBe(false);
    expect("uid" in sampleSaves).toBe(false);
  });
});

describe("V2 cardKey normalisation", () => {
  const key = (s: string): string => {
    const fn = contracts.cardKey as ((t: string) => string) | undefined;
    if (fn === undefined) throw new Error("cardKey is missing from @dc/contracts");
    return fn(s);
  };
  test("NFC, trim, collapse whitespace and lowercase", () => {
    expect(key("  The   Dolphin\tJoke \n ")).toBe("the dolphin joke");
    expect(key("MiXeD")).toBe("mixed");
    expect(key("a\t\nb")).toBe("a b");
  });
  test("composed and decomposed text have the same key", () => {
    expect(key("Cafe\u0301")).toBe(key("Caf\u00e9"));
    expect(key("Cafe\u0301")).toBe("caf\u00e9");
  });
  test("idempotent across samples and empty-safe", () => {
    for (const s of ["", "   ", "\t\n", "  The   Dolphin\tJoke \n ", "Cafe\u0301", "  A  B  "]) {
      expect(key(key(s))).toBe(key(s));
    }
    expect(key("")).toBe("");
    expect(key("   ")).toBe("");
    expect(key("\t\n")).toBe("");
  });
});

describe("V3 near-spellings stay distinct", () => {
  const key = (s: string): string => {
    const fn = contracts.cardKey as ((t: string) => string) | undefined;
    if (fn === undefined) throw new Error("cardKey is missing from @dc/contracts");
    return fn(s);
  };
  test("accents and plain letters", () => {
    expect(key("Caf\u00e9")).not.toBe(key("Cafe"));
  });
  test("spaces are collapsed, not removed", () => {
    expect(key("A cat")).not.toBe(key("Acat"));
    expect(key("A cat")).toBe(key("A  cat"));
  });
  test("punctuation is kept", () => {
    expect(key("oh no!")).not.toBe(key("oh no"));
    expect(key("a-b")).not.toBe(key("ab"));
  });
  test("no leet fold", () => {
    expect(key("c0t")).not.toBe(key("cat"));
    expect(key("c@t")).not.toBe(key("cat"));
  });
  test("letter swaps stay distinct", () => {
    expect(key("form")).not.toBe(key("from"));
    expect(key("dog")).not.toBe(key("god"));
  });
});

describe("V5 saveCard", () => {
  const req = (extra: Record<string, unknown> = {}) => ({ v: 1, gameId, text: "a card", saved: true, ...extra });
  test("request shape and text bounds", () => {
    expect(ok(contracts.SaveCardRequestSchema, req())).toBe(true);
    expect(ok(contracts.SaveCardRequestSchema, req({ saved: false }))).toBe(true);
    expect(ok(contracts.SaveCardRequestSchema, req({ text: text(contracts.WIRE_TEXT_MAX) }))).toBe(true);
    expect(ok(contracts.SaveCardRequestSchema, req({ text: text(contracts.WIRE_TEXT_MAX + 1) }))).toBe(false);
  });
  test("missing or wrong-shape fields fail", () => {
    for (const key of ["v", "gameId", "text", "saved"]) {
      const body: Record<string, unknown> = req();
      delete body[key];
      expect([key, ok(contracts.SaveCardRequestSchema, body)]).toEqual([key, false]);
    }
    expect(ok(contracts.SaveCardRequestSchema, req({ v: 0 }))).toBe(false);
    expect(ok(contracts.SaveCardRequestSchema, req({ gameId: "short" }))).toBe(false);
    expect(ok(contracts.SaveCardRequestSchema, req({ saved: "true" }))).toBe(false);
    expect(ok(contracts.SaveCardRequestSchema, req({ text: 3 }))).toBe(false);
  });
  test("response success arm is strict and ends in sv; rejection arm parses", () => {
    expect(ok(contracts.SaveCardResponseSchema, { ok: true, sv: 1 })).toBe(true);
    expect(ok(contracts.SaveCardResponseSchema, { ok: true })).toBe(false);
    expect(ok(contracts.SaveCardResponseSchema, { ok: true, sv: 1, extra: 1 })).toBe(false);
    expect(ok(contracts.SaveCardResponseSchema, { ok: true, sv: 1, saved: true })).toBe(false);
    const rejection = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };
    expect(ok(contracts.SaveCardResponseSchema, rejection)).toBe(true);
    expect(ok(contracts.SaveCardResponseSchema, { ...rejection, ok: true })).toBe(false);
  });
});

describe("V6 editDeck", () => {
  const req = (op: unknown) => ({ v: 1, op });
  const ops = (): Record<string, unknown>[] => [
    { type: "create", name: "In jokes" },
    { type: "rename", deckId, name: "Renamed" },
    { type: "delete", deckId },
    { type: "add", deckId, cards: ["a card"] },
    { type: "remove", deckId, card: "a card" },
  ];
  test("accepts the five ops", () => {
    for (const op of ops()) expect([op.type, ok(contracts.EditDeckRequestSchema, req(op))]).toEqual([op.type, true]);
  });
  test("ops are strict, discriminated and require DeckId where needed", () => {
    for (const op of ops()) {
      expect([op.type, ok(contracts.EditDeckRequestSchema, req({ ...op, extra: 1 }))]).toEqual([op.type, false]);
    }
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "create", name: "In jokes", deckId }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "unknown" }))).toBe(false);
    for (const op of ops().filter((o) => o.type !== "create")) {
      const missing: Record<string, unknown> = { ...op };
      delete missing.deckId;
      expect([op.type, ok(contracts.EditDeckRequestSchema, req(missing))]).toEqual([op.type, false]);
      expect([op.type, ok(contracts.EditDeckRequestSchema, req({ ...op, deckId: "short" }))]).toEqual([op.type, false]);
    }
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "rename", deckId }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "add", deckId }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "remove", deckId }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req(undefined))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, { v: 1 })).toBe(false);
  });
  test("edge text and array bounds", () => {
    const max = text(contracts.WIRE_TEXT_MAX);
    const over = text(contracts.WIRE_TEXT_MAX + 1);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "create", name: max }))).toBe(true);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "create", name: over }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "rename", deckId, name: max }))).toBe(true);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "rename", deckId, name: over }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "remove", deckId, card: max }))).toBe(true);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "remove", deckId, card: over }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "add", deckId, cards: arr(contracts.MAX_DECK_CARDS) }))).toBe(true);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "add", deckId, cards: arr(contracts.MAX_DECK_CARDS + 1) }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "add", deckId, cards: [over] }))).toBe(false);
    expect(ok(contracts.EditDeckRequestSchema, req({ type: "add", deckId, cards: [1] }))).toBe(false);
  });
  test("response arms: create carries deckId, other ops do not, all strict with sv, rejection parses", () => {
    expect(ok(contracts.EditDeckResponseSchema, { ok: true, deckId, sv: 1 })).toBe(true);
    expect(ok(contracts.EditDeckResponseSchema, { ok: true, sv: 1 })).toBe(true);
    expect(ok(contracts.EditDeckResponseSchema, { ok: true, sv: 1, extra: 1 })).toBe(false);
    expect(ok(contracts.EditDeckResponseSchema, { ok: true, sv: 1, deckId: "short" })).toBe(false);
    expect(ok(contracts.EditDeckResponseSchema, { ok: true, deckId })).toBe(false);
    expect(ok(contracts.EditDeckResponseSchema, { ok: false, reason: "INVALID_ARGUMENT", version: 0, sv: 1 })).toBe(true);
    expect(ok(contracts.EditDeckResponseSchema, { ok: false, reason: "NOT_A_REASON", version: 0, sv: 1 })).toBe(false);
  });
});

describe("V7 claim callables", () => {
  test("startClaim request and response", () => {
    expect(ok(contracts.StartClaimRequestSchema, { v: 1, gameId })).toBe(true);
    expect(ok(contracts.StartClaimRequestSchema, { v: 1 })).toBe(false);
    expect(ok(contracts.StartClaimRequestSchema, { v: 1, gameId: "short" })).toBe(false);
    expect(ok(contracts.StartClaimResponseSchema, { ok: true, ticket, sv: 1 })).toBe(true);
    expect(ok(contracts.StartClaimResponseSchema, { ok: true, ticket: "", sv: 1 })).toBe(false);
    expect(ok(contracts.StartClaimResponseSchema, { ok: true, ticket: 1, sv: 1 })).toBe(false);
    expect(ok(contracts.StartClaimResponseSchema, { ok: true, ticket })).toBe(false);
    expect(ok(contracts.StartClaimResponseSchema, { ok: true, ticket, sv: 1, extra: 1 })).toBe(false);
    expect(ok(contracts.StartClaimResponseSchema, { ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: 1 })).toBe(true);
  });
  test("ticket is opaque and bounded", () => {
    for (const t of ["short", ticket, "with spaces and symbols !?#", text(contracts.WIRE_TEXT_MAX)]) {
      expect([t.slice(0, 12), ok(contracts.TicketSchema, t)]).toEqual([t.slice(0, 12), true]);
    }
    for (const t of ["", text(contracts.WIRE_TEXT_MAX + 1), 1, null]) {
      expect([String(t).slice(0, 12), ok(contracts.TicketSchema, t)]).toEqual([String(t).slice(0, 12), false]);
    }
  });
  test("previewClaim request and response", () => {
    expect(ok(contracts.PreviewClaimRequestSchema, { v: 1, ticket })).toBe(true);
    expect(ok(contracts.PreviewClaimRequestSchema, { v: 1 })).toBe(false);
    expect(ok(contracts.PreviewClaimRequestSchema, { v: 1, ticket: "" })).toBe(false);
    expect(ok(contracts.PreviewClaimRequestSchema, { v: 1, ticket: text(contracts.WIRE_TEXT_MAX + 1) })).toBe(false);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: [], sv: 1 })).toBe(true);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: arr(contracts.MAX_HELD_CARDS), sv: 1 })).toBe(true);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: arr(contracts.MAX_HELD_CARDS + 1), sv: 1 })).toBe(false);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: [1], sv: 1 })).toBe(false);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: [] })).toBe(false);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: true, cards: [], sv: 1, extra: 1 })).toBe(false);
    expect(ok(contracts.PreviewClaimResponseSchema, { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 })).toBe(true);
  });
  test("claimCards adds structure and bounds", () => {
    const adds = (n: number, cards = ["a card"]) => Array.from({ length: n }, () => ({ deckId, cards }));
    const req = (over: Record<string, unknown> = {}) => ({ v: 1, ticket, adds: adds(1), ...over });
    expect(ok(contracts.ClaimCardsRequestSchema, req())).toBe(true);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: adds(contracts.MAX_DECKS) }))).toBe(true);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: adds(contracts.MAX_DECKS + 1) }))).toBe(false);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: adds(1, arr(contracts.MAX_HELD_CARDS)) }))).toBe(true);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: adds(1, arr(contracts.MAX_HELD_CARDS + 1)) }))).toBe(false);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: adds(1, [text(contracts.WIRE_TEXT_MAX + 1)]) }))).toBe(false);
    const parsed = contracts.ClaimCardsRequestSchema.parse(req({ adds: [{ deckId, cards: [], extra: 1 }] }));
    expect(parsed.adds[0]).toEqual({ deckId, cards: [] }); // request rows are non-strict z.object: unknown keys strip
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: [{ deckId: "short", cards: [] }] }))).toBe(false);
    expect(ok(contracts.ClaimCardsRequestSchema, req({ adds: "nope" }))).toBe(false);
    expect(ok(contracts.ClaimCardsRequestSchema, { v: 1, ticket })).toBe(false);
    expect(ok(contracts.ClaimCardsRequestSchema, { v: 1, adds: adds(1) })).toBe(false);
  });
  test("claimCards response is strict and ends in sv; rejection parses", () => {
    expect(ok(contracts.ClaimCardsResponseSchema, { ok: true, sv: 1 })).toBe(true);
    expect(ok(contracts.ClaimCardsResponseSchema, { ok: true })).toBe(false);
    expect(ok(contracts.ClaimCardsResponseSchema, { ok: true, sv: 1, extra: 1 })).toBe(false);
    expect(ok(contracts.ClaimCardsResponseSchema, { ok: true, sv: 1, deckId })).toBe(false);
    expect(ok(contracts.ClaimCardsResponseSchema, { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 })).toBe(true);
  });
});

describe("V5/V6/V7 deck and claim requests carry no authority fields", () => {
  test("no request or response schema key is a role/identity field", () => {
    const banned = new Set(["role", "uid", "hostId", "isHost", "actor", "isJudge"]);
    const keys = new Set<string>();
    const seen = new Set<unknown>();
    const walk = (s: unknown): void => {
      if (typeof s !== "object" || s === null || seen.has(s)) return;
      seen.add(s);
      const o = s as { shape?: Record<string, unknown>; options?: unknown[]; def?: unknown; element?: unknown; innerType?: unknown; _zod?: { def?: unknown } };
      if (o.shape) for (const [k, v] of Object.entries(o.shape)) { keys.add(k); walk(v); }
      if (o.options) o.options.forEach(walk);
      if (o.element) walk(o.element);
      if (o.innerType) walk(o.innerType);
      if (o.def) walk(o.def);
      if (o._zod?.def) walk(o._zod.def);
    };
    for (const schema of [
      contracts.SaveCardRequestSchema, contracts.SaveCardResponseSchema,
      contracts.EditDeckRequestSchema, contracts.EditDeckResponseSchema,
      contracts.StartClaimRequestSchema, contracts.StartClaimResponseSchema,
      contracts.PreviewClaimRequestSchema, contracts.PreviewClaimResponseSchema,
      contracts.ClaimCardsRequestSchema, contracts.ClaimCardsResponseSchema,
    ]) {
      if (schema === undefined) throw new Error("a deck schema is missing from @dc/contracts");
      walk(schema);
    }
    expect(keys.size).toBeGreaterThan(0);
    expect(keys.has("deckId")).toBe(true);
    expect(keys.has("ticket")).toBe(true);
    for (const k of keys) expect(banned.has(k)).toBe(false);
  });
});

describe("V8 deck and claim callables shipped", () => {
  const shippedNames = ["saveCard", "editDeck", "startClaim", "previewClaim", "claimCards"] as const;
  const exports = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "functions", "exports.json"), "utf8")) as string[];
  test("saveCard, editDeck and the three claim callables are in CALLABLES as the 10.1 pairs, in functions/exports.json and LOOSE_RESPONSES", () => {
    const shipped = Object.keys(contracts.CALLABLES) as string[];
    expect(shipped).toEqual([
      "command",
      "createGame",
      "hostProfile",
      "listGamesByHost",
      "signOutEverywhere",
      "joinGame",
      "lobbyInfo",
      "rejoin",
      "spectate",
      "reissueRejoinLink",
      "deleteGame",
      "saveCard",
      "editDeck",
      "startClaim",
      "previewClaim",
      "claimCards",
    ]);
    expect(contracts.CALLABLES.saveCard.req).toBe(contracts.SaveCardRequestSchema);
    expect(contracts.CALLABLES.saveCard.res).toBe(contracts.SaveCardResponseSchema);
    expect(contracts.CALLABLES.editDeck.req).toBe(contracts.EditDeckRequestSchema);
    expect(contracts.CALLABLES.editDeck.res).toBe(contracts.EditDeckResponseSchema);
    expect(contracts.CALLABLES.startClaim.req).toBe(contracts.StartClaimRequestSchema);
    expect(contracts.CALLABLES.startClaim.res).toBe(contracts.StartClaimResponseSchema);
    expect(contracts.CALLABLES.previewClaim.req).toBe(contracts.PreviewClaimRequestSchema);
    expect(contracts.CALLABLES.previewClaim.res).toBe(contracts.PreviewClaimResponseSchema);
    expect(contracts.CALLABLES.claimCards.req).toBe(contracts.ClaimCardsRequestSchema);
    expect(contracts.CALLABLES.claimCards.res).toBe(contracts.ClaimCardsResponseSchema);
    for (const name of shippedNames) {
      expect([name, shipped.includes(name)]).toEqual([name, true]);
      expect([name, exports.includes(name)]).toEqual([name, true]);
      expect([name, Object.hasOwn(contracts.LOOSE_RESPONSES, name)]).toEqual([name, true]);
    }
  });
});
