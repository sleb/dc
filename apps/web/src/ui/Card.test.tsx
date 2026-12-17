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
    expect(r.querySelector("[data-glyph]")).not.toBeNull();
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
    expect(r.getAttribute("data-state")).toBe("selected");
    expect(r.className).toContain("outline");
    expect(r.textContent).toContain("✓");
    fireEvent.click(r);
    expect(picked).toBe(1);
  });

  test("you adds the Yours chip; disabled is disabled and reports its state", () => {
    const v = render(<Card kind="red" text="Pizza" interactive you disabled />);
    const r = card(v) as HTMLButtonElement;
    expect(r.textContent).toContain("Yours");
    expect(r.disabled).toBe(true);
    expect(r.getAttribute("data-state")).toBe("disabled");
    expect(r.getAttribute("aria-checked")).toBe("false");
  });

  test("no owner is an input: the card knows only its kind and text", () => {
    const v = render(<Card kind="red" text="Pizza" />);
    expect(v.container.textContent).not.toContain("Name");
    expect(v.container.querySelector("[data-owner]")).toBeNull();
  });
});
