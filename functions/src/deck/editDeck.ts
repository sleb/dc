// `editDeck` (LLD 8 section 4, LLD 5 section 3.1; #265 M10 10.4): the five account operations over
// hosts/{uid}/decks. Each call is one transaction; create checks the MAX_DECKS count in that transaction, add and remove
// skip duplicate cardKeys and check MAX_DECK_CARDS atomically. A missing deck (including another account's deck id) is
// NOT_FOUND; bad text is CONTENT_REJECTED; editDeck never calls ensureHostProfile and logs nothing itself.
import { EditDeckRequestSchema, EditDeckResponseSchema, MAX_DECK_CARDS } from "@dc/contracts";
import type { DeckDoc, DeckId, DeckOp, EditDeckRequest, EditDeckResponse, Uid } from "@dc/contracts";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import { reject } from "../api/reject";
import { db } from "../firebase";
import { addCards, cardsOf, checkDeckText, ensureDeckRoom, removeCard } from "./logic";
import { deckPath, decksCollectionPath } from "./refs";

export type EditDeckBody = HandlerBody<EditDeckResponse>;

async function readDeck(tx: Transaction, ref: DocumentReference): Promise<DeckDoc> {
  const snap = await tx.get(ref);
  const data = snap.exists ? (snap.data() as Partial<DeckDoc> | undefined) : undefined;
  if (data === undefined) throw reject("NOT_FOUND");
  return {
    name: typeof data.name === "string" ? data.name : "",
    cards: cardsOf(data),
    createdAt: typeof data.createdAt === "number" ? data.createdAt : 0,
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
  };
}

/** The handler body over one transaction; exported for the 10.4 unit seam and 10.5 reuse. */
export async function editDeckWrite(firestore: Firestore, uid: Uid, op: DeckOp, now: number): Promise<EditDeckBody> {
  switch (op.type) {
    case "create": {
      const name = checkDeckText(op.name, "name");
      const collection = firestore.collection(decksCollectionPath(uid));
      const ref = collection.doc();
      const deckId = ref.id as DeckId;
      return firestore.runTransaction(async (tx) => {
        const existing = await tx.get(collection);
        ensureDeckRoom(existing.size);
        tx.set(ref, { name, cards: [], createdAt: now, updatedAt: now } satisfies DeckDoc);
        return { ok: true as const, deckId };
      });
    }
    case "rename": {
      const name = checkDeckText(op.name, "name");
      const ref = firestore.doc(deckPath(uid, op.deckId));
      return firestore.runTransaction(async (tx) => {
        const deck = await readDeck(tx, ref);
        if (deck.name !== name) tx.set(ref, { name, cards: deck.cards, createdAt: deck.createdAt, updatedAt: now } satisfies DeckDoc);
        return { ok: true as const };
      });
    }
    case "delete": {
      const ref = firestore.doc(deckPath(uid, op.deckId));
      return firestore.runTransaction(async (tx) => {
        await readDeck(tx, ref);
        tx.delete(ref);
        return { ok: true as const };
      });
    }
    case "add": {
      const texts = op.cards.map((card) => checkDeckText(card, "card"));
      const ref = firestore.doc(deckPath(uid, op.deckId));
      return firestore.runTransaction(async (tx) => {
        const deck = await readDeck(tx, ref);
        const change = addCards(deck.cards, texts, MAX_DECK_CARDS);
        if (change.changed) tx.set(ref, { name: deck.name, cards: change.cards, createdAt: deck.createdAt, updatedAt: now } satisfies DeckDoc);
        return { ok: true as const };
      });
    }
    case "remove": {
      const card = checkDeckText(op.card, "card");
      const ref = firestore.doc(deckPath(uid, op.deckId));
      return firestore.runTransaction(async (tx) => {
        const deck = await readDeck(tx, ref);
        const change = removeCard(deck.cards, card);
        if (change.changed) tx.set(ref, { name: deck.name, cards: change.cards, createdAt: deck.createdAt, updatedAt: now } satisfies DeckDoc);
        return { ok: true as const };
      });
    }
  }
}

/** Step 4's bucket (LLD 8 section 8): one per-minute counter per account uid. */
export const editDeckLimits: LimitFn<EditDeckRequest> = ({ uid }) => [bucket("deck_uid", uid)];

export const editDeck = defineCallable({
  name: "editDeck",
  input: EditDeckRequestSchema,
  output: EditDeckResponseSchema,
  allow: ["host"],
  limits: editDeckLimits,
  runtime: RT.host,
  handler: async ({ input, principal, deps }): Promise<EditDeckBody> => {
    if (principal.kind !== "host") throw reject("NOT_AUTHORIZED");
    return editDeckWrite(db(), principal.uid, input.op, deps.clock());
  },
});
