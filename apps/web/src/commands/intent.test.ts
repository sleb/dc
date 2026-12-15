import { describe, expect, test } from "bun:test";
import { CommandEnvelopeSchema, type ClientCommandType } from "@dc/contracts";
import { REQUIRES_EXPECTED, samePayload, slotFor, type Slot } from "./intent";

const EXPECTED: Record<ClientCommandType, Slot> = {
  confirmSubmission: "submit", writeIn: "submit", redraw: "submit", pickWinner: "pick", saveDraft: "draft",
  startGame: "lifecycle", finishWriting: "lifecycle", leave: "lifecycle", endGame: "lifecycle",
  updateSettings: "host", removePlayer: "host", removeCard: "host", closeSubmissions: "host", passJudging: "host",
  setTableTalk: "lifecycle",
  castVote: "vote:3",
};

describe("commands/intent (LLD 7 section 5.1)", () => {
  test("T1 every command type has its slot; votes are per round", () => {
    const types = CommandEnvelopeSchema.options.map((o) => o.shape.type.value);
    expect(types.sort()).toEqual((Object.keys(EXPECTED) as ClientCommandType[]).sort());
    for (const type of types) expect([type, slotFor(type, (type === "castVote" ? { round: 3, submissionId: "c" } : {}) as never)]).toEqual([type, EXPECTED[type]]);
  });

  test("T1 expectedVersion is for exactly the commands the contract requires it on", () => {
    const required = CommandEnvelopeSchema.options.filter((o) => !o.shape.expectedVersion.safeParse(undefined).success).map((o) => o.shape.type.value);
    expect([...REQUIRES_EXPECTED].sort()).toEqual(required.sort());
  });

  test("T3 payloads compare by value: key order and an absent pitch do not matter", () => {
    expect(samePayload({ cardId: "a", pitch: undefined }, { cardId: "a" })).toBe(true);
    expect(samePayload({ red: ["a", "b"], green: [] }, { green: [], red: ["a", "b"] })).toBe(true);
    expect(samePayload({ red: ["a", "b"] }, { red: ["b", "a"] })).toBe(false);
    expect(samePayload({ patch: { profanity: "on" } }, { patch: { profanity: "off" } })).toBe(false);
    expect(samePayload({ red: ["a"] }, { red: ["a", "b"] })).toBe(false);
    expect(samePayload({}, { pitch: "x" })).toBe(false);
  });
});
