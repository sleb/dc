import { describe, expect, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { Card } from "./Card";

// R9 (LLD 7 section 9.1): the structural card, before 5.8 audits contrast and focus.
const card = (v: ReturnType<typeof render>) => v.container.querySelector("[data-card]") as HTMLElement;

describe("Card", () => {
  test("red is a flat-topped rounded card with a RED chip and a kind glyph; green is a pill-top with GREEN", () => {
    const red = render(<Card kind="red" text="The DMV" />);
    const r = card(red);
    expect([r.getAttribute("data-kind"), r.getAttribute("data-shape")]).toEqual(["red", "rounded"]);
    expect(r.textContent).toContain("RED");
    expect(r.querySelector("[data-glyph]")).toBeNull();
    expect(r.className).toContain("rounded-lg");
    expect(r.className).not.toContain("rounded-" + "none");
    expect(r.className).toContain("min-h-[88px]");
    expect(r.className).toContain("whitespace-normal");
    expect(r.className).toContain("[overflow-wrap:anywhere]");
    // #198 slice-gate fix: Tailwind emits the legacy word-break utility after the anywhere utility, so keeping both made
    // the computed value break-word and let an 80-codepoint word widen the mobile layout viewport. Compose the old token
    // so the dead CSS rule leaves the entry.
    expect(r.className).not.toContain(["break", "words"].join("-"));
    expect(r.className).not.toContain("truncate");

    const green = render(<Card kind="green" text="Sticky" />);
    const g = card(green);
    expect([g.getAttribute("data-kind"), g.getAttribute("data-shape")]).toEqual(["green", "pill"]);
    expect(g.textContent).toContain("GREEN");
    expect(g.className).toContain("rounded-t-[26px]");
    expect(g.className).toContain("rounded-b-lg");
  });

  test("green never uses a full radius, in any state, so a wrapped line cannot clip", () => {
    for (const props of [{}, { interactive: true }, { interactive: true, selected: true }, { interactive: true, disabled: true }]) {
      const g = card(render(<Card kind="green" text="Sticky" {...props} />));
      expect(g.className).not.toMatch(/rounded[a-z-]*-full/);
      expect(g.className).toContain("rounded-t-[26px]");
    }
  });

  test("a result or podium card is static: no radio role and no aria-checked", () => {
    const v = render(<Card kind="green" text="Sticky" />);
    const r = card(v);
    expect(r.getAttribute("role")).toBeNull();
    expect(r.getAttribute("aria-checked")).toBeNull();
    expect(v.queryByRole("radio")).toBeNull();
  });

  test("an interactive hand or reveal card is a radio that reports selection and calls back", () => {
    let picked = 0;
    const v = render(<Card kind="red" text="Pizza" interactive selected onSelect={() => (picked += 1)} />);
    const r = card(v) as HTMLButtonElement;
    expect(r.getAttribute("role")).toBe("radio");
    expect(r.getAttribute("aria-checked")).toBe("true");
    expect(r.className).toContain("outline");
    expect(r.className).toContain("-translate-y-1");
    expect(r.className).toContain("outline-[3px]");
    expect(r.className).toContain("outline-offset-2");
    expect(r.className).toContain("outline-focus");
    // #277 T2: the selected hand/reveal card carries the focus-token outline and offset classes; planted controls
    // missing either class fail the same predicate.
    const selectedOutlineProblems = (className: string): string[] => {
      const tokens = className.split(/\s+/);
      return ["outline", "outline-[3px]", "outline-offset-2", "outline-focus"].filter((name) => !tokens.includes(name));
    };
    expect(selectedOutlineProblems(r.className)).toEqual([]);
    expect(selectedOutlineProblems("outline outline-[3px] -translate-y-1")).toEqual(["outline-offset-2", "outline-focus"]);
    expect(r.textContent).not.toContain("✓");
    expect(r.textContent).not.toContain("■");
    fireEvent.click(r);
    expect(picked).toBe(1);
    const off = card(render(<Card kind="red" text="Pizza" interactive onSelect={() => {}} />)) as HTMLButtonElement;
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(off.className).not.toContain("outline-[3px]");
    expect(off.className).not.toContain("outline-offset-2");
    expect(off.className).not.toContain("outline-focus");
  });

  // #236 C1: the kind glyph and the selection tick read as checkboxes, so no card draws them; the outline, the lift and
  // aria-checked carry selection.
  test("no red card, in any variant or state, draws a kind glyph or a tick", () => {
    for (const props of [{}, { interactive: true }, { interactive: true, selected: true }, { compact: true }, { interactive: true, compact: true, selected: true }]) {
      const r = card(render(<Card kind="red" text="Pizza" {...props} />));
      expect(r.querySelector("[data-glyph]")).toBeNull();
      expect(r.textContent).not.toMatch(/[■●✓]/);
    }
  });

  test("you adds the Yours chip; disabled is disabled and reports its state", () => {
    const v = render(<Card kind="red" text="Pizza" interactive you disabled />);
    const r = card(v) as HTMLButtonElement;
    expect(r.textContent).toContain("Yours");
    expect(r.disabled).toBe(true);
    expect(r.getAttribute("aria-checked")).toBe("false");
  });

  // C1 (#201, #239, LLD 7 sections 7.4 and 9.1): the compact reveal row is one 44 px radio with its text and Yours chip,
  // wrapping and never clamped, with no inline pitch slot (the reveal screens draw the quote outside the card), and it
  // carries no owner or seat attribute (WC5).
  test("a compact reveal row is a 44 px radio with no inline pitch slot, wrapping and never clamped", () => {
    const planted = { kind: "red", text: "Pizza", compact: true, interactive: true, pitch: "A planted pitch that must not render inside the card" } as unknown as Parameters<typeof Card>[0];
    const v = render(<Card {...planted} submissionId="c_1" />);
    const r = card(v) as HTMLButtonElement;
    expect(r.getAttribute("role")).toBe("radio");
    expect(r.querySelector("[data-pitch]")).toBeNull();
    expect(r.textContent).not.toContain("planted pitch");
    expect(r.textContent).toContain("Pizza");
    expect(r.className).toContain("min-h-11");
    expect(r.className).not.toContain("min-h-[88px]");
    // §9.2 Legibility (#216 review): the row's text is 18 px with no className from the caller; the quote outside is the 14 px floor.
    expect(r.className.split(" ")).toContain("text-lg");
    for (const el of [r, ...r.querySelectorAll("*")]) {
      expect(el.getAttribute("class") ?? "").not.toMatch(/line-clamp|truncate|text-ellipsis|overflow-hidden|max-h-/);
    }
    expect(r.className).toContain("whitespace-normal");
    expect(r.className).toContain("[overflow-wrap:anywhere]");
    expect(r.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
    const still = card(render(<Card kind="red" text="Tacos" compact you />));
    expect(still.getAttribute("role")).toBeNull();
    expect(still.querySelector("[data-pitch]")).toBeNull();
    expect(still.textContent).toContain("Yours");
    // Review (#216): the first line aligns its items to the start, so a wrapped long text never stretches the Yours chip into
    // a tall pill (happy-dom has no layout, so the class is the proof).
    const line = still.querySelector("[data-card-text]")!.parentElement!;
    expect(line.className.split(" ")).toContain("items-start");
    expect(line.contains(still.querySelector("[data-you]"))).toBe(true);
  });

  // #252: the compact card's first line shares the text and Yours chip; the chip must not shrink or wrap ("Y-o-u-r-s")
  // and the text must be allowed to take the remaining space and wrap inside the flex row (happy-dom has no layout).
  test("#252 a compact you card keeps the Yours chip inline and unshrunk all on one line beside shrinkable text", () => {
    const v = render(<Card kind="red" text="An apology typed in Notes" compact you />);
    const r = card(v);
    const line = r.querySelector("[data-card-text]")!.parentElement!;
    const text = r.querySelector("[data-card-text]") as HTMLElement;
    const chip = r.querySelector("[data-you]") as HTMLElement;
    expect(line.className.split(" ")).toContain("flex");
    expect(line.contains(text)).toBe(true);
    expect(line.contains(chip)).toBe(true);
    expect(text.className.split(" ")).toContain("min-w-0");
    expect(chip.className.split(" ")).toContain("shrink-0");
    expect(chip.className.split(" ")).toContain("whitespace-nowrap");
    const compactChipProblems = (chipClasses: string, textClasses: string): string[] => {
      const chipTokens = chipClasses.split(/\s+/).filter(Boolean);
      const textTokens = textClasses.split(/\s+/).filter(Boolean);
      const problems: string[] = [];
      if (!chipTokens.includes("shrink-0")) problems.push("chip can shrink");
      if (!chipTokens.includes("whitespace-nowrap")) problems.push("chip can wrap");
      if (!textTokens.includes("min-w-0")) problems.push("text cannot shrink");
      return problems;
    };
    expect(compactChipProblems("rounded-full bg-white/20 px-2 py-0.5", "min-w-0")).toContain("chip can shrink");
    expect(compactChipProblems("shrink-0 rounded-full bg-white/20 px-2 py-0.5", "min-w-0")).toContain("chip can wrap");
    expect(compactChipProblems("shrink-0 whitespace-nowrap rounded-full bg-white/20 px-2 py-0.5", "")).toContain("text cannot shrink");
    expect(compactChipProblems("shrink-0 whitespace-nowrap rounded-full bg-white/20 px-2 py-0.5", "min-w-0")).toEqual([]);
    // Without you, and the Hand's compact cards: no chip, one text span; the default card keeps the label over the text.
    const plainCompact = card(render(<Card kind="red" text="Pizza" compact />));
    expect(plainCompact.querySelector("[data-you]")).toBeNull();
    expect(plainCompact.querySelectorAll("[data-card-text]")).toHaveLength(1);
    const plain = card(render(<Card kind="red" text="Pizza" />));
    expect(plain.querySelectorAll("[data-card-text]")).toHaveLength(1);
    expect(plain.querySelector("[data-card-text]")!.parentElement!.textContent).toContain("RED");
  });

  test("the default card keeps its 88 px floor and has no pitch slot (the hand, until #202)", () => {
    const r = card(render(<Card kind="red" text="Pizza" interactive />));
    expect(r.className).toContain("min-h-[88px]");
    expect(r.className).not.toContain("min-h-11");
    expect(r.querySelector("[data-pitch]")).toBeNull();
  });

  test("no owner is an input: the card knows only its kind and text", () => {
    const v = render(<Card kind="red" text="Pizza" />);
    expect(v.container.textContent).not.toContain("Name");
    expect(v.container.querySelector("[data-owner]")).toBeNull();
  });
});
