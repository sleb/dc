// The writing primer (#150, #234): static copy only. P5 source-read guard, P6 catalogue and the panel/chip render checks (LLD 7 section 7.2).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { render, within } from "@testing-library/react";
import { LAZY_COPY } from "../i18n/lazyCopy";
import { en } from "../i18n/en";
import { WritingPrimer } from "./writingPrimer";

const primerKeys = Object.keys(LAZY_COPY).filter((k) => k.startsWith("write.primer"));
const copy = (key: string) => (LAZY_COPY as Record<string, string>)[key];
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);
const PAIRS = [
  ["Sticky", "A melted popsicle"],
  ["Overrated", "The Mona Lisa"],
  ["Dangerous", "A slip 'n slide"],
] as const;

// Imports and reads, not bare words: hooks, the two packages, `.view` / `.round` member access and `draft` as an identifier.
const READS = /\b(?:useGame|useGameSession)\b|@dc\/(?:engine|contracts)|\.(?:view|round)\b|\bround\.green\b|\bdraft\b/u;

describe("writingPrimer source (P5)", () => {
  test("is props-free and reads no game state, view, round, draft or content package", () => {
    const src = readFileSync(new URL("./writingPrimer.tsx", import.meta.url), "utf8");
    expect(src).toContain("export function WritingPrimer()");
    expect(src.match(READS)).toBeNull();
    // Test the test: the guard catches each kind of read, and the mutation of reading round.green.
    for (const read of ["const x = useGame((s) => s.view.round);", "useGameSession()", 'import { x } from "@dc/engine";', 'import { y } from "@dc/contracts";', "const g = round.green;", "const d = draft;", "v.view"]) {
      expect([read, READS.test(read)]).toEqual([read, true]);
    }
    expect(READS.test("<p>{t('write.primerTitle')}</p> // a round of the game")).toBe(false);
  });
});

describe("writingPrimer panel and chips (#234 V1-V3)", () => {
  test("renders a bordered panel with a heading, an ordered list of three steps, three chip rows and the examples-only note", () => {
    const v = render(<WritingPrimer />);
    const primer = v.container.querySelector<HTMLElement>('[data-part="writing-primer"]');
    expect(primer).not.toBeNull();
    expect(primer!.tagName).toBe("SECTION");
    const panel = classes(primer!);
    for (const token of ["flex", "flex-col", "gap-1", "rounded-xl", "border", "border-muted", "bg-seat", "p-3"]) {
      expect([token, panel.includes(token)]).toEqual([token, true]);
    }
    expect(within(primer!).getByRole("heading", { level: 2 }).textContent).toBe("How a round works");

    const ol = primer!.querySelector("ol");
    expect(ol).not.toBeNull();
    expect([...ol!.children].map((el) => el.tagName)).toEqual(["LI", "LI", "LI"]);
    expect([...ol!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "The judge flips a green adjective.",
      "Everyone else plays the red noun that fits best.",
      "The judge picks a winner.",
    ]);

    const list = within(primer!).queryByRole("list", { name: "Examples of a green adjective and a red noun that could fit it" });
    expect(list).not.toBeNull();
    expect(list!.tagName).toBe("UL");
    const rows = [...list!.children];
    expect(rows.map((row) => row.tagName)).toEqual(["LI", "LI", "LI"]);
    expect(rows.map((row) => [...row.children].map((el) => el.getAttribute("data-kind") ?? (el.getAttribute("aria-hidden") === "true" ? "arrow" : el.tagName)))).toEqual([
      ["green", "arrow", "red"],
      ["green", "arrow", "red"],
      ["green", "arrow", "red"],
    ]);
    rows.forEach((row, index) => {
      const [green, arrow, red] = [...row.children] as [HTMLElement, HTMLElement, HTMLElement];
      expect(green.getAttribute("data-kind")).toBe("green");
      expect(red.getAttribute("data-kind")).toBe("red");
      expect([...green.children].map((el) => el.textContent)).toEqual(["GREEN", PAIRS[index]![0]]);
      expect([...red.children].map((el) => el.textContent)).toEqual(["RED", PAIRS[index]![1]]);
      expect(arrow.getAttribute("aria-hidden")).toBe("true");
      expect(arrow.textContent).toBe("→");
      expect(green.textContent).toBe(`GREEN ${PAIRS[index]![0]}`);
      expect(red.textContent).toBe(`RED ${PAIRS[index]![1]}`);
    });
    expect(primer!.textContent).toContain("Examples only. Your round's green cards come from the game.");
    expect(primer!.querySelectorAll("button, a, input, textarea, select, [tabindex]")).toHaveLength(0);
    v.unmount();
  });

  test("each chip shows GREEN or RED as visible text and differs by shape, fill and text tokens, not colour alone", () => {
    const v = render(<WritingPrimer />);
    const chips = [...v.container.querySelectorAll<HTMLElement>("[data-kind]")];
    expect(chips).toHaveLength(6);
    expect(chips.map((chip) => chip.getAttribute("data-kind"))).toEqual(["green", "red", "green", "red", "green", "red"]);
    for (const chip of chips) {
      const kind = chip.getAttribute("data-kind")!;
      const tokens = classes(chip);
      const label = [...chip.children][0]!;
      expect(label.textContent).toBe(kind === "green" ? "GREEN" : "RED");
      expect(classes(label)).not.toContain("sr-only");
      expect(chip.querySelectorAll(".sr-only")).toHaveLength(0);
      expect(tokens).toContain("text-sm");
      expect(tokens).toContain("font-semibold");
      if (kind === "green") {
        expect(tokens).toEqual(expect.arrayContaining(["bg-card-green", "text-card-green-text", "rounded-t-[26px]", "rounded-b-lg"]));
        expect(tokens).not.toContain("rounded-lg");
        expect(tokens).not.toContain("bg-card-red");
      } else {
        expect(tokens).toEqual(expect.arrayContaining(["bg-card-red", "text-card-red-text", "rounded-lg"]));
        expect(tokens).not.toContain("rounded-t-[26px]");
        expect(tokens).not.toContain("rounded-b-lg");
        expect(tokens).not.toContain("bg-card-green");
      }
    }
    v.unmount();
  });
});

describe("primer copy (P6)", () => {
  test("the catalogue has the title, three round lines, the list label, split green/red pairs and the examples-only note", () => {
    expect(primerKeys.sort()).toEqual([
      "write.primerExamplesOnly", "write.primerGreen1", "write.primerGreen2", "write.primerGreen3", "write.primerJudge",
      "write.primerPick", "write.primerPlay", "write.primerRed1", "write.primerRed2", "write.primerRed3", "write.primerSamples",
      "write.primerTitle",
    ]);
    for (const k of primerKeys) expect([k, copy(k)!.trim() !== ""]).toEqual([k, true]);
  });
  test("no primer value mentions the pack, family, adult or deck", () => {
    for (const k of primerKeys) expect([k, /pack|family|adult|deck/i.test(copy(k)!)]).toEqual([k, false]);
  });
  test("the split green/red pairs and the reworded examples-only note are the issue's, with no dead combined pair keys", () => {
    expect([
      copy("write.primerGreen1"), copy("write.primerGreen2"), copy("write.primerGreen3"),
      copy("write.primerRed1"), copy("write.primerRed2"), copy("write.primerRed3"),
    ]).toEqual(["Sticky", "Overrated", "Dangerous", "A melted popsicle", "The Mona Lisa", "A slip 'n slide"]);
    expect(copy("write.primerExamplesOnly")).toBe("Examples only. Your round's green cards come from the game.");
    for (const dead of ["write.primerPair1", "write.primerPair2", "write.primerPair3"]) expect([dead, dead in LAZY_COPY]).toEqual([dead, false]);
  });
});

describe("WriteIntro explainer and empty note (10.6 ruling A)", () => {
  test("renders the primer, two muted explainer lines and the empty note only when empty, in that order", async () => {
    const mod = await import("./writingPrimer");
    const WriteIntro = (mod as typeof mod & { WriteIntro?: (props: { empty: boolean }) => React.ReactNode }).WriteIntro;
    expect(WriteIntro, "WriteIntro is exported from the lazy writing module").toBeDefined();
    const Intro = WriteIntro!;
    const v = render(<Intro empty />);
    const primerEl = v.container.querySelector<HTMLElement>('[data-part="writing-primer"]')!;
    const paragraphs = [...v.container.querySelectorAll("p")].filter((p) => p.textContent !== "Examples only. Your round's green cards come from the game.");
    expect(paragraphs.map((p) => p.textContent)).toEqual([
      'Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV".',
      'Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".',
      "No cards yet. Add one below.",
    ]);
    for (const p of paragraphs) {
      expect(p.className).toContain("text-sm");
      expect(p.className).toContain("text-muted");
    }
    const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(primerEl.compareDocumentPosition(paragraphs[0]!) & FOLLOWS).toBeTruthy();
    expect(paragraphs[0]!.compareDocumentPosition(paragraphs[1]!) & FOLLOWS).toBeTruthy();
    expect(paragraphs[1]!.compareDocumentPosition(paragraphs[2]!) & FOLLOWS).toBeTruthy();
    v.unmount();
    const full = render(<Intro empty={false} />);
    expect(full.queryByText("No cards yet. Add one below.")).toBeNull();
    expect(full.getByText(/^Red cards are nouns you write/)).toBeDefined();
    expect(full.getByText(/^Green cards are adjectives or adjective phrases/)).toBeDefined();
  });

  test("the explainer and empty-note copy lives in lazyCopy and not in en.ts", () => {
    const copy = LAZY_COPY as Record<string, string>;
    expect(copy["write.redWhat"]).toBe('Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV".');
    expect(copy["write.greenWhat"]).toBe('Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".');
    expect(copy["write.empty"]).toBe("No cards yet. Add one below.");
    for (const key of ["write.redWhat", "write.greenWhat", "write.empty"]) expect(key in en, `${key} still in entry copy`).toBe(false);
  });
});
