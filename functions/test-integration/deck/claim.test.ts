import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import {
  ClaimCardsResponseSchema,
  CONTRACT_V,
  DeckIdSchema,
  EditDeckResponseSchema,
  MAX_DECK_CARDS,
  PreviewClaimResponseSchema,
  SaveCardResponseSchema,
  StartClaimResponseSchema,
} from "@dc/contracts";
import { errorOf, guestClient, spectatorSession } from "../host/support";
import {
  counter,
  db,
  deckDoc,
  gameDoc,
  hostSession,
  recordSentinels,
  savesDoc,
  seedCounter,
  seedGame,
} from "./support";
import type { Session } from "./support";

// I1 and I2 (LLD 8 sections 2, 3.2, 6 and 8, LLD 5 section 10.2; #266 M10 10.5): the three claim callables through
// the deployed Node bundle. A seat or host starts a claim; a second signed-in account previews the live held list and
// claims chosen cards into its decks; unknown, expired, malformed, deleted and other-account tickets are one
// byte-identical NOT_FOUND. Card texts, deck names, deck ids and the dynamic tickets carry sentinels for the log scan.

const OK = { ok: true as const, sv: CONTRACT_V };
const NOT_FOUND = { ok: false as const, reason: "NOT_FOUND" as const, version: 0, sv: CONTRACT_V };
const INVALID = { ok: false as const, reason: "INVALID_ARGUMENT" as const, version: 0, sv: CONTRACT_V };
const NOT_AUTHORIZED = { ok: false as const, reason: "NOT_AUTHORIZED" as const, version: 0, sv: CONTRACT_V };
const HOUR_MS = 60 * 60 * 1000;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISSING_DECK = "z".repeat(20);
const claimId = (ticket: string): string => createHash("sha256").update(ticket, "utf8").digest("hex");
const claimDoc = (ticket: string) => db.doc(`claims/${claimId(ticket)}`);
const deckPathOf = (uid: string, deckId: string) => `hosts/${uid}/decks/${deckId}`;

interface ClaimData {
  gameId: string;
  uid: string;
  expiresAt: Timestamp;
  claimedBy: string | null;
}

const startRaw = async (session: Session, gameId: string) =>
  StartClaimResponseSchema.parse(await session.call("startClaim", { v: CONTRACT_V, gameId }));
const startOk = async (session: Session, gameId: string): Promise<string> => {
  const res = await startRaw(session, gameId);
  if (!res.ok) throw new Error(`startClaim was refused: ${res.reason}`);
  expect(res.ticket).toMatch(/^[A-Za-z0-9_-]{22}$/);
  await recordSentinels([res.ticket]);
  return res.ticket;
};
const preview = async (session: Session, ticket: string) =>
  PreviewClaimResponseSchema.parse(await session.call("previewClaim", { v: CONTRACT_V, ticket }));
const claim = async (session: Session, ticket: string, adds: { deckId: string; cards: string[] }[]) =>
  ClaimCardsResponseSchema.parse(await session.call("claimCards", { v: CONTRACT_V, ticket, adds }));
const save = async (session: Session, gameId: string, text: string) =>
  SaveCardResponseSchema.parse(await session.call("saveCard", { v: CONTRACT_V, gameId, text, saved: true }));
const edit = async (session: Session, op: Record<string, unknown>) =>
  EditDeckResponseSchema.parse(await session.call("editDeck", { v: CONTRACT_V, op }));
const createDeck = async (session: Session, name: string): Promise<string> => {
  const res = await edit(session, { type: "create", name });
  if (!res.ok || !("deckId" in res)) throw new Error("createDeck did not return a deckId");
  expect(DeckIdSchema.safeParse(res.deckId).success).toBe(true);
  await recordSentinels([res.deckId]);
  return res.deckId;
};

const snapshotRef = async (path: string) => {
  const snap = await db.doc(path).get();
  return { data: snap.data(), update: snap.updateTime?.toMillis() };
};
const snapshotGameSideEffects = async (gameId: string) => {
  const game = await gameDoc(gameId).get();
  const views = (await db.collection(`games/${gameId}/views`).get()).docs
    .map((d) => ({ id: d.id, data: d.data(), update: d.updateTime?.toMillis() }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const events = await db.collection(`games/${gameId}/events`).get();
  return { game: game.data(), gameUpdate: game.updateTime?.toMillis(), views, events: events.size };
};

describe("I1 claim callables", () => {
  test("two-identity flow: seat saves, startClaim, second account previews incl. post-ticket saves, claimCards moves chosen cards and is a no-op on repeat", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 2);
    const seatA = g.seats[0];
    const seatB = g.seats[1];
    if (seatA === undefined || seatB === undefined) throw new Error("expected two seats");
    const claimant = await hostSession();

    await savesDoc(g.gameId, seatB.uid).set({ cards: ["CARD-SENTINEL-other-seat"] });
    for (const text of ["  CARD-SENTINEL-flow-1 ", "CARD-SENTINEL-flow-2", "CARD-SENTINEL-flow-3"]) {
      expect(await save(seatA.session, g.gameId, text)).toEqual(OK);
    }
    const deckA = await createDeck(claimant, "DECK-SENTINEL-flow");
    const deckB = await createDeck(claimant, "DECK-SENTINEL-untouched");
    const deckABefore = await deckDoc(claimant.uid, deckA).get();
    const deckBBefore = await deckDoc(claimant.uid, deckB).get();
    const seatBBefore = await savesDoc(g.gameId, seatB.uid).get();
    const sideBefore = await snapshotGameSideEffects(g.gameId);
    const claimsBefore = new Set((await db.collection("claims").get()).docs.map((d) => d.id));
    const tBefore = Date.now();
    const ticket = await startOk(seatA.session, g.gameId);
    const tAfter = Date.now();

    const hash = claimId(ticket);
    const newClaims = (await db.collection("claims").get()).docs.map((d) => d.id).filter((id) => !claimsBefore.has(id));
    expect(newClaims).toEqual([hash]);
    const claimSnap = await claimDoc(ticket).get();
    expect(claimSnap.exists).toBe(true);
    const claimData = claimSnap.data() as ClaimData;
    expect(Object.keys(claimData).sort()).toEqual(["claimedBy", "expiresAt", "gameId", "uid"]);
    expect(claimData.gameId).toBe(g.gameId);
    expect(claimData.uid).toBe(seatA.uid);
    expect(claimData.claimedBy).toBeNull();
    expect(claimData.expiresAt).toBeInstanceOf(Timestamp);
    expect(claimData.expiresAt.toMillis()).toBeGreaterThanOrEqual(tBefore + TTL_MS);
    expect(claimData.expiresAt.toMillis()).toBeLessThanOrEqual(tAfter + TTL_MS);
    expect(JSON.stringify(claimData)).not.toContain(ticket);

    expect(await preview(claimant, ticket)).toEqual({
      ok: true,
      cards: ["CARD-SENTINEL-flow-1", "CARD-SENTINEL-flow-2", "CARD-SENTINEL-flow-3"],
      sv: CONTRACT_V,
    });
    expect(await save(seatA.session, g.gameId, "CARD-SENTINEL-post-ticket")).toEqual(OK);
    expect(await preview(claimant, ticket)).toEqual({
      ok: true,
      cards: ["CARD-SENTINEL-flow-1", "CARD-SENTINEL-flow-2", "CARD-SENTINEL-flow-3", "CARD-SENTINEL-post-ticket"],
      sv: CONTRACT_V,
    });

    // cardKey matching stores the held cleaned text; the un-chosen saved texts stay.
    expect(
      await claim(claimant, ticket, [{ deckId: deckA, cards: ["  card-sentinel-flow-1 ", "CARD-SENTINEL-FLOW-3"] }]),
    ).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({
      cards: ["CARD-SENTINEL-flow-2", "CARD-SENTINEL-post-ticket"],
    });
    const seatBAfter = await savesDoc(g.gameId, seatB.uid).get();
    expect(seatBAfter.data()).toEqual(seatBBefore.data());
    expect(seatBAfter.updateTime?.toMillis()).toBe(seatBBefore.updateTime?.toMillis());

    const deckABeforeData = deckABefore.data() as { name: string; cards: string[]; createdAt: number; updatedAt: number };
    const deckAData = (await deckDoc(claimant.uid, deckA).get()).data() as { name: string; cards: string[]; createdAt: number; updatedAt: number };
    expect(Object.keys(deckAData).sort()).toEqual(["cards", "createdAt", "name", "updatedAt"]);
    expect(deckAData.name).toBe("DECK-SENTINEL-flow");
    expect(deckAData.createdAt).toBe(deckABeforeData.createdAt);
    expect(deckAData.cards).toEqual(["CARD-SENTINEL-flow-1", "CARD-SENTINEL-flow-3"]);
    expect(deckAData.updatedAt).toBeGreaterThanOrEqual(deckABeforeData.updatedAt);
    const deckBAfter = await deckDoc(claimant.uid, deckB).get();
    expect(deckBAfter.data()).toEqual(deckBBefore.data());
    expect(deckBAfter.updateTime?.toMillis()).toBe(deckBBefore.updateTime?.toMillis());

    const claimedData = (await claimDoc(ticket).get()).data() as ClaimData;
    expect(Object.keys(claimedData).sort()).toEqual(["claimedBy", "expiresAt", "gameId", "uid"]);
    expect(claimedData.claimedBy).toBe(claimant.uid);
    expect(claimedData.expiresAt.toMillis()).toBe(claimData.expiresAt.toMillis());
    expect(await snapshotGameSideEffects(g.gameId)).toEqual(sideBefore);

    // A same-account repeat succeeds with no writes and ignores `adds` (even an unheld card and a missing deck).
    const claimBeforeRepeat = await snapshotRef(`claims/${hash}`);
    const savesBeforeRepeat = await snapshotRef(`games/${g.gameId}/saves/${seatA.uid}`);
    const deckBeforeRepeat = await snapshotRef(deckPathOf(claimant.uid, deckA));
    expect(
      await claim(claimant, ticket, [
        { deckId: deckA, cards: ["CARD-SENTINEL-unheld-repeat"] },
        { deckId: MISSING_DECK, cards: [] },
      ]),
    ).toEqual(OK);
    expect(await snapshotRef(`claims/${hash}`)).toEqual(claimBeforeRepeat);
    expect(await snapshotRef(`games/${g.gameId}/saves/${seatA.uid}`)).toEqual(savesBeforeRepeat);
    expect(await snapshotRef(deckPathOf(claimant.uid, deckA))).toEqual(deckBeforeRepeat);

    // Same-account preview succeeds with the current live held list.
    expect(await preview(claimant, ticket)).toEqual({
      ok: true,
      cards: ["CARD-SENTINEL-flow-2", "CARD-SENTINEL-post-ticket"],
      sv: CONTRACT_V,
    });
  });

  test("startClaim: seat and host rules, any non-deleting phase, no live seat or saves needed, missing/deleting game and refusals", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const intruder = await hostSession();
    const otherGame = await seedGame(owner.uid, 0);
    const spectator = await spectatorSession();

    for (const phase of ["LOBBY", "WRITING", "PLAYING", "FINISHED", "ENDED"] as const) {
      await gameDoc(g.gameId).update({ phase });
      const ticket = await startOk(owner, g.gameId);
      const data = (await claimDoc(ticket).get()).data() as ClaimData;
      expect(data.uid).toBe(owner.uid);
      expect(data.gameId).toBe(g.gameId);
      expect(data.claimedBy).toBeNull();
    }
    await gameDoc(g.gameId).update({ phase: "FINISHED" });
    const seatTicket = await startOk(seat.session, g.gameId);
    expect(((await claimDoc(seatTicket).get()).data() as ClaimData).uid).toBe(seat.uid);

    // The host does not need a live seat or held cards: mark its player entry left and keep no saves doc.
    const players = ((await gameDoc(g.gameId).get()).data() as { players: { uid: string; status: string }[] }).players;
    await gameDoc(g.gameId).update({ players: players.map((p) => (p.uid === owner.uid ? { ...p, status: "left" } : p)) });
    expect((await savesDoc(g.gameId, owner.uid).get()).exists).toBe(false);
    await startOk(owner, g.gameId);
    const claimsBeforeRefusals = new Set((await db.collection("claims").get()).docs.map((d) => d.id));

    expect(await startRaw(owner, MISSING_DECK)).toEqual(NOT_FOUND);
    await gameDoc(g.gameId).update({ "store.deleting": { at: Date.now(), by: owner.uid } });
    expect(await startRaw(owner, g.gameId)).toEqual(NOT_FOUND);
    expect(await startRaw(seat.session, g.gameId)).toEqual(NOT_FOUND);
    await gameDoc(g.gameId).update({ "store.deleting": null });

    expect(await startRaw(intruder, g.gameId)).toEqual(NOT_AUTHORIZED);
    expect(await startRaw(seat.session, otherGame.gameId)).toEqual(NOT_AUTHORIZED);
    expect(await startRaw(spectator, g.gameId)).toEqual(NOT_AUTHORIZED);
    const guestError = await errorOf(guestClient().call("startClaim", { v: CONTRACT_V, gameId: g.gameId }));
    expect(guestError?.code).toMatch(/unauthenticated$/);

    // A live seat whose game document was removed is NOT_FOUND (the seat guard passes; the handler reads the game).
    const gone = await seedGame(owner.uid, 1);
    const goneSeat = gone.seats[0];
    if (goneSeat === undefined) throw new Error("expected a seat");
    await gameDoc(gone.gameId).delete();
    expect(await startRaw(goneSeat.session, gone.gameId)).toEqual(NOT_FOUND);
    const newClaims = (await db.collection("claims").get()).docs.map((d) => d.id).filter((id) => !claimsBeforeRefusals.has(id));
    expect(newClaims).toEqual([]);

    for (const uid of [intruder.uid, spectator.uid]) {
      expect((await db.collection("claims").where("uid", "==", uid).get()).size).toBe(0);
    }
    expect((await db.collection("claims").where("gameId", "==", MISSING_DECK).get()).size).toBe(0);
  });

  test("unknown, expired, malformed, missing-game and deleting-game tickets give one byte-identical NOT_FOUND", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const claimant = await hostSession();

    const unknownTicket = "no-such-ticket-000000";
    const unknownPreview = await preview(claimant, unknownTicket);
    const unknownClaim = await claim(claimant, unknownTicket, []);
    expect(unknownPreview).toEqual(NOT_FOUND);
    expect(unknownClaim).toEqual(NOT_FOUND);
    const baseline = JSON.stringify(unknownPreview);
    const expectSame = (body: unknown) => {
      expect(JSON.stringify(body)).toBe(baseline);
      expect(body).not.toHaveProperty("detail");
    };

    const expiredTicket = await startOk(seat.session, g.gameId);
    await claimDoc(expiredTicket).set({
      gameId: g.gameId,
      uid: seat.uid,
      expiresAt: Timestamp.fromMillis(Date.now() - 1_000),
      claimedBy: null,
    } satisfies ClaimData);
    expectSame(await preview(claimant, expiredTicket));
    expectSame(await claim(claimant, expiredTicket, []));
    expect((await claimDoc(expiredTicket).get()).data()?.claimedBy).toBeNull();

    const malformedTicket = await startOk(seat.session, g.gameId);
    await claimDoc(malformedTicket).set({ gameId: g.gameId, uid: seat.uid, expiresAt: "tomorrow", claimedBy: null });
    expectSame(await preview(claimant, malformedTicket));
    expectSame(await claim(claimant, malformedTicket, []));
    expect((await claimDoc(malformedTicket).get()).data()?.claimedBy).toBeNull();

    // A path-unsafe stored uid fails closed as the same NOT_FOUND, never an internal savesPath error.
    const pathUnsafeTicket = await startOk(seat.session, g.gameId);
    for (const badUid of ["/", ".", "..", "seat/g/p"]) {
      await claimDoc(pathUnsafeTicket).set({
        gameId: g.gameId,
        uid: badUid,
        expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
        claimedBy: null,
      });
      expectSame(await preview(claimant, pathUnsafeTicket));
      expectSame(await claim(claimant, pathUnsafeTicket, []));
      expect((await claimDoc(pathUnsafeTicket).get()).data()?.claimedBy).toBeNull();
    }

    // A missing game is NOT_FOUND even when the ticket already names this account as claimedBy.
    const missingGame = await seedGame(owner.uid, 1);
    const missingSeat = missingGame.seats[0];
    if (missingSeat === undefined) throw new Error("expected a seat");
    const missingTicket = await startOk(missingSeat.session, missingGame.gameId);
    await claimDoc(missingTicket).update({ claimedBy: claimant.uid });
    await gameDoc(missingGame.gameId).delete();
    expectSame(await preview(claimant, missingTicket));
    expectSame(await claim(claimant, missingTicket, []));

    const deletingGame = await seedGame(owner.uid, 1);
    const deletingSeat = deletingGame.seats[0];
    if (deletingSeat === undefined) throw new Error("expected a seat");
    const deletingTicket = await startOk(deletingSeat.session, deletingGame.gameId);
    await gameDoc(deletingGame.gameId).update({ "store.deleting": { at: Date.now(), by: owner.uid } });
    expectSame(await preview(claimant, deletingTicket));
    expectSame(await claim(claimant, deletingTicket, []));
  });

  test("an other-account claimed ticket is NOT_FOUND; empty adds consumes the ticket without touching saves; same-account preview and repeat succeed", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const first = await hostSession();
    const second = await hostSession();

    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-empty-adds-kept")).toEqual(OK);
    const ticket = await startOk(seat.session, g.gameId);
    const savesBefore = await snapshotRef(`games/${g.gameId}/saves/${seat.uid}`);
    expect(await claim(first, ticket, [])).toEqual(OK);
    expect(await snapshotRef(`games/${g.gameId}/saves/${seat.uid}`)).toEqual(savesBefore);
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(first.uid);

    expect(await preview(first, ticket)).toEqual({
      ok: true,
      cards: ["CARD-SENTINEL-empty-adds-kept"],
      sv: CONTRACT_V,
    });
    const claimBeforeRepeat = await snapshotRef(`claims/${claimId(ticket)}`);
    expect(
      await claim(first, ticket, [{ deckId: MISSING_DECK, cards: ["CARD-SENTINEL-unheld-repeat"] }]),
    ).toEqual(OK);
    expect(await snapshotRef(`claims/${claimId(ticket)}`)).toEqual(claimBeforeRepeat);
    expect(await snapshotRef(`games/${g.gameId}/saves/${seat.uid}`)).toEqual(savesBefore);

    const baseline = JSON.stringify(await preview(second, "no-such-ticket-000000"));
    expect(JSON.stringify(await preview(second, ticket))).toBe(baseline);
    expect(JSON.stringify(await claim(second, ticket, []))).toBe(baseline);
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(first.uid);
    expect(await snapshotRef(`games/${g.gameId}/saves/${seat.uid}`)).toEqual(savesBefore);
  });

  test("claimCards: unheld text is INVALID_ARGUMENT and missing/other-account decks are NOT_FOUND, all atomically with no echoes", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const claimant = await hostSession();
    const other = await hostSession();
    const deckId = await createDeck(claimant, "DECK-SENTINEL-claim-a");
    const otherDeck = await createDeck(other, "DECK-SENTINEL-other");

    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-claim-one")).toEqual(OK);
    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-claim-two")).toEqual(OK);
    const ticket = await startOk(seat.session, g.gameId);
    const paths = [
      `claims/${claimId(ticket)}`,
      `games/${g.gameId}/saves/${seat.uid}`,
      deckPathOf(claimant.uid, deckId),
      deckPathOf(other.uid, otherDeck),
    ];
    const before = await Promise.all(paths.map((p) => snapshotRef(p)));
    const unchanged = async () => {
      expect(await Promise.all(paths.map((p) => snapshotRef(p)))).toEqual(before);
    };

    const unheld = await claim(claimant, ticket, [
      { deckId, cards: ["CARD-SENTINEL-claim-one", "CARD-SENTINEL-unheld"] },
    ]);
    expect(unheld).toEqual(INVALID);
    expect(unheld).not.toHaveProperty("detail");
    expect(JSON.stringify(unheld)).not.toContain("SENTINEL");
    await unchanged();

    expect(
      await claim(claimant, ticket, [
        { deckId, cards: ["CARD-SENTINEL-claim-one"] },
        { deckId: otherDeck, cards: ["CARD-SENTINEL-claim-two"] },
      ]),
    ).toEqual(NOT_FOUND);
    await unchanged();

    expect(await claim(claimant, ticket, [{ deckId: MISSING_DECK, cards: ["CARD-SENTINEL-claim-one"] }])).toEqual(
      NOT_FOUND,
    );
    await unchanged();

    // The ticket survives the rejections and a valid claim still succeeds.
    expect(await claim(claimant, ticket, [{ deckId, cards: ["CARD-SENTINEL-claim-one"] }])).toEqual(OK);
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-claim-two"] });
    expect((await deckDoc(claimant.uid, deckId).get()).data()).toMatchObject({ cards: ["CARD-SENTINEL-claim-one"] });
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(claimant.uid);
  });

  test("claimCards enforces MAX_DECK_CARDS atomically, including concurrent adds into one deck", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 2);
    const seatA = g.seats[0];
    const seatB = g.seats[1];
    if (seatA === undefined || seatB === undefined) throw new Error("expected two seats");
    const claimant = await hostSession();
    const fullDeckId = "full" + "0".repeat(16);
    const cards = Array.from({ length: MAX_DECK_CARDS - 1 }, (_, i) => `card-${i}`);
    await deckDoc(claimant.uid, fullDeckId).set({ name: "DECK-SENTINEL-full", cards, createdAt: 1, updatedAt: 2 });
    expect(await save(seatA.session, g.gameId, "CARD-SENTINEL-cap-a")).toEqual(OK);
    expect(await save(seatA.session, g.gameId, "CARD-SENTINEL-cap-b")).toEqual(OK);
    expect(await save(seatB.session, g.gameId, "CARD-SENTINEL-cap-c")).toEqual(OK);
    const ticketA = await startOk(seatA.session, g.gameId);
    const ticketB = await startOk(seatB.session, g.gameId);

    const deckRefPath = deckPathOf(claimant.uid, fullDeckId);
    const savesAPath = `games/${g.gameId}/saves/${seatA.uid}`;
    const savesBPath = `games/${g.gameId}/saves/${seatB.uid}`;
    const paths = [
      deckRefPath,
      savesAPath,
      savesBPath,
      `claims/${claimId(ticketA)}`,
      `claims/${claimId(ticketB)}`,
    ];
    const before = await Promise.all(paths.map((p) => snapshotRef(p)));
    const over = await claim(claimant, ticketA, [
      { deckId: fullDeckId, cards: ["CARD-SENTINEL-cap-a", "CARD-SENTINEL-cap-b"] },
    ]);
    expect(over).toEqual(INVALID);
    expect(over).not.toHaveProperty("detail");
    expect(await Promise.all(paths.map((p) => snapshotRef(p)))).toEqual(before);

    const outcomes = await Promise.all([
      claim(claimant, ticketA, [{ deckId: fullDeckId, cards: ["CARD-SENTINEL-cap-a"] }]),
      claim(claimant, ticketB, [{ deckId: fullDeckId, cards: ["CARD-SENTINEL-cap-c"] }]),
    ]);
    const winners = outcomes.filter((r) => r.ok);
    const losers = outcomes.filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toEqual(INVALID);
    const deckCards = ((await deckDoc(claimant.uid, fullDeckId).get()).data() as { cards: string[] }).cards;
    expect(deckCards).toHaveLength(MAX_DECK_CARDS);
    expect([deckCards.includes("CARD-SENTINEL-cap-a"), deckCards.includes("CARD-SENTINEL-cap-c")].filter(Boolean)).toHaveLength(1);
    if (outcomes[0]?.ok) {
      expect((await claimDoc(ticketA).get()).data()?.claimedBy).toBe(claimant.uid);
      expect((await claimDoc(ticketB).get()).data()?.claimedBy).toBeNull();
      expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-cap-b"] });
      expect((await savesDoc(g.gameId, seatB.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-cap-c"] });
    } else {
      expect((await claimDoc(ticketA).get()).data()?.claimedBy).toBeNull();
      expect((await claimDoc(ticketB).get()).data()?.claimedBy).toBe(claimant.uid);
      expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({
        cards: ["CARD-SENTINEL-cap-a", "CARD-SENTINEL-cap-b"],
      });
      expect((await savesDoc(g.gameId, seatB.uid).get()).data()).toEqual({ cards: [] });
    }
  });

  test("claimCards: duplicate and empty adds entries keep same-deck order, preserve deck fields and leave saves untouched when empty", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const claimant = await hostSession();
    expect(await save(seat.session, g.gameId, "  Card   One ")).toEqual(OK);
    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-three")).toEqual(OK);
    const deckId = await createDeck(claimant, "DECK-SENTINEL-order");
    const deckBefore = (await deckDoc(claimant.uid, deckId).get()).data() as {
      name: string;
      cards: string[];
      createdAt: number;
      updatedAt: number;
    };
    const ticket = await startOk(seat.session, g.gameId);
    expect(
      await claim(claimant, ticket, [
        { deckId, cards: ["card one"] },
        { deckId, cards: ["  CARD   ONE ", "  card   one "] },
        { deckId, cards: ["CARD-SENTINEL-THREE"] },
      ]),
    ).toEqual(OK);
    const deckAfter = (await deckDoc(claimant.uid, deckId).get()).data() as {
      name: string;
      cards: string[];
      createdAt: number;
      updatedAt: number;
    };
    expect(Object.keys(deckAfter).sort()).toEqual(["cards", "createdAt", "name", "updatedAt"]);
    expect(deckAfter.name).toBe("DECK-SENTINEL-order");
    expect(deckAfter.createdAt).toBe(deckBefore.createdAt);
    expect(deckAfter.cards).toEqual(["Card One", "CARD-SENTINEL-three"]);
    expect(deckAfter.updatedAt).toBeGreaterThanOrEqual(deckBefore.updatedAt);
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: [] });
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(claimant.uid);

    const g2 = await seedGame(owner.uid, 1);
    const seat2 = g2.seats[0];
    if (seat2 === undefined) throw new Error("expected a seat");
    expect(await save(seat2.session, g2.gameId, "CARD-SENTINEL-empty-list-kept")).toEqual(OK);
    const deck2 = await createDeck(claimant, "DECK-SENTINEL-empty-list");
    const paths = [`games/${g2.gameId}/saves/${seat2.uid}`, deckPathOf(claimant.uid, deck2)];
    const before2 = await Promise.all(paths.map((p) => snapshotRef(p)));
    const ticket2 = await startOk(seat2.session, g2.gameId);
    expect(await claim(claimant, ticket2, [{ deckId: deck2, cards: [] }])).toEqual(OK);
    expect(await Promise.all(paths.map((p) => snapshotRef(p)))).toEqual(before2);
    expect(((await claimDoc(ticket2).get()).data() as ClaimData).claimedBy).toBe(claimant.uid);

    // An empty card list still requires its target deck to exist.
    const ticket3 = await startOk(seat2.session, g2.gameId);
    expect(await claim(claimant, ticket3, [{ deckId: MISSING_DECK, cards: [] }])).toEqual(NOT_FOUND);
    expect((await claimDoc(ticket3).get()).data()?.claimedBy).toBeNull();
  });

  test("previewClaim and claimCards require a host account: spectator, seat and guest refusals write nothing", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-refusal")).toEqual(OK);
    const ticket = await startOk(seat.session, g.gameId);
    const paths = [`claims/${claimId(ticket)}`, `games/${g.gameId}/saves/${seat.uid}`];
    const before = await Promise.all(paths.map((p) => snapshotRef(p)));
    const spectator = await spectatorSession();

    expect(await preview(spectator, ticket)).toEqual(NOT_AUTHORIZED);
    expect(await claim(spectator, ticket, [])).toEqual(NOT_AUTHORIZED);
    expect(await preview(seat.session, ticket)).toEqual(NOT_AUTHORIZED);
    expect(await claim(seat.session, ticket, [])).toEqual(NOT_AUTHORIZED);
    const guest = guestClient();
    for (const [name, data] of [
      ["previewClaim", { v: CONTRACT_V, ticket }],
      ["claimCards", { v: CONTRACT_V, ticket, adds: [] }],
    ] as const) {
      const err = await errorOf(guest.call(name, data));
      expect(err?.code).toMatch(/unauthenticated$/);
    }
    expect(await Promise.all(paths.map((p) => snapshotRef(p)))).toEqual(before);
  });

  test("claim_uid is one shared 20/h bucket across startClaim, previewClaim and claimCards", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 0);
    await seedCounter("claim_uid", owner.uid, 18, HOUR_MS);
    await startOk(owner, g.gameId);
    expect(await preview(owner, "no-such-ticket-000000")).toEqual(NOT_FOUND);
    const limited = await claim(owner, "no-such-ticket-000000", []);
    expect(limited).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0, sv: CONTRACT_V });
    if (limited.ok) throw new Error("expected RATE_LIMITED");
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect((limited.retryAfterMs ?? 0) % 1000).toBe(0);
    const doc = (await counter("claim_uid", owner.uid).get()).data() as { count: number; lockedUntil: number | null };
    expect(doc.count).toBe(20);
    expect(doc.lockedUntil).not.toBeNull();
    expect((await db.collection("claims").where("uid", "==", owner.uid).get()).size).toBe(1);
  });

  test("concurrent different accounts produce one success and one byte-identical NOT_FOUND", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-race-other")).toEqual(OK);
    const ticket = await startOk(seat.session, g.gameId);
    const acc1 = await hostSession();
    const acc2 = await hostSession();
    const baseline = JSON.stringify(await preview(acc1, "no-such-ticket-000000"));
    const outcomes = await Promise.all([claim(acc1, ticket, []), claim(acc2, ticket, [])]);
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    const loser = outcomes.find((r) => !r.ok);
    if (loser === undefined) throw new Error("expected one loser");
    expect(JSON.stringify(loser)).toBe(baseline);
    const winner = outcomes[0]?.ok ? acc1 : acc2;
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(winner.uid);
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-race-other"] });
  });

  test("concurrent same-account retries both succeed and apply the claim once", async () => {
    const owner = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const claimant = await hostSession();
    expect(await save(seat.session, g.gameId, "CARD-SENTINEL-race-same")).toEqual(OK);
    const deckId = await createDeck(claimant, "DECK-SENTINEL-race-same");
    const ticket = await startOk(seat.session, g.gameId);
    const adds = [{ deckId, cards: ["CARD-SENTINEL-race-same"] }];
    const outcomes = await Promise.all([claim(claimant, ticket, adds), claim(claimant, ticket, adds)]);
    expect(outcomes).toEqual([OK, OK]);
    expect((await deckDoc(claimant.uid, deckId).get()).data()).toMatchObject({ cards: ["CARD-SENTINEL-race-same"] });
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: [] });
    expect(((await claimDoc(ticket).get()).data() as ClaimData).claimedBy).toBe(claimant.uid);
  });
});
