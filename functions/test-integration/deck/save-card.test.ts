import { describe, expect, test } from "bun:test";
import { CONTRACT_V, MAX_HELD_CARDS, SaveCardResponseSchema, TEXT_LIMITS } from "@dc/contracts";
import { errorOf, guestClient, spectatorSession } from "../host/support";
import {
  counter,
  db,
  gameDoc,
  hostSession,
  savesDoc,
  seedCounter,
  seedGame,
} from "./support";
import type { Session } from "./support";

// I1 and I3 (LLD 8 sections 3.1, 6 and 8, LLD 5 section 10.2; #265 M10 10.4): `saveCard` through the deployed Node
// bundle. A card is added or removed in `games/{gameId}/saves/{uid}` matched by cardKey, in every phase, with no
// aggregate, version, event or view change. Card text carries the P19 sentinel so the log scan can prove it is never
// logged.

const save = async (session: Session, body: { gameId: string; text: string; saved: boolean }) =>
  SaveCardResponseSchema.parse(await session.call("saveCard", { v: CONTRACT_V, ...body }));

const OK = { ok: true as const, sv: CONTRACT_V };

describe("I1 saveCard", () => {
  test("add and remove match by cardKey with cleaned text stored, near-spellings distinct, and no other state changes", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 2);
    const [seatA, seatB] = g.seats;
    if (seatA === undefined || seatB === undefined) throw new Error("expected two seats");
    // Another seat's saves doc is seeded and must stay byte-for-byte untouched, including its update time.
    await savesDoc(g.gameId, seatB.uid).set({ cards: ["CARD-SENTINEL-other-seat"] });
    const otherBefore = await savesDoc(g.gameId, seatB.uid).get();
    const gameBefore = await gameDoc(g.gameId).get();
    const viewsBefore = await db.collection(`games/${g.gameId}/views`).get();
    const viewsStateBefore = viewsBefore.docs
      .map((d) => ({ id: d.id, data: d.data(), update: d.updateTime?.toMillis() }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const eventsBefore = await db.collection(`games/${g.gameId}/events`).get();

    expect(await save(seatA.session, { gameId: g.gameId, text: "  The   Dolphin\tJoke ", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({ cards: ["The Dolphin Joke"] });
    expect(await save(seatA.session, { gameId: g.gameId, text: "Cafe\u0301", saved: true })).toEqual(OK);
    expect(await save(seatA.session, { gameId: g.gameId, text: "Cafe", saved: true })).toEqual(OK);
    // The profanity filter is off for deck text (LLD 8 section 3.1).
    expect(await save(seatA.session, { gameId: g.gameId, text: "  zorblat   card ", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({
      cards: ["The Dolphin Joke", "Caf\u00e9", "Cafe", "zorblat card"],
    });

    // Adding a duplicate cardKey is a no-op and writes nothing, even with different case and spacing.
    const beforeDup = await savesDoc(g.gameId, seatA.uid).get();
    expect(await save(seatA.session, { gameId: g.gameId, text: "the   DOLPHIN joke", saved: true })).toEqual(OK);
    const afterDup = await savesDoc(g.gameId, seatA.uid).get();
    expect(afterDup.data()).toEqual(beforeDup.data());
    expect(afterDup.updateTime?.toMillis()).toBe(beforeDup.updateTime?.toMillis());

    // Removing matches by cardKey too; the two near-spellings stay separate.
    expect(await save(seatA.session, { gameId: g.gameId, text: "the dolphin joke", saved: false })).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({ cards: ["Caf\u00e9", "Cafe", "zorblat card"] });
    expect(await save(seatA.session, { gameId: g.gameId, text: "CAFE", saved: false })).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({ cards: ["Caf\u00e9", "zorblat card"] });
    expect(await save(seatA.session, { gameId: g.gameId, text: "Cafe\u0301", saved: false })).toEqual(OK);
    expect((await savesDoc(g.gameId, seatA.uid).get()).data()).toEqual({ cards: ["zorblat card"] });

    // Removing a card that is not held is a no-op.
    const beforeMissing = await savesDoc(g.gameId, seatA.uid).get();
    expect(await save(seatA.session, { gameId: g.gameId, text: "never saved", saved: false })).toEqual(OK);
    const afterMissing = await savesDoc(g.gameId, seatA.uid).get();
    expect(afterMissing.data()).toEqual(beforeMissing.data());
    expect(afterMissing.updateTime?.toMillis()).toBe(beforeMissing.updateTime?.toMillis());

    const otherAfter = await savesDoc(g.gameId, seatB.uid).get();
    expect(otherAfter.data()).toEqual(otherBefore.data());
    expect(otherAfter.updateTime?.toMillis()).toBe(otherBefore.updateTime?.toMillis());

    // No aggregate, version, event or view change.
    const gameAfter = await gameDoc(g.gameId).get();
    expect(gameAfter.data()).toEqual(gameBefore.data());
    expect(gameAfter.updateTime?.toMillis()).toBe(gameBefore.updateTime?.toMillis());
    const viewsAfter = await db.collection(`games/${g.gameId}/views`).get();
    expect(viewsAfter.docs.map((d) => ({ id: d.id, data: d.data(), update: d.updateTime?.toMillis() })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(viewsStateBefore);
    const eventsAfter = await db.collection(`games/${g.gameId}/events`).get();
    expect(eventsAfter.size).toBe(eventsBefore.size);
  });

  test("allowed in every phase including FINISHED and ENDED; a live host seat saves under its host uid", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    for (const phase of ["LOBBY", "WRITING", "PLAYING", "FINISHED", "ENDED"] as const) {
      await gameDoc(g.gameId).update({ phase });
      const text = `CARD-SENTINEL-phase-${phase.toLowerCase()}`;
      expect(await save(host, { gameId: g.gameId, text: `  ${text}  `, saved: true })).toEqual(OK);
      expect((await savesDoc(g.gameId, host.uid).get()).data()).toEqual({ cards: [text] });
      expect(await save(host, { gameId: g.gameId, text, saved: false })).toEqual(OK);
      expect((await savesDoc(g.gameId, host.uid).get()).data()).toEqual({ cards: [] });
      expect(await save(seat.session, { gameId: g.gameId, text: `  ${text} `, saved: true })).toEqual(OK);
      expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: [text] });
      expect(await save(seat.session, { gameId: g.gameId, text, saved: false })).toEqual(OK);
    }
  });

  test("missing or deleting game answers NOT_FOUND and leaves saves untouched", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const missing = "z".repeat(20);
    expect(await save(host, { gameId: missing, text: "CARD-SENTINEL-missing", saved: true })).toEqual({
      ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V,
    });
    expect((await savesDoc(missing, host.uid).get()).exists).toBe(false);

    await savesDoc(g.gameId, host.uid).set({ cards: ["CARD-SENTINEL-kept"] });
    const keptBefore = await savesDoc(g.gameId, host.uid).get();
    await gameDoc(g.gameId).update({ "store.deleting": { at: Date.now(), by: host.uid } });
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-deleting", saved: true })).toEqual({
      ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V,
    });
    expect(await save(seat.session, { gameId: g.gameId, text: "CARD-SENTINEL-deleting-seat", saved: true })).toEqual({
      ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V,
    });
    const keptAfter = await savesDoc(g.gameId, host.uid).get();
    expect(keptAfter.data()).toEqual(keptBefore.data());
    expect(keptAfter.updateTime?.toMillis()).toBe(keptBefore.updateTime?.toMillis());
    expect((await savesDoc(g.gameId, seat.uid).get()).exists).toBe(false);
  });

  test("a spectator, a guest, a host without a live seat and another game's seat are refused", async () => {
    const owner = await hostSession();
    const other = await hostSession();
    const g = await seedGame(owner.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");

    const spectator = await spectatorSession();
    expect(await save(spectator, { gameId: g.gameId, text: "CARD-SENTINEL-spectator", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });
    const guestError = await errorOf(guestClient().call("saveCard", { v: CONTRACT_V, gameId: g.gameId, text: "CARD-SENTINEL-guest", saved: true }));
    expect(guestError?.code).toMatch(/unauthenticated$/);

    // A host principal with no live seat in the game.
    expect(await save(other, { gameId: g.gameId, text: "CARD-SENTINEL-unseated-host", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });
    expect((await savesDoc(g.gameId, other.uid).get()).exists).toBe(false);

    // The game's host whose player entry has left has no live seat either.
    const game = (await gameDoc(g.gameId).get()).data() as { players: { uid: string; status: string }[] };
    await gameDoc(g.gameId).update({ players: game.players.map((p) => (p.uid === owner.uid ? { ...p, status: "left" } : p)) });
    expect(await save(owner, { gameId: g.gameId, text: "CARD-SENTINEL-left-host", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });

    // A seat token scoped to another game.
    const otherGame = await seedGame(owner.uid, 0);
    expect(await save(seat.session, { gameId: otherGame.gameId, text: "CARD-SENTINEL-cross-game", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });
    for (const uid of [spectator.uid, other.uid, owner.uid]) expect((await savesDoc(g.gameId, uid).get()).exists).toBe(false);
    expect((await savesDoc(otherGame.gameId, seat.uid).get()).exists).toBe(false);
  });

  test("MAX_HELD_CARDS cap answers INVALID_ARGUMENT; duplicates at the cap still no-op and a removal frees a slot", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const full = Array.from({ length: MAX_HELD_CARDS }, (_, i) => `held-${i}`);
    await savesDoc(g.gameId, seat.uid).set({ cards: full });
    const before = await savesDoc(g.gameId, seat.uid).get();
    const capped = await save(seat.session, { gameId: g.gameId, text: "one-more", saved: true });
    expect(capped).toEqual({ ok: false, reason: "INVALID_ARGUMENT", version: 0, sv: CONTRACT_V });
    expect(capped).not.toHaveProperty("detail");
    const after = await savesDoc(g.gameId, seat.uid).get();
    expect(after.data()).toEqual(before.data());
    expect(after.updateTime?.toMillis()).toBe(before.updateTime?.toMillis());

    expect(await save(seat.session, { gameId: g.gameId, text: "  HELD-0 ", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, seat.uid).get()).updateTime?.toMillis()).toBe(before.updateTime?.toMillis());

    expect(await save(seat.session, { gameId: g.gameId, text: "held-0", saved: false })).toEqual(OK);
    expect(await save(seat.session, { gameId: g.gameId, text: "one-more", saved: true })).toEqual(OK);
    const cards = ((await savesDoc(g.gameId, seat.uid).get()).data() as { cards: string[] }).cards;
    expect(cards).toHaveLength(MAX_HELD_CARDS);
    expect(cards).toContain("one-more");
    expect(cards).not.toContain("held-0");
  });

  test("malformed saves bodies keep only string cards", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    await savesDoc(g.gameId, seat.uid).set({ cards: [7, "kept", null, { x: 1 }, "CARD-SENTINEL-saved"] });
    expect(await save(seat.session, { gameId: g.gameId, text: "CARD-SENTINEL-added", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: ["kept", "CARD-SENTINEL-saved", "CARD-SENTINEL-added"] });
    await savesDoc(g.gameId, seat.uid).set({ cards: "not-an-array" });
    expect(await save(seat.session, { gameId: g.gameId, text: "CARD-SENTINEL-two", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, seat.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-two"] });
  });

  test("malformed player entries fail closed for the host seat", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 0);
    const base = ((await gameDoc(g.gameId).get()).data() as { players: unknown[] }).players;
    const hostEntry = base.find((p) => typeof p === "object" && p !== null && (p as { uid?: unknown }).uid === host.uid);
    if (hostEntry === undefined) throw new Error("expected the host player");
    const hostRecord = hostEntry as Record<string, unknown>;

    // Unknown or missing status on the host's entry is not a live seat.
    await gameDoc(g.gameId).update({ players: [{ ...hostRecord, status: "mystery" }] });
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-unknown-status", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });
    const withoutStatus = { ...hostRecord };
    delete withoutStatus["status"];
    await gameDoc(g.gameId).update({ players: [withoutStatus] });
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-no-status", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });

    // Non-object entries do not throw internal; with no valid host entry the answer is NOT_AUTHORIZED.
    await gameDoc(g.gameId).update({ players: [null, 7, "x", { uid: "someone-else", status: "active" }] });
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-null-player", saved: true })).toEqual({
      ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V,
    });
    expect((await savesDoc(g.gameId, host.uid).get()).exists).toBe(false);

    // Malformed entries beside a valid seated host entry are skipped and the save succeeds.
    await gameDoc(g.gameId).update({ players: [null, 7, hostEntry] });
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-seated-host", saved: true })).toEqual(OK);
    expect((await savesDoc(g.gameId, host.uid).get()).data()).toEqual({ cards: ["CARD-SENTINEL-seated-host"] });
  });

  test("rejected text answers CONTENT_REJECTED with the check detail and writes nothing", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 1);
    const seat = g.seats[0];
    if (seat === undefined) throw new Error("expected a seat");
    const cases: readonly (readonly [string, string])[] = [
      ["   ", "EMPTY"],
      ["x".repeat(TEXT_LIMITS.card + 1), "TOO_LONG"],
      ["bad\u0007card", "INVALID_CHARS"],
    ];
    for (const [text, detail] of cases) {
      expect(await save(seat.session, { gameId: g.gameId, text, saved: true })).toEqual({
        ok: false, reason: "CONTENT_REJECTED", detail, version: 0, sv: CONTRACT_V,
      });
      expect((await savesDoc(g.gameId, seat.uid).get()).exists).toBe(false);
    }
    expect(await save(seat.session, { gameId: g.gameId, text: "   ", saved: false })).toEqual({
      ok: false, reason: "CONTENT_REJECTED", detail: "EMPTY", version: 0, sv: CONTRACT_V,
    });
  });

  test("save_uid bucket trips at N+1 with RATE_LIMITED and retryAfterMs > 0", async () => {
    const host = await hostSession();
    const g = await seedGame(host.uid, 0);
    await seedCounter("save_uid", host.uid, 119);
    expect(await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-rate-a", saved: true })).toEqual(OK);
    const limited = await save(host, { gameId: g.gameId, text: "CARD-SENTINEL-rate-b", saved: true });
    expect(limited).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0, sv: CONTRACT_V });
    if (limited.ok) throw new Error("unreachable");
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect((limited.retryAfterMs ?? 0) % 1000).toBe(0);
    expect(((await savesDoc(g.gameId, host.uid).get()).data() as { cards: string[] }).cards).toEqual(["CARD-SENTINEL-rate-a"]);
    const doc = (await counter("save_uid", host.uid).get()).data() as { count: number; lockedUntil: number | null };
    expect(doc.count).toBe(120);
    expect(doc.lockedUntil).not.toBeNull();
  });
});
