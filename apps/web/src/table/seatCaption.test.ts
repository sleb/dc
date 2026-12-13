import { describe, expect, test } from "bun:test";
import { seatCaption } from "./seatCaption";
import type { SeatModel } from "./selectTable";

// The seat's public status text (LLD 7 section 7.1a, the #145 mask and the #147 fallback): status, never a count or a card.
const seat = (over: Partial<SeatModel> = {}): SeatModel => ({
  id: "p_aaaaaaaa", name: "Ana", score: 0, status: "active", joinOrder: 0, isHost: false, isJudge: false, isViewer: false, leader: false,
  departure: null, progress: null, slot: 0, played: false, ...over,
});

describe("seatCaption", () => {
  test("lobby, writing and ready", () => {
    expect(seatCaption(seat(), "lobby")).toBe("Joined");
    expect(seatCaption(seat({ status: "writing" }), "writing")).toBe("Writing");
    expect(seatCaption(seat({ status: "ready" }), "writing")).toBe("Ready");
  });
  test("submitting: the judge is thinking, a player who played shows a face-down card, others are choosing", () => {
    expect(seatCaption(seat({ isJudge: true }), "submitting")).toBe("Thinking");
    expect(seatCaption(seat({ played: true }), "submitting")).toBe("Played");
    expect(seatCaption(seat(), "submitting")).toBe("Choosing");
  });
  test("a late joiner is dealt in next round", () => {
    expect(seatCaption(seat({ status: "writing" }), "submitting")).toBe("Dealt in next round");
    expect(seatCaption(seat({ status: "writing" }), "judging")).toBe("Dealt in next round");
  });
  test("judging: the judge is thinking and the rest wait", () => {
    expect(seatCaption(seat({ isJudge: true }), "judging")).toBe("Thinking");
    expect(seatCaption(seat({ played: true }), "judging")).toBe("Waiting");
    expect(seatCaption(seat(), "judging")).toBe("Waiting");
  });
  test("a departed seat says Left or Removed, and card withdrawn when it was", () => {
    expect(seatCaption(seat({ status: "left", departure: { round: 2, withdrawn: false } }), "submitting")).toBe("Left");
    expect(seatCaption(seat({ status: "removed", departure: { round: 2, withdrawn: false } }), "writing")).toBe("Removed");
    expect(seatCaption(seat({ status: "left", departure: { round: 2, withdrawn: true } }), "judging")).toBe("Left, card withdrawn");
    expect(seatCaption(seat({ status: "removed", departure: { round: 2, withdrawn: true } }), "judging")).toBe("Removed, card withdrawn");
  });
  test("a departure with no record still reads by status, and the end of the game has no caption", () => {
    expect(seatCaption(seat({ status: "left" }), "lobby")).toBe("Left");
    expect(seatCaption(seat(), "over")).toBe("");
  });
});
