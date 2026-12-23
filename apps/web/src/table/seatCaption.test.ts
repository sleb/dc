import { describe, expect, test } from "bun:test";
import { compactMarks, seatCaption } from "./seatCaption";
import type { SeatModel } from "./selectTable";

// The seat's public status text (LLD 7 section 7.1a, the #145 mask and the #147 fallback): status, never a count or a card.
const seat = (over: Partial<SeatModel> = {}): SeatModel => ({
  id: "p_aaaaaaaa", name: "Ana", score: 0, status: "active", joinOrder: 0, isHost: false, isJudge: false, isViewer: false, leader: false,
  departure: null, progress: null, slot: 0, played: false, sittingOut: false, talk: null, ...over,
});

describe("seatCaption", () => {
  test("lobby, writing and ready (#233: lobby reads here)", () => {
    expect(seatCaption(seat(), "lobby")).toBe("here");
    expect(seatCaption(seat({ status: "writing" }), "writing")).toBe("Writing");
  });
  // #233 V4: lobby's here caption keeps talk, Left and Removed precedence.
  test("lobby keeps talk, Left and Removed precedence over here", () => {
    expect(seatCaption(seat({ talk: "Nice" }), "lobby")).toBe("Nice");
    expect(seatCaption(seat({ status: "left", departure: { round: 2, withdrawn: false } }), "lobby")).toBe("Left");
    expect(seatCaption(seat({ status: "removed", departure: { round: 2, withdrawn: true } }), "lobby")).toBe("Removed, card withdrawn");
    expect(seatCaption(seat({ status: "left", departure: { round: 2, withdrawn: true } }), "lobby")).toBe("Left, card withdrawn");
  });
  // #160 W1: the writing caption is the saved red count against the target, from `progress` alone (never `cardsLeft`, never a draft).
  test.each([
    [{ saved: { red: 3, green: 0 }, target: { red: 10, green: 0 } }, "Writing 3 of 10"],
    [{ saved: { red: 0, green: 0 }, target: { red: 10, green: 0 } }, "Writing 0 of 10"],
    [{ saved: { red: 10, green: 4 }, target: { red: 10, green: 8 } }, "Writing 10 of 10"],
    [null, "Writing"],
  ])("W1 a writing seat with progress %j reads %s", (progress, text) => {
    expect(seatCaption(seat({ status: "writing", progress }), "writing")).toBe(text);
  });
  test("W1 a finished seat reads Finished writing, whatever its progress", () => {
    expect(seatCaption(seat({ status: "ready" }), "writing")).toBe("Finished writing");
    expect(seatCaption(seat({ status: "ready", progress: { saved: { red: 1, green: 0 }, target: { red: 10, green: 0 } } }), "writing")).toBe("Finished writing");
  });
  test("W1 a late joiner keeps Dealt in next round even with progress", () => {
    const progress = { saved: { red: 2, green: 0 }, target: { red: 10, green: 0 } };
    expect(seatCaption(seat({ status: "writing", progress }), "submitting")).toBe("Dealt in next round");
  });
  test("submitting: the judge is judging, a player who played shows a face-down card, others are choosing", () => {
    expect(seatCaption(seat({ isJudge: true }), "submitting")).toBe("Judging");
    expect(seatCaption(seat({ played: true }), "submitting")).toBe("Played");
    expect(seatCaption(seat(), "submitting")).toBe("Choosing");
  });
  test("a late joiner is dealt in next round", () => {
    expect(seatCaption(seat({ status: "writing" }), "submitting")).toBe("Dealt in next round");
    expect(seatCaption(seat({ status: "writing" }), "judging")).toBe("Dealt in next round");
  });
  test("judging: the judge is judging and the rest wait", () => {
    expect(seatCaption(seat({ isJudge: true }), "judging")).toBe("Judging");
    expect(seatCaption(seat({ played: true }), "judging")).toBe("Waiting");
    expect(seatCaption(seat(), "judging")).toBe("Waiting");
  });
  test("talk and departure still take precedence over the judge's caption in both open-round bases", () => {
    for (const base of ["submitting", "judging"] as const) {
      expect(seatCaption(seat({ talk: "Nice", isJudge: true }), base)).toBe("Nice");
      expect(seatCaption(seat({ isJudge: true, status: "left", departure: { round: 2, withdrawn: false } }), base)).toBe("Left");
      expect(seatCaption(seat({ isJudge: true, status: "removed", departure: { round: 2, withdrawn: true } }), base)).toBe("Removed, card withdrawn");
    }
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

  // #168 V2: the bubble shows players[].talk when set, otherwise the public status; a clear or departure falls back.
  test("talk replaces the public status in every live base, and a clear falls back to the status", () => {
    expect(seatCaption(seat({ talk: "Nice" }), "writing")).toBe("Nice");
    expect(seatCaption(seat({ talk: "Nice", status: "writing", progress: { saved: { red: 4, green: 0 }, target: { red: 10, green: 0 } } }), "writing")).toBe("Nice");
    expect(seatCaption(seat({ talk: "Hurry up" }), "submitting")).toBe("Hurry up");
    expect(seatCaption(seat({ talk: "GG" }), "judging")).toBe("GG");
    expect(seatCaption(seat({ talk: "Nice", isJudge: true }), "judging")).toBe("Nice");
    expect(seatCaption(seat({ talk: "Nice", sittingOut: true }), "submitting")).toBe("Nice");
    expect(seatCaption(seat({ talk: null }), "submitting")).toBe("Choosing");
    expect(seatCaption(seat({ talk: "Nice", status: "ready" }), "writing")).toBe("Nice");
    expect(seatCaption(seat({ talk: "Nice", status: "left", departure: { round: 2, withdrawn: true } }), "judging")).toBe("Left, card withdrawn");
    expect(seatCaption(seat({ talk: "Nice", status: "removed", departure: { round: 2, withdrawn: false } }), "writing")).toBe("Removed");
  });
});

// #219 M1: the compact plate's `late` mark is exactly the "Dealt in next round" caption with talk ignored.
describe("compactMarks leader, host and late (#219)", () => {
  const bases = ["lobby", "writing", "submitting", "judging", "over"] as const;
  test("late equals the dealt-in-next caption without talk, for every status, base and judge flag", () => {
    for (const base of bases) for (const status of ["active", "writing", "ready"] as const) for (const sittingOut of [false, true]) for (const isJudge of [false, true]) for (const talk of [null, "Hello"]) {
      const s = seat({ status, sittingOut, isJudge, talk });
      expect(compactMarks(s, base).late, JSON.stringify({ base, status, sittingOut, isJudge, talk })).toBe(seatCaption({ ...s, talk: null }, base) === "Dealt in next round");
    }
  });
  test("leader and host follow the Leader and Host badge conditions, and none shows for a departed seat", () => {
    for (const leader of [false, true]) for (const isHost of [false, true]) {
      const m = compactMarks(seat({ leader, isHost }), "judging");
      expect([m.leader, m.host]).toEqual([leader, isHost]);
      const gone = compactMarks(seat({ leader, isHost, status: "left", sittingOut: true }), "judging");
      expect([gone.leader, gone.host, gone.late, gone.gone]).toEqual([false, false, false, true]);
      expect(compactMarks(seat({ leader, isHost, departure: { round: 1, withdrawn: false }, status: "writing" }), "submitting").late).toBe(false);
    }
  });
});
