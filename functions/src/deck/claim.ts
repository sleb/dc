// Claim callables and their shared pure helpers (LLD 8 sections 2, 3.2 and 8, LLD 5 section 3.1; #266 M10 10.5). A
// one-time ticket is 16 random bytes base64url; only lower-case hex SHA-256 of the ticket is stored, at
// claims/{hash}, with `{gameId, uid, expiresAt, claimedBy}` and never logged. The ticket is never stored or echoed.
import { createHash, randomBytes } from "node:crypto";
import {
  GameIdSchema,
  PreviewClaimRequestSchema,
  PreviewClaimResponseSchema,
  StartClaimRequestSchema,
  StartClaimResponseSchema,
  cardKey,
} from "@dc/contracts";
import type { GameId, PreviewClaimRequest, PreviewClaimResponse, StartClaimRequest, StartClaimResponse, Uid } from "@dc/contracts";
import { Timestamp } from "firebase-admin/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import type { Principal } from "../api/principal";
import { reject } from "../api/reject";
import { db } from "../firebase";
import { isDeleting } from "../store/predicates";
import { gamePath } from "../store/refs";
import type { ClaimDoc, GameDoc } from "../store/types";
import { cardsOf } from "./logic";
import { claimPath, savesPath } from "./refs";

export const CLAIM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TICKET_BYTES = 16;

/** A new claim ticket: 16 random bytes as unprefixed base64url (22 chars). */
export function newTicket(): string {
  return randomBytes(TICKET_BYTES).toString("base64url");
}

/** The claim document id: lower-case hex SHA-256 of the ticket, unsalted and with no domain separator. */
export function ticketHash(ticket: string): string {
  return createHash("sha256").update(ticket, "utf8").digest("hex");
}

export interface ParsedClaim {
  gameId: GameId;
  uid: Uid;
  expiresAt: Timestamp;
  claimedBy: Uid | null;
}

/** Parse a stored claim doc, failing closed (null) on any malformed or missing field. */
export function parseClaimDoc(data: unknown): ParsedClaim | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const gameId = GameIdSchema.safeParse(o.gameId);
  if (!gameId.success) return null;
  if (typeof o.uid !== "string" || o.uid.length === 0) return null;
  const expiresAt = o.expiresAt;
  if (expiresAt === null || typeof expiresAt !== "object" || typeof (expiresAt as { toMillis?: unknown }).toMillis !== "function") {
    return null;
  }
  let expiresAtMs: unknown;
  try {
    expiresAtMs = (expiresAt as { toMillis(): unknown }).toMillis();
  } catch {
    return null;
  }
  if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs)) return null;
  const claimedBy = o.claimedBy;
  if (!(claimedBy === null || (typeof claimedBy === "string" && claimedBy.length > 0))) return null;
  return { gameId: gameId.data, uid: o.uid, expiresAt: expiresAt as Timestamp, claimedBy };
}

/** Expiry fails closed: at or past `expiresAt` the ticket is unknown. */
export function isExpired(claim: ParsedClaim, now: number): boolean {
  return now >= claim.expiresAt.toMillis();
}

/** Map requested texts to the stored held texts by cardKey; any unheld text rejects the whole call INVALID_ARGUMENT. */
export function resolveHeldTexts(held: readonly string[], requested: readonly string[]): string[] {
  const heldByKey = new Map<string, string>();
  for (const text of held) {
    const key = cardKey(text);
    if (!heldByKey.has(key)) heldByKey.set(key, text);
  }
  return requested.map((text) => {
    const matched = heldByKey.get(cardKey(text));
    if (matched === undefined) throw reject("INVALID_ARGUMENT");
    return matched;
  });
}

export interface PlannedClaim {
  textsByDeck: Map<string, string[]>;
  claimedKeys: Set<string>;
}

/** Resolve every add against the held list and group its stored texts by deck in add order; duplicate deckIds accumulate. */
export function planClaimAdds(
  held: readonly string[],
  adds: readonly { deckId: string; cards: readonly string[] }[],
): PlannedClaim {
  const textsByDeck = new Map<string, string[]>();
  const claimedKeys = new Set<string>();
  for (const add of adds) {
    const texts = resolveHeldTexts(held, add.cards);
    const existing = textsByDeck.get(add.deckId);
    if (existing === undefined) textsByDeck.set(add.deckId, [...texts]);
    else existing.push(...texts);
    for (const text of texts) claimedKeys.add(cardKey(text));
  }
  return { textsByDeck, claimedKeys };
}

export type StartClaimBody = HandlerBody<StartClaimResponse>;

/** startClaim over the game read: host of the game or any live seat, any non-deleting phase, no saves read. */
export async function startClaimWrite(
  firestore: Firestore,
  principal: Principal,
  input: StartClaimRequest,
  now: number,
): Promise<StartClaimBody> {
  if (principal.kind !== "seat" && principal.kind !== "host") throw reject("NOT_AUTHORIZED");
  const gameSnap = await firestore.doc(gamePath(input.gameId)).get();
  const game = gameSnap.exists ? (gameSnap.data() as GameDoc | undefined) : undefined;
  if (game === undefined || isDeleting(game)) throw reject("NOT_FOUND");
  if (principal.kind === "host" && game.hostId !== principal.uid) throw reject("NOT_AUTHORIZED");
  const ticket = newTicket();
  const expiresAt = Timestamp.fromMillis(now + CLAIM_TTL_MS);
  await firestore.doc(claimPath(ticketHash(ticket))).set({
    gameId: input.gameId,
    uid: principal.uid,
    expiresAt,
    claimedBy: null,
  } satisfies ClaimDoc);
  return { ok: true as const, ticket };
}

/** Step 4's bucket (LLD 8 section 8): one shared hourly counter per uid across the three claim callables. */
export const startClaimLimits: LimitFn<StartClaimRequest> = ({ uid }) => [bucket("claim_uid", uid)];

export const startClaim = defineCallable({
  name: "startClaim",
  input: StartClaimRequestSchema,
  output: StartClaimResponseSchema,
  allow: ["seat", "host"],
  gameIdOf: (input) => input.gameId,
  limits: startClaimLimits,
  runtime: RT.host,
  handler: async ({ input, principal, deps }): Promise<StartClaimBody> =>
    startClaimWrite(db(), principal, input, deps.clock()),
});

export type PreviewClaimBody = HandlerBody<PreviewClaimResponse>;

/**
 * previewClaim: unknown/expired/malformed tickets, missing/deleting games and another account's claimed ticket are one
 * NOT_FOUND; a same-account claimed ticket still succeeds with the current live held list.
 */
export async function previewClaimWrite(
  firestore: Firestore,
  uid: Uid,
  input: PreviewClaimRequest,
  now: number,
): Promise<PreviewClaimBody> {
  const claimSnap = await firestore.doc(claimPath(ticketHash(input.ticket))).get();
  const claim = claimSnap.exists ? parseClaimDoc(claimSnap.data()) : null;
  if (claim === null || isExpired(claim, now)) throw reject("NOT_FOUND");
  const gameSnap = await firestore.doc(gamePath(claim.gameId)).get();
  const game = gameSnap.exists ? gameSnap.data() : undefined;
  if (game === undefined || isDeleting(game)) throw reject("NOT_FOUND");
  if (claim.claimedBy !== null && claim.claimedBy !== uid) throw reject("NOT_FOUND");
  const savesSnap = await firestore.doc(savesPath(claim.gameId, claim.uid)).get();
  return { ok: true as const, cards: cardsOf(savesSnap.exists ? savesSnap.data() : undefined) };
}

export const previewClaimLimits: LimitFn<PreviewClaimRequest> = ({ uid }) => [bucket("claim_uid", uid)];

export const previewClaim = defineCallable({
  name: "previewClaim",
  input: PreviewClaimRequestSchema,
  output: PreviewClaimResponseSchema,
  allow: ["host"],
  limits: previewClaimLimits,
  runtime: RT.host,
  handler: async ({ input, principal, deps }): Promise<PreviewClaimBody> => {
    if (principal.kind !== "host") throw reject("NOT_AUTHORIZED");
    return previewClaimWrite(db(), principal.uid, input, deps.clock());
  },
});
