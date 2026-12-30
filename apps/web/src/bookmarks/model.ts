// The lazy bookmark model (LLD 8 sections 3.1 and 7; 10.6): the owner's saves path and the lenient saves-doc parse.
import { cardKey } from "@dc/contracts";

export const savesPath = (gameId: string, uid: string): string => `games/${gameId}/saves/${uid}`;

/** The saved card keys from a `SavesDoc`; an absent or malformed document reads as empty. */
export function savedKeys(data: unknown): Set<string> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return new Set();
  const cards = (data as { cards?: unknown }).cards;
  if (!Array.isArray(cards) || !cards.every((card): card is string => typeof card === "string")) return new Set();
  return new Set(cards.map(cardKey).filter((key) => key !== ""));
}
