// The lazy bookmark model (LLD 8 sections 3.1 and 7; 10.6): the owner's saves path and the lenient saves-doc parse.
import { cardKey } from "@dc/contracts";

export const savesPath = (gameId: string, uid: string): string => `games/${gameId}/saves/${uid}`;

/** The saved card keys from a `SavesDoc`, matching server `cardsOf`: a non-array body is empty, an array keeps string entries only. */
export function savedKeys(data: unknown): Set<string> {
  if (typeof data !== "object" || data === null) return new Set();
  const cards = (data as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) return new Set();
  return new Set(cards.filter((card): card is string => typeof card === "string").map(cardKey));
}
