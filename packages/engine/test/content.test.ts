// 5.10 (#134): the built-in family/adult card packs (V1-V9). Content plus a typed accessor:
// counts and shape only. Whether the text is funny, family-safe or free of near-duplicates in meaning is the
// owner's cut; 5.11 proves the reserve and draw mechanics. The moderation `on` pass runs against the checked-in
// placeholder wordlist (fake tokens until M8), so it proves the checker is wired, not that the text is safe.
import { describe, expect, test } from "bun:test";
import { TEXT_LIMITS } from "@dc/contracts";
import { checkText } from "../src";
import { PACK_IDS, getPack } from "../src/content";
import type { Pack, PackId } from "../src/content";

/** The key the no-repeat rule compares: the Engine's stored form, case-folded. */
const textKey = (text: string): string => {
  const checked = checkText(text, "card", "off");
  if (!checked.ok) throw new Error(`pack text does not pass the structural check: ${JSON.stringify(text)} (${checked.reason})`);
  return checked.text.toLowerCase();
};

const duplicates = (texts: readonly string[]): string[] => {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const text of texts) {
    const key = textKey(text);
    if (seen.has(key)) dupes.add(key);
    seen.add(key);
  }
  return [...dupes];
};

const family = getPack("family");
const adult = getPack("adult");

describe("V1 pack ids and versions", () => {
  test("PACK_IDS is exactly family then adult", () => {
    expect(PACK_IDS).toEqual(["family", "adult"]);
    expect(Object.isFrozen(PACK_IDS)).toBe(true);
  });

  test("each pack carries its id, rating and pinned content version", () => {
    for (const id of PACK_IDS) {
      const pack = getPack(id);
      expect(pack.id).toBe(id);
      expect(pack.rating).toBe(id);
      expect(pack.version).toBe(1);
    }
  });
});

describe("V2 counts and floors", () => {
  test("the family pack has exactly 150 red and 120 green cards", () => {
    expect(family.red).toHaveLength(150);
    expect(family.green).toHaveLength(120);
  });

  test("the family pack clears the floors (150 red / 100 green)", () => {
    expect(family.red.length).toBeGreaterThanOrEqual(150);
    expect(family.green.length).toBeGreaterThanOrEqual(100);
  });

  test("the adult composition is exactly 210 red and 160 green", () => {
    expect(adult.red).toHaveLength(210);
    expect(adult.green).toHaveLength(160);
    expect(adult.red.length).toBe(family.red.length + 60);
    expect(adult.green.length).toBe(family.green.length + 40);
  });
});

describe("V3 no repeated text", () => {
  test("no duplicate red text within the family pack", () => {
    expect(duplicates(family.red)).toEqual([]);
  });

  test("no duplicate green text within the family pack", () => {
    expect(duplicates(family.green)).toEqual([]);
  });

  test("no duplicate text in the composed adult pack, in either colour", () => {
    expect(duplicates(adult.red)).toEqual([]);
    expect(duplicates(adult.green)).toEqual([]);
  });

  test("the adult extras add no text the family pack already has", () => {
    const familyRed = new Set(family.red.map(textKey));
    const familyGreen = new Set(family.green.map(textKey));
    const extrasRed = adult.red.slice(family.red.length);
    const extrasGreen = adult.green.slice(family.green.length);
    expect(extrasRed.filter((text) => familyRed.has(textKey(text)))).toEqual([]);
    expect(extrasGreen.filter((text) => familyGreen.has(textKey(text)))).toEqual([]);
  });
});

describe("V4 the adult pack is a superset of the family pack", () => {
  test("every family text appears in the adult pack of the same colour", () => {
    const adultRed = new Set(adult.red.map(textKey));
    const adultGreen = new Set(adult.green.map(textKey));
    expect(family.red.filter((text) => !adultRed.has(textKey(text)))).toEqual([]);
    expect(family.green.filter((text) => !adultGreen.has(textKey(text)))).toEqual([]);
  });

  test("the adult pack begins with the family arrays, in authored order", () => {
    expect(adult.red.slice(0, family.red.length)).toEqual([...family.red]);
    expect(adult.green.slice(0, family.green.length)).toEqual([...family.green]);
  });
});

describe("V5 text shape", () => {
  const all = [...family.red, ...family.green, ...adult.red, ...adult.green];

  test("every text passes the structural card check, in mode off", () => {
    for (const text of all) {
      const checked = checkText(text, "card", "off");
      expect({ text, result: checked }).toEqual({ text, result: { ok: true, text } });
    }
  });

  test("every text is already in its trimmed, cleaned form", () => {
    for (const text of all) {
      expect(text).toBe(text.trim());
      expect(text).toBe(text.replace(/\s+/gu, " "));
    }
  });

  test("every text is non-empty, control-free and at most 80 code points", () => {
    for (const text of all) {
      expect([...text].length).toBeGreaterThan(0);
      expect([...text].length).toBeLessThanOrEqual(TEXT_LIMITS.card);
      expect(text).not.toMatch(/\p{Cc}/u);
    }
  });
});

describe("V6 the family pack is clean under moderation on", () => {
  test("every family red and green passes checkText(text, card, on)", () => {
    for (const text of [...family.red, ...family.green]) {
      expect({ text, result: checkText(text, "card", "on") }).toEqual({ text, result: { ok: true, text } });
    }
  });

  test("the checker is wired: a fixture term is refused in a card", () => {
    // The checked-in wordlist is placeholder fake tokens (M8 owns the real list). This proves the pass is real.
    expect(checkText("a totally zorblat evening", "card", "on").ok).toBe(false);
    expect(checkText("a totally zorblat evening", "card", "off").ok).toBe(true);
  });
});

describe("V7 accessor behaviour", () => {
  test("two calls return deep-equal data", () => {
    expect(getPack("family")).toEqual(getPack("family"));
    expect(getPack("adult")).toEqual(getPack("adult"));
    expect(getPack("family")).toEqual(family);
    expect(getPack("adult")).toEqual(adult);
  });

  test("the packs and their arrays are frozen; a mutation attempt throws", () => {
    for (const pack of [family, adult]) {
      expect(Object.isFrozen(pack)).toBe(true);
      expect(Object.isFrozen(pack.red)).toBe(true);
      expect(Object.isFrozen(pack.green)).toBe(true);
      expect(() => (pack.red as string[]).push("mutation")).toThrow();
      expect(() => {
        (pack.green as string[])[0] = "mutation";
      }).toThrow();
    }
  });

  test("a family text appears exactly once in the adult composition", () => {
    const key = textKey(family.red[0] as string);
    expect(adult.red.filter((text) => textKey(text) === key)).toHaveLength(1);
  });
});

describe("V8 authored order is stable", () => {
  test("the pack types are the public interface and the first entry survives the accessor", () => {
    const id: PackId = "family";
    const pack: Pack = getPack(id);
    expect(pack.red[0]).toBe(family.red[0]);
    expect(pack.green[0]).toBe(family.green[0]);
  });

  test("the arrays are in authored order, not sorted at load", () => {
    expect([...family.red]).not.toEqual([...family.red].sort());
    expect([...family.green]).not.toEqual([...family.green].sort());
    expect([...adult.red]).not.toEqual([...adult.red].sort());
    expect([...adult.green]).not.toEqual([...adult.green].sort());
  });

  test("the authored order is pinned: first and last entries and the family/extras boundary (#134 review)", () => {
    // Exact entries, so a reverse or deterministic shuffle at load fails, not only a sort.
    expect(family.red.slice(0, 3)).toEqual(["Pizza", "Tacos", "Sushi"]);
    expect(family.red.at(-1)).toBe("A yo-yo");
    expect(family.green.slice(0, 2)).toEqual(["Sticky", "Dangerous"]);
    expect(family.green.at(-1)).toBe("Utterly baffling");
    expect(adult.red[family.red.length]).toBe("A hangover");
    expect(adult.red.at(-1)).toBe("A liquid dinner");
    expect(adult.green[family.green.length]).toBe("Unreasonably horny");
    expect(adult.green.at(-1)).toBe("Dirtier than expected");
  });
});

/** Curated near-synonym keyword families for greens (V9). A family flags two or more greens matching it. */
const GREEN_NEAR_SYNONYM_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  legal: ["legal", "legally", "illegal"],
};

const nearSynonymCollisions = (
  texts: readonly string[],
  families: Readonly<Record<string, readonly string[]>> = GREEN_NEAR_SYNONYM_FAMILIES,
): Array<{ family: string; matches: string[] }> => {
  const collisions: Array<{ family: string; matches: string[] }> = [];
  for (const [family, words] of Object.entries(families)) {
    const patterns = words.map((word) => new RegExp(`\\b${word}\\b`, "iu"));
    const matches = texts.filter((text) => patterns.some((pattern) => pattern.test(text)));
    if (matches.length > 1) collisions.push({ family, matches });
  }
  return collisions;
};

describe("V9 no near-synonym legal greens", () => {
  test("at most one green in the composed adult pack matches the curated legal keyword family", () => {
    expect(nearSynonymCollisions(adult.green)).toEqual([]);
  });

  test("the helper fails naming a planted pair in a copy of the adult deck", () => {
    const planted = [...adult.green, "Barely legal"];
    const collisions = nearSynonymCollisions(planted);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]?.family).toBe("legal");
    expect(collisions[0]?.matches).toContain("Slightly illegal");
    expect(collisions[0]?.matches).toContain("Barely legal");
  });
});
