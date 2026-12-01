import { expect, test } from "bun:test";
import { CONTRACT_V, RejectionSchema } from "@dc/contracts";
import { db, errorOf, guestClient, seatSession, spectatorSession } from "./support";

// H13 (LLD 5 section 10.2, LLD 4 section 2.2): the four host callables refuse a seat and a spectator with a
// NOT_AUTHORIZED body and a guest with unauthenticated; none writes a profile or a game.

const bodies = (key: string) => ({
  hostProfile: { v: CONTRACT_V },
  listGamesByHost: { v: CONTRACT_V },
  signOutEverywhere: { v: CONTRACT_V },
  createGame: { v: CONTRACT_V, idempotencyKey: key, hostName: "HOST-SENTINEL-refused" },
});

const noDomainWrite = async (uid: string) => {
  expect((await db.doc(`hosts/${uid}`).get()).exists).toBe(false);
  expect((await db.collection("games").where("hostId", "==", uid).get()).size).toBe(0);
};

test("H13 a seat and a spectator get NOT_AUTHORIZED on all four, and a guest is unauthenticated", async () => {
  for (const session of [await seatSession(), await spectatorSession()]) {
    const call = bodies(crypto.randomUUID());
    for (const [name, body] of Object.entries(call)) {
      const res = RejectionSchema.parse(await session.call(name, body));
      expect(res).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", version: 0 });
    }
    await noDomainWrite(session.uid);
  }

  const guest = guestClient();
  for (const [name, body] of Object.entries(bodies(crypto.randomUUID()))) {
    const err = await errorOf(guest.call(name, body));
    expect(err?.code).toBe("functions/unauthenticated");
  }
});
