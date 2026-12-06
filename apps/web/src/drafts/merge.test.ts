import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { merge3, mergeKey, sameDraft, sendable } from "./merge";

const keys = (texts: readonly string[]): string[] => texts.map(mergeKey);

// D1 (LLD 7 section 6.3, the Engine's `clean()`): the key is NFC, trim, collapse every whitespace run to one space, then fold case.
describe("mergeKey (D1)", () => {
  test("one card per spelling: case, surrounding space, repeated space, NFC and a no-break space", () => {
    expect(mergeKey("The DMV")).toBe(mergeKey("  the   dmv "));
    expect(mergeKey("e\u0301")).toBe(mergeKey("é"));
    expect(mergeKey("TAX\u00a0DAY")).toBe(mergeKey("tax day"));
    expect(mergeKey("The DMV")).toBe("the dmv");
  });

  test("it mirrors the Engine's stored form: NFC, trim, collapse, then case", () => {
    expect(mergeKey("  One\t two\nthree  ")).toBe("one two three");
    expect(mergeKey("CAFÉ")).toBe(mergeKey("cafe\u0301"));
  });

  test("sendable drops blank rows and trims, keeping the typed case and internal spacing for the server to clean", () => {
    expect(sendable({ red: ["  The  DMV ", "", "   "], green: [" Sticky "] })).toEqual({
      red: ["The  DMV"],
      green: ["Sticky"],
    });
  });

  test("sameDraft compares each colour separately, by the key", () => {
    expect(sameDraft({ red: ["The  DMV"], green: [] }, { red: ["the dmv"], green: [] })).toBe(true);
    expect(sameDraft({ red: ["same"], green: [] }, { red: [], green: ["same"] })).toBe(false);
    expect(sameDraft({ red: ["a"], green: [] }, { red: ["b"], green: [] })).toBe(false);
  });
});

// D2 (LLD 7 section 6.3, WC9): pure three-way merge over normalized text sets.
describe("merge3 (D2)", () => {
  const TOKENS = ["a", "b", "c", "d", "e", "f"] as const;
  const cards = (max = 6) => fc.uniqueArray(fc.constantFrom(...TOKENS), { maxLength: max });

  test("honours remote deletions, keeps local additions and appends remote additions", () => {
    expect(merge3(["a", "b"], ["a", "b", "c"], ["b"])).toEqual(["b", "c"]);
    expect(merge3(["a"], ["a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(merge3(["a"], ["a", "x"], ["a", "b"])).toEqual(["a", "x", "b"]);
    expect(merge3([], [], ["r"])).toEqual(["r"]);
    expect(merge3(["a", "b"], ["a", "b"], [])).toEqual([]);
  });

  test("never changes the existing local order, and never emits a duplicate key", () => {
    expect(merge3([], ["z", "a", "m"], ["a", "z", "m", "b"])).toEqual(["z", "a", "m", "b"]);
    expect(keys(merge3(["a"], ["a", "b"], ["a", "b", "c"]))).toEqual(["a", "b", "c"]);
  });

  test("properties: key-stable, idempotent, disjoint-commutative, local-order preserving", () => {
    fc.assert(
      fc.property(cards(), cards(), cards(), (base, local, remote) => {
        const out = merge3(base, local, remote);
        const outKeys = keys(out);
        // No duplicate normalized keys.
        expect(new Set(outKeys).size).toBe(outKeys.length);
        // Idempotent: merging the same remote again changes nothing.
        expect(keys(merge3(base, out, remote))).toEqual(outKeys);
        // Local order survives: the kept local cards lead, in local's order.
        const removed = new Set(keys(base).filter((k) => !keys(remote).includes(k)));
        const kept = keys(local).filter((k) => !removed.has(k));
        expect(outKeys.slice(0, kept.length)).toEqual(kept);
        // A clean local is the remote draft, as a set.
        expect(new Set(keys(merge3(base, base, remote)))).toEqual(new Set(keys(remote)));
      }),
      { numRuns: 120 },
    );
  });

  test("property: disjoint edits commute as sets", () => {
    fc.assert(
      fc.property(cards(3), cards(3), (left, right) => {
        const disjoint = left.filter((k) => !right.includes(k));
        const other = right.filter((k) => !left.includes(k));
        expect(new Set(keys(merge3([], disjoint, other)))).toEqual(new Set(keys(merge3([], other, disjoint))));
      }),
      { numRuns: 120 },
    );
  });
});
