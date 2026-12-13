// The static writing primer (#150, LLD 7 sections 7.2 and 11.1): a props-free render, the source-read guard that keeps it
// from reading any view, round or draft, and the copy catalogue (three pairs, adult-pack clean).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { render, within } from "@testing-library/react";
import { en } from "../i18n/en";
import { WritingPrimer } from "./writingPrimer";

const source = (): string => readFileSync(new URL("./writingPrimer.tsx", import.meta.url), "utf8");

/** Comments out, so a comment that says "round" is not mistaken for a read. */
const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const FORBIDDEN: readonly (readonly [string, RegExp])[] = [
  ["useGame", /\buseGame\b/],
  ["useGameSession", /\buseGameSession\b/],
  ["useStore", /\buseStore\b/],
  ["a hook", /\buse[A-Z]\w*/],
  ["view", /\bview\b/],
  ["round", /\bround\b/],
  ["draft", /\bdraft\b/],
  ["@dc/engine", /@dc\/engine/],
  ["@dc/contracts", /@dc\/contracts/],
];

/** The labels of the forbidden reads the source contains. */
const violations = (src: string): string[] => {
  const body = code(src);
  return FORBIDDEN.filter(([, re]) => re.test(body)).map(([label]) => label);
};

const PAIRS = ["Sticky: A melted popsicle", "Overrated: The Mona Lisa", "Dangerous: A slip 'n slide"] as const;

// P1/P3: the props-free render shows the heading, the three round lines and exactly three pairs, with no control.
describe("the primer renders (P1, P3)", () => {
  test("heading, three round lines and exactly three sample pairs, no control or tab stop", () => {
    const v = render(<WritingPrimer />);
    const heading = within(v.container).getByRole("heading", { name: "How a round works" });
    expect(heading.tagName).toBe("H2");
    for (const line of [
      "The judge flips a green adjective.",
      "Everyone else plays the red noun that fits best.",
      "The judge picks a winner.",
    ]) {
      expect([line, within(v.container).getByText(line).tagName]).toEqual([line, "P"]);
    }
    const list = within(v.container).getByRole("list", { name: "Green adjective: Red noun" });
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual([...PAIRS]);
    expect(v.container.querySelectorAll("button, a, input, textarea, select, [tabindex]")).toHaveLength(0);
    v.unmount();
  });
});

// P4: the primitive is static. The source reads no game state, takes no props, and imports only `t`.
describe("the primer source is static (P4)", () => {
  test("no view, round, draft, hook or workspace import, and no props", () => {
    const src = source();
    expect(violations(src)).toEqual([]);
    expect(code(src).match(/export function WritingPrimer\(\)\s*\{/)).not.toBeNull();
    expect([...code(src).matchAll(/\bfrom\s+"([^"]+)"/g)].map((m) => m[1])).toEqual(["../i18n/t"]);
  });

  // Test the test: the extractor catches the reads a later edit could add, so the empty allowlist cannot pass on the title.
  test("the guard catches a planted view, round, draft and hook read", () => {
    const planted = `${source()}\nconst live = useGame((s) => s.view);\nconst green = round.green.text;\nconst red = draft.red;`;
    expect(violations(planted)).toEqual(expect.arrayContaining(["useGame", "a hook", "view", "round", "draft"]));
  });
});

// P6: exactly three pair values, the exact strings, and nothing in the new copy that names the pack, family, adult or deck.
describe("the primer copy catalogue (P6)", () => {
  test("exactly three exact pairs and non-empty title and lines, adult-pack clean", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("write.primer"));
    const pairs = keys.filter((key) => /^write\.primerPair\d+$/.test(key)).sort();
    expect(pairs).toEqual(["write.primerPair1", "write.primerPair2", "write.primerPair3"]);
    const value = (key: string): string => en[key as keyof typeof en];
    expect(pairs.map(value)).toEqual([...PAIRS]);
    for (const key of ["write.primerTitle", "write.primerJudge", "write.primerPlay", "write.primerPick", "write.primerSamples"]) {
      expect([key, value(key).length]).not.toEqual([key, 0]);
    }
    for (const key of keys) {
      expect([key, /(pack|family|adult|deck)/i.test(value(key))]).toEqual([key, false]);
    }
  });
});
