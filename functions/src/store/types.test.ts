// #262 M10 10.1: ClaimDoc lives beside IdemDoc/OutboxRow because contracts cannot import firebase-admin's Timestamp.
import { expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import type { ClaimDoc } from "./types";

const claim: ClaimDoc = {
  gameId: "a".repeat(20),
  uid: "u_claimant",
  expiresAt: Timestamp.fromMillis(0),
  claimedBy: null,
};

test("ClaimDoc carries gameId, uid, Timestamp expiry and nullable claimedBy", () => {
  expect(claim.gameId).toHaveLength(20);
  expect(claim.uid).toBe("u_claimant");
  expect(claim.expiresAt).toBeInstanceOf(Timestamp);
  expect(claim.claimedBy).toBeNull();
  const claimed: ClaimDoc = { ...claim, claimedBy: "u_other" };
  expect(claimed.claimedBy).toBe("u_other");
});
