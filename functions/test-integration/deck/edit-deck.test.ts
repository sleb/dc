import { describe, expect, test } from "bun:test";
import { CONTRACT_V, DeckIdSchema, EditDeckResponseSchema, MAX_DECK_CARDS, MAX_DECKS, TEXT_LIMITS } from "@dc/contracts";
import type { DeckDoc } from "@dc/contracts";
import {
  counter,
  db,
  deckCountDoc,
  deckDoc,
  decksCollection,
  hostSession,
  recordSentinels,
  seedCounter,
} from "./support";
import type { Session } from "./support";

// I2 and I3 (LLD 8 sections 2, 4, 6 and 8, LLD 5 section 10.2; #265 M10 10.4): `editDeck` through the deployed Node
// bundle. Decks live under `hosts/{uid}/decks`, each op is one transaction, and no profile doc is created. Names, cards
// and the dynamically recorded deck id carry sentinels for the log scan.

const edit = async (session: Session, op: Record<string, unknown>) =>
  EditDeckResponseSchema.parse(await session.call("editDeck", { v: CONTRACT_V, op }));

const NOT_FOUND = { ok: false as const, reason: "NOT_FOUND" as const, version: 0, sv: CONTRACT_V };
const INVALID = { ok: false as const, reason: "INVALID_ARGUMENT" as const, version: 0, sv: CONTRACT_V };

const seedDecks = async (uid: string, count: number): Promise<void> => {
  const batch = db.batch();
  for (let i = 0; i < count; i += 1) {
    const id = `seedDeck${String(i).padStart(12, "0")}`;
    batch.set(deckDoc(uid, id), { name: `seeded-${i}`, cards: [], createdAt: 1, updatedAt: 1 });
  }
  await batch.commit();
};

const createDeck = async (session: Session, name: string): Promise<string> => {
  const res = await edit(session, { type: "create", name });
  expect(res).toMatchObject({ ok: true, sv: CONTRACT_V });
  if (!res.ok || !("deckId" in res)) throw new Error("create did not return a deckId");
  expect(DeckIdSchema.safeParse(res.deckId).success).toBe(true);
  await recordSentinels([res.deckId]);
  return res.deckId;
};

describe("I2 editDeck", () => {
  test("create, rename, add, remove and delete; create returns the deckId, other ops do not; cleaned text and cardKey dedupe", async () => {
    const host = await hostSession();
    // Ruling 6: editDeck does not call ensureHostProfile, so the parent profile doc is never created.
    expect((await db.doc(`hosts/${host.uid}`).get()).exists).toBe(false);

    const created = await edit(host, { type: "create", name: "  DECK-SENTINEL-1  " });
    expect(created).toMatchObject({ ok: true, sv: CONTRACT_V });
    if (!created.ok || !("deckId" in created)) throw new Error("create did not return a deckId");
    const deckId = created.deckId;
    expect(DeckIdSchema.safeParse(deckId).success).toBe(true);
    expect(JSON.stringify(created)).not.toContain("DECK-SENTINEL");
    await recordSentinels([deckId]);
    const first = await deckDoc(host.uid, deckId).get();
    const firstData = first.data() as DeckDoc;
    expect(firstData).toEqual({ name: "DECK-SENTINEL-1", cards: [], createdAt: expect.any(Number), updatedAt: expect.any(Number) });
    expect(firstData.createdAt).toBe(firstData.updatedAt);
    expect(Object.keys(firstData).sort()).toEqual(["cards", "createdAt", "name", "updatedAt"]);
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: 1 });
    expect((await db.doc(`hosts/${host.uid}`).get()).exists).toBe(false);

    const renamed = await edit(host, { type: "rename", deckId, name: "  Renamed \t Deck " });
    expect(renamed).toEqual({ ok: true, sv: CONTRACT_V });
    expect(renamed).not.toHaveProperty("deckId");
    const afterRename = (await deckDoc(host.uid, deckId).get()).data() as DeckDoc;
    expect(afterRename).toMatchObject({ name: "Renamed Deck", cards: [], createdAt: firstData.createdAt });
    expect(Object.keys(afterRename).sort()).toEqual(["cards", "createdAt", "name", "updatedAt"]);

    const added = await edit(host, {
      type: "add",
      deckId,
      cards: ["  Card   One ", "Card One", "Cafe\u0301", "Cafe", "CARD-SENTINEL-deck-1"],
    });
    expect(added).toEqual({ ok: true, sv: CONTRACT_V });
    expect(added).not.toHaveProperty("deckId");
    const afterAdd = (await deckDoc(host.uid, deckId).get()).data() as DeckDoc;
    expect(afterAdd.cards).toEqual(["Card One", "Caf\u00e9", "Cafe", "CARD-SENTINEL-deck-1"]);

    // A duplicate cardKey add changes nothing, including the document's update time.
    const dupBefore = await deckDoc(host.uid, deckId).get();
    expect(await edit(host, { type: "add", deckId, cards: ["card one", "CARD-SENTINEL-deck-1"] })).toEqual({ ok: true, sv: CONTRACT_V });
    const dupAfter = await deckDoc(host.uid, deckId).get();
    expect(dupAfter.data()).toEqual(dupBefore.data());
    expect(dupAfter.updateTime?.toMillis()).toBe(dupBefore.updateTime?.toMillis());

    // Remove matches by cardKey (case and whitespace); the near-spelling stays.
    expect(await edit(host, { type: "remove", deckId, card: "  card   one " })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(((await deckDoc(host.uid, deckId).get()).data() as DeckDoc).cards).toEqual(["Caf\u00e9", "Cafe", "CARD-SENTINEL-deck-1"]);
    expect(await edit(host, { type: "remove", deckId, card: "  cafe\u0301 " })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(((await deckDoc(host.uid, deckId).get()).data() as DeckDoc).cards).toEqual(["Cafe", "CARD-SENTINEL-deck-1"]);
    expect(await edit(host, { type: "remove", deckId, card: "CAFE" })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(((await deckDoc(host.uid, deckId).get()).data() as DeckDoc).cards).toEqual(["CARD-SENTINEL-deck-1"]);

    // A duplicate or absent remove changes nothing.
    const removeBefore = await deckDoc(host.uid, deckId).get();
    expect(await edit(host, { type: "remove", deckId, card: "  cafe " })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(await edit(host, { type: "remove", deckId, card: "not there" })).toEqual({ ok: true, sv: CONTRACT_V });
    const removeAfter = await deckDoc(host.uid, deckId).get();
    expect(removeAfter.data()).toEqual(removeBefore.data());
    expect(removeAfter.updateTime?.toMillis()).toBe(removeBefore.updateTime?.toMillis());

    expect(await edit(host, { type: "delete", deckId })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckDoc(host.uid, deckId).get()).exists).toBe(false);
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: 0 });
    expect(await edit(host, { type: "delete", deckId })).toEqual(NOT_FOUND);
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: 0 });
    expect((await db.doc(`hosts/${host.uid}`).get()).exists).toBe(false);
  });

  test("MAX_DECKS and MAX_DECK_CARDS caps answer INVALID_ARGUMENT, including concurrent attempts", async () => {
    // MAX_DECKS: 19 seeded decks, the 20th create succeeds and the 21st rejects without adding a document.
    const host = await hostSession();
    await seedDecks(host.uid, MAX_DECKS - 1);
    const twentieth = await createDeck(host, "DECK-SENTINEL-twentieth");
    expect(DeckIdSchema.safeParse(twentieth).success).toBe(true);
    expect((await decksCollection(host.uid).get()).size).toBe(MAX_DECKS);
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: MAX_DECKS });
    const over = await edit(host, { type: "create", name: "DECK-SENTINEL-over-decks" });
    expect(over).toEqual(INVALID);
    expect(over).not.toHaveProperty("detail");
    expect((await decksCollection(host.uid).get()).size).toBe(MAX_DECKS);

    // Deleting a deck decrements the guard; a new create refills the freed slot, then the cap holds again.
    expect(await edit(host, { type: "delete", deckId: "seedDeck000000000000" })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: MAX_DECKS - 1 });
    await createDeck(host, "DECK-SENTINEL-refill");
    expect((await deckCountDoc(host.uid).get()).data()).toEqual({ count: MAX_DECKS });
    expect(await edit(host, { type: "create", name: "DECK-SENTINEL-refill2" })).toEqual(INVALID);
    expect((await decksCollection(host.uid).get()).size).toBe(MAX_DECKS);

    // A real concurrent-create race below the cap: five creates from 17 decks leave exactly three winners, two
    // INVALID_ARGUMENT, 20 decks and a guard count of 20.
    const racer = await hostSession();
    await seedDecks(racer.uid, MAX_DECKS - 3);
    const outcomes = await Promise.all(Array.from({ length: 5 }, (_, i) => edit(racer, { type: "create", name: `DECK-SENTINEL-race-${i}` })));
    const winners = outcomes.filter((r) => r.ok);
    const losers = outcomes.filter((r) => !r.ok);
    expect(winners).toHaveLength(3);
    expect(losers).toHaveLength(2);
    for (const loser of losers) expect(loser).toMatchObject({ ok: false, reason: "INVALID_ARGUMENT", version: 0 });
    for (const w of winners) if ("deckId" in w) await recordSentinels([w.deckId]);
    expect((await decksCollection(racer.uid).get()).size).toBe(MAX_DECKS);
    expect((await deckCountDoc(racer.uid).get()).data()).toEqual({ count: MAX_DECKS });

    // MAX_DECK_CARDS: a full deck rejects a new card and stays unchanged; duplicates do not count towards the cap.
    const capped = await hostSession();
    const fullDeck = await createDeck(capped, "DECK-SENTINEL-full");
    const cards = Array.from({ length: MAX_DECK_CARDS }, (_, i) => `card-${i}`);
    await deckDoc(capped.uid, fullDeck).set({ name: "DECK-SENTINEL-full", cards, createdAt: 1, updatedAt: 2 });
    const fullBefore = await deckDoc(capped.uid, fullDeck).get();
    const fullOver = await edit(capped, { type: "add", deckId: fullDeck, cards: ["one more"] });
    expect(fullOver).toEqual(INVALID);
    expect(fullOver).not.toHaveProperty("detail");
    const fullAfter = await deckDoc(capped.uid, fullDeck).get();
    expect(fullAfter.data()).toEqual(fullBefore.data());
    expect(fullAfter.updateTime?.toMillis()).toBe(fullBefore.updateTime?.toMillis());
    expect(await edit(capped, { type: "add", deckId: fullDeck, cards: ["card-0"] })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckDoc(capped.uid, fullDeck).get()).updateTime?.toMillis()).toBe(fullBefore.updateTime?.toMillis());

    // An add that would overflow the cap rejects the whole call atomically, and duplicates beside one new card fit.
    const almostDeck = await createDeck(capped, "DECK-SENTINEL-almost");
    await deckDoc(capped.uid, almostDeck).set({ name: "DECK-SENTINEL-almost", cards: cards.slice(0, MAX_DECK_CARDS - 1), createdAt: 1, updatedAt: 2 });
    const almostBefore = await deckDoc(capped.uid, almostDeck).get();
    expect(await edit(capped, { type: "add", deckId: almostDeck, cards: ["new-a", "new-b"] })).toEqual(INVALID);
    const almostAfter = await deckDoc(capped.uid, almostDeck).get();
    expect(almostAfter.data()).toEqual(almostBefore.data());
    expect(almostAfter.updateTime?.toMillis()).toBe(almostBefore.updateTime?.toMillis());
    expect(await edit(capped, { type: "add", deckId: almostDeck, cards: ["card-0", "new-a"] })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(((await deckDoc(capped.uid, almostDeck).get()).data() as DeckDoc).cards).toHaveLength(MAX_DECK_CARDS);

    // Concurrent adds near the cap: one wins, one rejects, the deck holds exactly 500.
    const addRacer = await hostSession();
    const raceDeck = await createDeck(addRacer, "DECK-SENTINEL-add-race");
    await deckDoc(addRacer.uid, raceDeck).set({
      name: "DECK-SENTINEL-add-race",
      cards: cards.slice(0, MAX_DECK_CARDS - 1),
      createdAt: 1,
      updatedAt: 2,
    });
    const addOutcomes = await Promise.all([
      edit(addRacer, { type: "add", deckId: raceDeck, cards: ["race-a"] }),
      edit(addRacer, { type: "add", deckId: raceDeck, cards: ["race-b"] }),
    ]);
    expect(addOutcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(addOutcomes.filter((r) => !r.ok)).toHaveLength(1);
    expect(addOutcomes.find((r) => !r.ok)).toMatchObject({ ok: false, reason: "INVALID_ARGUMENT", version: 0 });
    const racedCards = ((await deckDoc(addRacer.uid, raceDeck).get()).data() as DeckDoc).cards;
    expect(racedCards).toHaveLength(MAX_DECK_CARDS);
    expect(racedCards.filter((c) => c === "race-a" || c === "race-b")).toHaveLength(1);
  });

  test("a missing deck or another account's deck answers NOT_FOUND and the owner's decks are untouched; bad name/card answers CONTENT_REJECTED", async () => {
    const owner = await hostSession();
    const intruder = await hostSession();
    const deckId = await createDeck(owner, "DECK-SENTINEL-owner");
    expect(await edit(owner, { type: "add", deckId, cards: ["CARD-SENTINEL-owner-card"] })).toEqual({ ok: true, sv: CONTRACT_V });
    const ownerBefore = await deckDoc(owner.uid, deckId).get();

    for (const op of [
      { type: "rename", deckId, name: "DECK-SENTINEL-intruder" },
      { type: "delete", deckId },
      { type: "add", deckId, cards: ["CARD-SENTINEL-intruder"] },
      { type: "remove", deckId, card: "CARD-SENTINEL-owner-card" },
    ]) {
      const body = await edit(intruder, op);
      expect(body).toEqual(NOT_FOUND);
      expect(JSON.stringify(body)).not.toContain(deckId);
      expect(JSON.stringify(body)).not.toContain("SENTINEL");
    }
    const ownerAfter = await deckDoc(owner.uid, deckId).get();
    expect(ownerAfter.data()).toEqual(ownerBefore.data());
    expect(ownerAfter.updateTime?.toMillis()).toBe(ownerBefore.updateTime?.toMillis());
    expect((await decksCollection(intruder.uid).get()).size).toBe(0);

    const missing = "z".repeat(20);
    for (const op of [
      { type: "rename", deckId: missing, name: "Renamed" },
      { type: "delete", deckId: missing },
      { type: "add", deckId: missing, cards: ["a card"] },
      { type: "remove", deckId: missing, card: "a card" },
    ]) {
      expect(await edit(owner, op)).toEqual(NOT_FOUND);
    }

    for (const [name, detail] of [
      ["   ", "EMPTY"],
      ["x".repeat(TEXT_LIMITS.name + 1), "TOO_LONG"],
      ["bad\u0007name", "INVALID_CHARS"],
    ] as const) {
      expect(await edit(owner, { type: "create", name })).toEqual({ ok: false, reason: "CONTENT_REJECTED", detail, version: 0, sv: CONTRACT_V });
      expect(await edit(owner, { type: "rename", deckId, name })).toEqual({ ok: false, reason: "CONTENT_REJECTED", detail, version: 0, sv: CONTRACT_V });
    }
    for (const [card, detail] of [
      ["   ", "EMPTY"],
      ["x".repeat(TEXT_LIMITS.card + 1), "TOO_LONG"],
      ["bad\u0007card", "INVALID_CHARS"],
    ] as const) {
      expect(await edit(owner, { type: "add", deckId, cards: ["ok card", card] })).toEqual({
        ok: false, reason: "CONTENT_REJECTED", detail, version: 0, sv: CONTRACT_V,
      });
      expect(await edit(owner, { type: "remove", deckId, card })).toEqual({
        ok: false, reason: "CONTENT_REJECTED", detail, version: 0, sv: CONTRACT_V,
      });
    }
    // The whole add was rejected atomically: no partial "ok card" was written, and no bad create added a deck.
    const finalDeck = await deckDoc(owner.uid, deckId).get();
    expect((finalDeck.data() as DeckDoc).cards).toEqual(["CARD-SENTINEL-owner-card"]);
    expect(finalDeck.updateTime?.toMillis()).toBe(ownerBefore.updateTime?.toMillis());
    expect((await decksCollection(owner.uid).get()).size).toBe(1);

    // Profanity stays off for deck names and cards (the check is structural only).
    const profane = await createDeck(owner, "zorblat deck");
    expect(await edit(owner, { type: "add", deckId: profane, cards: ["zorblat card"] })).toEqual({ ok: true, sv: CONTRACT_V });
    expect(((await deckDoc(owner.uid, profane).get()).data() as DeckDoc).cards).toEqual(["zorblat card"]);
  });

  test("seeded delete without a counter seeds it, and malformed counters and deck bodies are rebuilt", async () => {
    // No counter at all: deleting one of MAX_DECKS seeded decks seeds the counter to MAX_DECKS - 1; create refills and the cap holds.
    const seeded = await hostSession();
    await seedDecks(seeded.uid, MAX_DECKS);
    expect(await edit(seeded, { type: "delete", deckId: "seedDeck000000000000" })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckCountDoc(seeded.uid).get()).data()).toEqual({ count: MAX_DECKS - 1 });
    expect((await decksCollection(seeded.uid).get()).size).toBe(MAX_DECKS - 1);
    await createDeck(seeded, "DECK-SENTINEL-refill3");
    expect((await deckCountDoc(seeded.uid).get()).data()).toEqual({ count: MAX_DECKS });
    expect(await edit(seeded, { type: "create", name: "DECK-SENTINEL-cap2" })).toEqual(INVALID);
    expect((await decksCollection(seeded.uid).get()).size).toBe(MAX_DECKS);

    // Malformed counters: create seeds from the collection; delete seeds from the collection too.
    const malformed = await hostSession();
    await seedDecks(malformed.uid, 2);
    await deckCountDoc(malformed.uid).set({ count: "oops" });
    await createDeck(malformed, "DECK-SENTINEL-badcounter");
    expect((await deckCountDoc(malformed.uid).get()).data()).toEqual({ count: 3 });
    await deckCountDoc(malformed.uid).set({ count: -1 });
    expect(await edit(malformed, { type: "delete", deckId: "seedDeck000000000001" })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckCountDoc(malformed.uid).get()).data()).toEqual({ count: 2 });
    expect((await decksCollection(malformed.uid).get()).size).toBe(2);

    // Malformed deck docs/bodies: non-string entries are dropped, missing/typed fields coerce, and writes are clean.
    const broken = await hostSession();
    await deckDoc(broken.uid, "seedDeck000000000002").set({
      name: 42,
      cards: ["keep", 7, null, { nested: true }, "CARD-SENTINEL-keep"],
      createdAt: "bad",
      updatedAt: null,
    });
    await deckDoc(broken.uid, "seedDeck000000000003").set({ name: "DECK-SENTINEL-badcards", cards: "not-an-array", createdAt: 1, updatedAt: 2 });
    expect(await edit(broken, { type: "add", deckId: "seedDeck000000000002", cards: ["CARD-SENTINEL-added"] })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckDoc(broken.uid, "seedDeck000000000002").get()).data()).toEqual({
      name: "",
      cards: ["keep", "CARD-SENTINEL-keep", "CARD-SENTINEL-added"],
      createdAt: 0,
      updatedAt: expect.any(Number),
    });
    expect(await edit(broken, { type: "add", deckId: "seedDeck000000000003", cards: ["CARD-SENTINEL-added2"] })).toEqual({ ok: true, sv: CONTRACT_V });
    expect((await deckDoc(broken.uid, "seedDeck000000000003").get()).data()).toEqual({
      name: "DECK-SENTINEL-badcards",
      cards: ["CARD-SENTINEL-added2"],
      createdAt: 1,
      updatedAt: expect.any(Number),
    });
  });

  test("deck_uid bucket trips at N+1 with RATE_LIMITED and retryAfterMs > 0", async () => {
    const host = await hostSession();
    await seedCounter("deck_uid", host.uid, 59);
    const first = await edit(host, { type: "create", name: "DECK-SENTINEL-rate-a" });
    expect(first).toMatchObject({ ok: true, sv: CONTRACT_V });
    if (!first.ok || !("deckId" in first)) throw new Error("create did not return a deckId");
    await recordSentinels([first.deckId]);
    const limited = await edit(host, { type: "create", name: "DECK-SENTINEL-rate-b" });
    expect(limited).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0, sv: CONTRACT_V });
    if (limited.ok) throw new Error("unreachable");
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect((limited.retryAfterMs ?? 0) % 1000).toBe(0);
    expect(JSON.stringify(limited)).not.toContain("DECK-SENTINEL");
    expect((await decksCollection(host.uid).get()).size).toBe(1);
    const doc = (await counter("deck_uid", host.uid).get()).data() as { count: number; lockedUntil: number | null };
    expect(doc.count).toBe(60);
    expect(doc.lockedUntil).not.toBeNull();
  });
});
