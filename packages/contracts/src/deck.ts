// Deck library contracts (LLD 8 sections 2-5; #262 M10 10.1, #265 M10 10.4). Types and schemas only: saveCard and
// editDeck join CALLABLES/functions/exports.json with their shipped callables; the three claim pairs stay standalone
// here until 10.5 (LLD 5 section 10.1).
import { z } from "zod";
import { RejectionSchema } from "./errors";
import { GameIdSchema } from "./ids";
import { MAX_DECK_CARDS, MAX_DECKS, MAX_HELD_CARDS, WIRE_TEXT_MAX } from "./limits";
import { NonNegInt as Int, V } from "./wire";

export const DeckIdSchema = z.string().regex(/^[A-Za-z0-9]{20}$/);
export type DeckId = z.infer<typeof DeckIdSchema>;

/** An opaque claim ticket (LLD 8 section 3.2); bounded at the edge, never logged. */
export const TicketSchema = z.string().min(1).max(WIRE_TEXT_MAX);
export type Ticket = z.infer<typeof TicketSchema>;

/** `hosts/{uid}/decks/{deckId}`: owner-readable, plain text cards, no provenance (D2). */
export interface DeckDoc {
  name: string;
  cards: string[];
  createdAt: number;
  updatedAt: number;
}

/** `games/{gameId}/saves/{uid}`: per seat per game. */
export interface SavesDoc {
  cards: string[];
}

/**
 * A card's identity inside a deck: NFC, trimmed, whitespace collapsed, lower-cased. Deliberately weaker than Moderation's
 * `nameKey` (no leet fold, spaces are kept as one), so near-spellings stay distinct cards (LLD 8 section 2).
 */
export function cardKey(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

const Text = z.string().max(WIRE_TEXT_MAX);
const Cards = z.array(Text);

// saveCard {v, gameId, text, saved} -> {ok:true, sv} | Rejection.
export const SaveCardRequestSchema = z.object({
  ...V,
  gameId: GameIdSchema,
  text: Text,
  saved: z.boolean(),
});
export const SaveCardResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), sv: Int }),
  RejectionSchema,
]);
export type SaveCardRequest = z.infer<typeof SaveCardRequestSchema>;
export type SaveCardResponse = z.infer<typeof SaveCardResponseSchema>;

// editDeck {v, op} -> create {ok:true, deckId, sv}; other ops {ok:true, sv}; or Rejection.
export const DeckOpSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("create"), name: Text }),
  z.strictObject({ type: z.literal("rename"), deckId: DeckIdSchema, name: Text }),
  z.strictObject({ type: z.literal("delete"), deckId: DeckIdSchema }),
  z.strictObject({ type: z.literal("add"), deckId: DeckIdSchema, cards: Cards.max(MAX_DECK_CARDS) }),
  z.strictObject({ type: z.literal("remove"), deckId: DeckIdSchema, card: Text }),
]);
export type DeckOp = z.infer<typeof DeckOpSchema>;
export const EditDeckRequestSchema = z.object({ ...V, op: DeckOpSchema });
export const EditDeckResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), deckId: DeckIdSchema, sv: Int }),
  z.strictObject({ ok: z.literal(true), sv: Int }),
  RejectionSchema,
]);
export type EditDeckRequest = z.infer<typeof EditDeckRequestSchema>;
export type EditDeckResponse = z.infer<typeof EditDeckResponseSchema>;

// startClaim {v, gameId} -> {ok:true, ticket, sv} | Rejection.
export const StartClaimRequestSchema = z.object({ ...V, gameId: GameIdSchema });
export const StartClaimResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), ticket: TicketSchema, sv: Int }),
  RejectionSchema,
]);
export type StartClaimRequest = z.infer<typeof StartClaimRequestSchema>;
export type StartClaimResponse = z.infer<typeof StartClaimResponseSchema>;

// previewClaim {v, ticket} -> {ok:true, cards, sv} | Rejection.
export const PreviewClaimRequestSchema = z.object({ ...V, ticket: TicketSchema });
export const PreviewClaimResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), cards: Cards.max(MAX_HELD_CARDS), sv: Int }),
  RejectionSchema,
]);
export type PreviewClaimRequest = z.infer<typeof PreviewClaimRequestSchema>;
export type PreviewClaimResponse = z.infer<typeof PreviewClaimResponseSchema>;

// claimCards {v, ticket, adds:[{deckId, cards}]} -> {ok:true, sv} | Rejection.
export const ClaimCardsAddSchema = z.object({
  deckId: DeckIdSchema,
  cards: Cards.max(MAX_HELD_CARDS),
});
export const ClaimCardsRequestSchema = z.object({
  ...V,
  ticket: TicketSchema,
  adds: z.array(ClaimCardsAddSchema).max(MAX_DECKS),
});
export const ClaimCardsResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), sv: Int }),
  RejectionSchema,
]);
export type ClaimCardsAdd = z.infer<typeof ClaimCardsAddSchema>;
export type ClaimCardsRequest = z.infer<typeof ClaimCardsRequestSchema>;
export type ClaimCardsResponse = z.infer<typeof ClaimCardsResponseSchema>;
