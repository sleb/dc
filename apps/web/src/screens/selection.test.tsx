import { describe, expect, test } from "bun:test";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { keys } from "../lib/storage";
import { clearSelection, readSelection, reconcileSelection, writeSelection } from "./selection";

const G = "AbCdEfGhIjKlMnOpQrSt";
const slot = (round: number, phase: string, ids: readonly string[]) => ({ gameId: G, round, phase, ids });

// R10 / WC8 (LLD 7 sections 6.1, 6.2): the selection key, its restore rule and its clear rules.
describe("selection", () => {
  test("select writes {phase, id} under dc.sel.{gameId}.{round} and restores only an exact phase and live id", () => {
    const s = memoryStorage();
    writeSelection(s, slot(2, "SUBMITTING", ["c_1", "c_2"]), "c_2");
    expect(JSON.parse(s.get(keys.selection(G, 2))!)).toEqual({ phase: "SUBMITTING", id: "c_2" });
    expect(readSelection(s, slot(2, "SUBMITTING", ["c_1", "c_2"]))).toBe("c_2");
    expect(readSelection(s, slot(2, "JUDGING", ["c_1", "c_2"]))).toBeNull();
    expect(s.get(keys.selection(G, 2))).toBeNull(); // a phase change clears the key
  });

  test("a different round is a different key; an id that is gone is cleared", () => {
    const s = memoryStorage();
    writeSelection(s, slot(2, "SUBMITTING", ["c_1"]), "c_1");
    expect(readSelection(s, slot(3, "SUBMITTING", ["c_1"]))).toBeNull();
    expect(readSelection(s, slot(2, "SUBMITTING", ["c_9"]))).toBeNull();
    expect(s.get(keys.selection(G, 2))).toBeNull();
  });

  test("a round change clears the previous round's key", () => {
    const s = memoryStorage();
    writeSelection(s, slot(2, "SUBMITTING", ["c_1"]), "c_1");
    expect(reconcileSelection(s, slot(3, "SUBMITTING", ["c_2"]), { round: 2, phase: "SUBMITTING" })).toBeNull();
    expect(s.get(keys.selection(G, 2))).toBeNull();
    expect(s.get(keys.selection(G, 3))).toBeNull();
  });

  test("clear removes only that round's key", () => {
    const s = memoryStorage();
    writeSelection(s, slot(2, "SUBMITTING", ["c_1"]), "c_1");
    writeSelection(s, slot(3, "SUBMITTING", ["c_2"]), "c_2");
    clearSelection(s, G, 2);
    expect(s.get(keys.selection(G, 2))).toBeNull();
    expect(s.get(keys.selection(G, 3))).not.toBeNull();
  });

  test("a malformed stored value, or no storage, reads as no selection", () => {
    const s = memoryStorage();
    s.set(keys.selection(G, 2), "{not json");
    expect(readSelection(s, slot(2, "SUBMITTING", ["c_1"]))).toBeNull();
    const throwing = { get: () => { throw new Error("blocked"); }, set: () => {}, remove: () => {}, keys: () => [] };
    expect(readSelection(throwing, slot(2, "SUBMITTING", ["c_1"]))).toBeNull();
  });
});
