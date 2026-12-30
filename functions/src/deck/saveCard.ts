// `saveCard` (LLD 8 section 3.1, LLD 5 section 3.1; #265 M10 10.4): hold or release one card in
// games/{gameId}/saves/{uid}, matched by cardKey, in any phase. One transaction reads the game (missing or deleting is
// NOT_FOUND), checks a host principal's live seat, cleans the text and writes only the saves doc. It never changes the
// aggregate, version, events or views, and logs nothing beyond the wrapper's typed api.done line.
import { MAX_HELD_CARDS, SaveCardRequestSchema, SaveCardResponseSchema } from "@dc/contracts";
import type { SavesDoc, SaveCardRequest, SaveCardResponse } from "@dc/contracts";
import { isSeatedStatus } from "@dc/engine";
import type { PlayerStatus } from "@dc/engine";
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
import type { GameDoc } from "../store/types";
import { addCard, cardsOf, checkDeckText, removeCard } from "./logic";
import { savesPath } from "./refs";

export type SaveCardBody = HandlerBody<SaveCardResponse>;

/** A host's live seat: a raw player entry with its uid and the Engine's seated status; malformed entries are skipped (fail closed). */
function hostSeatLive(players: unknown, uid: string): boolean {
  return (
    Array.isArray(players) &&
    players.some((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
      const player = entry as { uid?: unknown; status?: unknown };
      return player.uid === uid && typeof player.status === "string" && isSeatedStatus(player.status as PlayerStatus);
    })
  );
}

/** The handler body over one transaction; exported so 10.5's suites and tests can compose it. */
export async function saveCardWrite(firestore: Firestore, principal: Principal, input: SaveCardRequest): Promise<SaveCardBody> {
  if (principal.kind !== "seat" && principal.kind !== "host") throw reject("NOT_AUTHORIZED");
  return firestore.runTransaction(async (tx) => {
    const gameRef = firestore.doc(gamePath(input.gameId));
    const gameSnap = await tx.get(gameRef);
    const game = gameSnap.exists ? (gameSnap.data() as GameDoc | undefined) : undefined;
    if (game === undefined || isDeleting(game)) throw reject("NOT_FOUND");
    // The host principal has no seats doc; its live seat is the game's seated player entry with its uid.
    if (principal.kind === "host" && !hostSeatLive(game.players, principal.uid)) throw reject("NOT_AUTHORIZED");
    const text = checkDeckText(input.text, "card");
    const savesRef = firestore.doc(savesPath(input.gameId, principal.uid));
    const savesSnap = await tx.get(savesRef);
    const cards = cardsOf(savesSnap.exists ? savesSnap.data() : undefined);
    const change = input.saved ? addCard(cards, text, MAX_HELD_CARDS) : removeCard(cards, text);
    if (change.changed) tx.set(savesRef, { cards: change.cards } satisfies SavesDoc);
    return { ok: true as const };
  });
}

/** Step 4's bucket (LLD 8 section 8): one per-minute counter per uid. */
export const saveCardLimits: LimitFn<SaveCardRequest> = ({ uid }) => [bucket("save_uid", uid)];

export const saveCard = defineCallable({
  name: "saveCard",
  input: SaveCardRequestSchema,
  output: SaveCardResponseSchema,
  allow: ["seat", "host"],
  gameIdOf: (input) => input.gameId,
  limits: saveCardLimits,
  runtime: RT.host,
  handler: async ({ input, principal }): Promise<SaveCardBody> => saveCardWrite(db(), principal, input),
});
