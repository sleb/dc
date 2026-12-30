import { describe, expect, test } from "bun:test";
import { MAX_DECK_CARDS, MAX_DECKS, MAX_HELD_CARDS, TEXT_LIMITS } from "@dc/contracts";
import { RejectionError } from "../api/reject";
import { addCard, addCards, cardsOf, checkDeckText, ensureDeckRoom, removeCard } from "./logic";
import { deckCountPath, deckPath, decksCollectionPath, savesPath } from "./refs";

// U1 (LLD 8 sections 2, 3.1, 4 and 8; #265 M10 10.4): the pure deck logic shared by saveCard, editDeck and 10.5's claim
// callables: path helpers, cleaned text through checkText(..., "off"), cardKey dedupe, caps and no-op changes.

const rejection = (fn: () => unknown): RejectionError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RejectionError) return e;
    throw e;
  }
  throw new Error("expected a RejectionError");
};
const cards = (n: number): string[] => Array.from({ length: n }, (_, i) => `card-${i}`);

describe("U1 deck paths", () => {
  test("saves and decks have one path builder each", () => {
    expect(savesPath("g".repeat(20), "uid-1")).toBe(`games/${"g".repeat(20)}/saves/uid-1`);
    expect(decksCollectionPath("uid-1")).toBe("hosts/uid-1/decks");
    expect(deckPath("uid-1", "a".repeat(20))).toBe(`hosts/uid-1/decks/${"a".repeat(20)}`);
    expect(deckCountPath("uid-1")).toBe("hosts/uid-1/deckMeta/count");
  });
});

describe("U1 cardsOf", () => {
  test("malformed saves and deck bodies read as empty or keep only string cards", () => {
    for (const body of [undefined, null, 42, "cards", true, [], {}, { cards: "not-an-array" }, { cards: {} }, { cards: [1, null, {}, []] }]) {
      expect(cardsOf(body)).toEqual([]);
    }
    expect(cardsOf({ cards: ["keep", 1, null, "two", { text: "x" }, ["nested"]] })).toEqual(["keep", "two"]);
    expect(cardsOf({ cards: [] })).toEqual([]);
  });
});

describe("U1 checkDeckText", () => {
  test("cleans through checkText(..., 'off') and leaves the profanity filter off", () => {
    expect(checkDeckText("  The   Dolphin\tJoke \n ", "card")).toBe("The Dolphin Joke");
    expect(checkDeckText("Cafe\u0301", "card")).toBe("Caf\u00e9");
    expect(checkDeckText("  Whose   Deck  ", "name")).toBe("Whose Deck");
    expect(checkDeckText("  zorblat   card ", "card")).toBe("zorblat card");
    expect(checkDeckText("  zorblat  ", "name")).toBe("zorblat");
  });

  test("empty, over-long and invalid-character texts reject CONTENT_REJECTED with the check reason and version 0", () => {
    for (const [text, kind, detail] of [
      ["   ", "card", "EMPTY"],
      ["x".repeat(TEXT_LIMITS.card + 1), "card", "TOO_LONG"],
      ["x".repeat(TEXT_LIMITS.name + 1), "name", "TOO_LONG"],
      ["bad\u0007card", "card", "INVALID_CHARS"],
      ["bad\u200bcard", "card", "INVALID_CHARS"],
    ] as const) {
      const e = rejection(() => checkDeckText(text, kind));
      expect([e.reason, e.detail, e.version]).toEqual(["CONTENT_REJECTED", detail, 0]);
    }
    // The edge bound is looser than the semantic limit; 80 code points pass for a card, 81 fail.
    expect(checkDeckText("x".repeat(TEXT_LIMITS.card), "card")).toHaveLength(TEXT_LIMITS.card);
  });
});

describe("U1 addCard, addCards and removeCard", () => {
  test("addCard dedupes by cardKey, keeps near-spellings distinct and does not mutate its input", () => {
    const before = ["Caf\u00e9"];
    const dup = addCard(before, "CAF\u00c9", MAX_HELD_CARDS);
    expect(dup.changed).toBe(false);
    expect(dup.cards).toEqual(before);
    const near = addCard(before, "Cafe", MAX_HELD_CARDS);
    expect(near).toEqual({ cards: ["Caf\u00e9", "Cafe"], changed: true });
    expect(before).toEqual(["Caf\u00e9"]);
  });

  test("addCard enforces the cap at MAX_HELD_CARDS and still allows an existing card at the cap", () => {
    const full = cards(MAX_HELD_CARDS);
    const e = rejection(() => addCard(full, "one more", MAX_HELD_CARDS));
    expect([e.reason, e.version]).toEqual(["INVALID_ARGUMENT", 0]);
    expect(addCard(full, "card-0", MAX_HELD_CARDS).changed).toBe(false);
    const almost = cards(MAX_HELD_CARDS - 1);
    expect(addCard(almost, "one more", MAX_HELD_CARDS).cards).toHaveLength(MAX_HELD_CARDS);
  });

  test("addCards skips duplicates within the call and against the deck, keeps near-spellings distinct", () => {
    const out = addCards(["One"], ["One", "Two", "two", "Caf\u00e9", "Cafe"], MAX_DECK_CARDS);
    expect(out).toEqual({ cards: ["One", "Two", "Caf\u00e9", "Cafe"], changed: true });
    expect(addCards(["One"], ["one", "ONE"], MAX_DECK_CARDS)).toEqual({ cards: ["One"], changed: false });
  });

  test("addCards enforces the cap at MAX_DECK_CARDS atomically", () => {
    const full = cards(MAX_DECK_CARDS);
    const e = rejection(() => addCards(full, ["new"], MAX_DECK_CARDS));
    expect([e.reason, e.version]).toEqual(["INVALID_ARGUMENT", 0]);
    expect(addCards(full, ["card-0"], MAX_DECK_CARDS).changed).toBe(false);
    const almost = cards(MAX_DECK_CARDS - 1);
    const over = rejection(() => addCards(almost, ["a", "b"], MAX_DECK_CARDS));
    expect(over.reason).toBe("INVALID_ARGUMENT");
    expect(almost).toHaveLength(MAX_DECK_CARDS - 1);
    // Duplicates do not count towards the cap, so one new card still fits beside them.
    const fits = addCards(almost, ["card-0", "new"], MAX_DECK_CARDS);
    expect(fits.changed).toBe(true);
    expect(fits.cards).toHaveLength(MAX_DECK_CARDS);
  });

  test("removeCard matches by cardKey, keeps near-spellings, and reports a missing card as a no-op", () => {
    const before = ["One", "Caf\u00e9", "Cafe"];
    expect(removeCard(before, "ONE")).toEqual({ cards: ["Caf\u00e9", "Cafe"], changed: true });
    expect(removeCard(before, "Cafe")).toEqual({ cards: ["One", "Caf\u00e9"], changed: true });
    expect(removeCard(["Caf\u00e9"], "Cafe")).toEqual({ cards: ["Caf\u00e9"], changed: false });
    expect(removeCard(["One"], "missing")).toEqual({ cards: ["One"], changed: false });
    expect(before).toEqual(["One", "Caf\u00e9", "Cafe"]);
  });
});

describe("U1 ensureDeckRoom", () => {
  test("allows the 20th deck and refuses the 21st with INVALID_ARGUMENT version 0", () => {
    expect(() => ensureDeckRoom(MAX_DECKS - 1)).not.toThrow();
    for (const count of [MAX_DECKS, MAX_DECKS + 1]) {
      const e = rejection(() => ensureDeckRoom(count));
      expect([e.reason, e.version]).toEqual(["INVALID_ARGUMENT", 0]);
    }
  });
});
