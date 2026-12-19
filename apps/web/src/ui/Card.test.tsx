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
    expect(r.textContent).not.toContain("✓");
    expect(r.textContent).not.toContain("■");
    fireEvent.click(r);
    expect(picked).toBe(1);
    const off = card(render(<Card kind="red" text="Pizza" interactive onSelect={() => {}} />)) as HTMLButtonElement;
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(off.className).not.toContain("outline-[3px]");
  });

  // #236 C1: the kind glyph and the selection tick read as checkboxes, so no card draws them; the outline, the lift and
  // aria-checked carry selection.
  test("no red card, in any variant or state, draws a kind glyph or a tick", () => {
    for (const props of [{}, { interactive: true }, { interactive: true, selected: true }, { compact: true }, { interactive: true, compact: true, selected: true, pitch: "p" }]) {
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

  // C1 (#201, LLD 7 sections 7.4 and 9.1): the compact reveal row is one 44 px radio with the pitch inside it, the text
  // wraps and is never clamped, and it carries no owner or seat attribute (WC5).
  test("a compact reveal row is a 44 px radio with its pitch inside, wrapping and never clamped", () => {
    const pitch = "A pitch that runs on and on so that it has to wrap onto a second and a third line at a phone width";
    const v = render(<Card kind="red" text="Pizza" interactive compact pitch={pitch} submissionId="c_1" />);
    const r = card(v) as HTMLButtonElement;
    expect(r.getAttribute("role")).toBe("radio");
    const inside = r.querySelector("[data-pitch]");
    expect(inside?.textContent).toBe(pitch);
    expect(r.textContent).toContain("Pizza");
    expect(r.className).toContain("min-h-11");
    expect(r.className).not.toContain("min-h-[88px]");
    // §9.2 Legibility (#216 review): the row's text is 18 px with no className from the caller; the pitch is the 14 px floor.
    expect(r.className.split(" ")).toContain("text-lg");
    expect(inside?.className).toBe("text-sm");
    for (const el of [r, ...r.querySelectorAll("*")]) {
      expect(el.getAttribute("class") ?? "").not.toMatch(/line-clamp|truncate|text-ellipsis|overflow-hidden|max-h-/);
    }
    expect(r.className).toContain("whitespace-normal");
    expect(r.className).toContain("[overflow-wrap:anywhere]");
    expect(r.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
    // No pitch, no pitch slot; the static compact row (judgingWait) is not a radio.
    expect(card(render(<Card kind="red" text="Tacos" interactive compact />)).querySelector("[data-pitch]")).toBeNull();
    const still = card(render(<Card kind="red" text="Tacos" compact pitch="Yum" you />));
    expect(still.getAttribute("role")).toBeNull();
    expect(still.querySelector("[data-pitch]")?.textContent).toBe("Yum");
    expect(still.textContent).toContain("Yours");
    // Review (#216): the first line aligns its items to the start, so a wrapped long text never stretches the Yours chip into
    // a tall pill (happy-dom has no layout, so the class is the proof).
    const line = still.querySelector("[data-card-text]")!.parentElement!;
    expect(line.className.split(" ")).toContain("items-start");
    expect(line.contains(still.querySelector("[data-you]"))).toBe(true);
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
