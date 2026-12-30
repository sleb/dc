// Pure deck and held-card logic (LLD 8 sections 2, 3.1, 4 and 8; #265 M10 10.4), shared with 10.5's claim callables.
// Text validation is checkText(..., "off") (structural only); cards dedupe by cardKey; caps throw the callable's
// rejection while the pure helpers keep the arrays immutable.
import { MAX_DECKS, cardKey } from "@dc/contracts";
import { checkText } from "@dc/engine";
import { reject } from "../api/reject";

/** Cleaned text for a deck name or card, or CONTENT_REJECTED with the check detail (the profanity filter is off). */
export function checkDeckText(text: string, kind: "name" | "card"): string {
  const result = checkText(text, kind, "off");
  if (!result.ok) throw reject("CONTENT_REJECTED", result.reason);
  return result.text;
}

/** The stored card strings of a saves or deck document body; a malformed body reads as empty. */
export function cardsOf(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  const cards = (data as { cards?: unknown }).cards;
  return Array.isArray(cards) ? cards.filter((c): c is string => typeof c === "string") : [];
}

export interface CardsChange {
  cards: string[];
  changed: boolean;
}

/** Add one cleaned card unless its cardKey is already present; the cap rejects INVALID_ARGUMENT. */
export function addCard(cards: readonly string[], text: string, cap: number): CardsChange {
  const key = cardKey(text);
  if (cards.some((c) => cardKey(c) === key)) return { cards: [...cards], changed: false };
  if (cards.length >= cap) throw reject("INVALID_ARGUMENT");
  return { cards: [...cards, text], changed: true };
}

/** Add a list of cleaned cards in order, skipping existing keys and duplicates within the call; the cap is atomic. */
export function addCards(cards: readonly string[], texts: readonly string[], cap: number): CardsChange {
  const next = [...cards];
  const keys = new Set(cards.map(cardKey));
  for (const text of texts) {
    const key = cardKey(text);
    if (keys.has(key)) continue;
    if (next.length >= cap) throw reject("INVALID_ARGUMENT");
    next.push(text);
    keys.add(key);
  }
  return { cards: next, changed: next.length !== cards.length };
}

/** Remove every card matching cardKey; a card that is not held is a no-op. */
export function removeCard(cards: readonly string[], text: string): CardsChange {
  const key = cardKey(text);
  const next = cards.filter((c) => cardKey(c) !== key);
  return { cards: next, changed: next.length !== cards.length };
}

/** Refuse a new deck at MAX_DECKS (the 21st); the 20th still fits. */
export function ensureDeckRoom(count: number): void {
  if (count >= MAX_DECKS) throw reject("INVALID_ARGUMENT");
}
