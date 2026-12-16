import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { pid } from "../../test/tableFixtures";
import { Seat } from "./Seat";
import { compactMarks } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";

// #179 C1 to C4 (LLD 7 section 7.1a, Seat model): the compact plate for N 6 to 10. Every state has a text signal that is neither
// colour nor motion: a visible glyph (crown, check) where there is one, always screen-reader text and a `title`.
const model = (o: Partial<SeatModel> = {}): SeatModel => ({
  id: pid(1), name: "Quinn", score: 3, status: "active", joinOrder: 1, isHost: false, isJudge: false, isViewer: false, leader: false,
  departure: null, progress: null, slot: 1, played: false, sittingOut: false, talk: null, ...o,
});
const compact = (seat: SeatModel, base: Base) => {
  const { container } = render(<ol><Seat seat={seat} base={base} at={{ x: 14, y: 88 }} density="compact" /></ol>);
  return container.querySelector<HTMLElement>("li[data-seat]")!;
};

describe("judge spotlight (V9)", () => {
  test("the judge is spotlit while submitting and judging, at both densities, and never elsewhere", () => {
    for (const density of ["full", "compact"] as const) {
      for (const base of ["submitting", "judging"] as const) {
        const { container } = render(<ol><Seat seat={model({ isJudge: true })} base={base} at={{ x: 14, y: 88 }} density={density} /></ol>);
        const li = container.querySelector<HTMLElement>("li[data-seat]")!;
        expect([density, base, li.getAttribute("data-spotlight")]).toEqual([density, base, "judge"]);
        expect(li.className).toContain("ring-fg");
      }
      const { container } = render(<ol><Seat seat={model({ isJudge: true })} base="writing" at={{ x: 14, y: 88 }} density={density} /></ol>);
      expect(container.querySelector("li[data-seat]")!.getAttribute("data-spotlight")).toBeNull();
      const plain = render(<ol><Seat seat={model()} base="judging" at={{ x: 14, y: 88 }} density={density} /></ol>);
      expect(plain.container.querySelector("li[data-seat]")!.getAttribute("data-spotlight")).toBeNull();
      // A judge who left keeps no spotlight (review 4908998656) and falls back to the muted border.
      const gone = render(<ol><Seat seat={model({ isJudge: true, status: "left", departure: { round: 2, withdrawn: false } })} base="judging" at={{ x: 14, y: 88 }} density={density} /></ol>);
      const left = gone.container.querySelector("li[data-seat]")!;
      expect([density, left.getAttribute("data-spotlight")]).toEqual([density, null]);
      expect(left.className).toContain("border-muted");
      expect(left.className).not.toContain("ring-fg");
    }
  });
});

describe("compact seat (C1)", () => {
  test("a plate with a glyph tile, name, score, caption text, sized by the one compact size", () => {
    const li = compact(model(), "writing");
    expect(li.dataset["density"]).toBe("compact");
    expect(li.style.width).toBe("3.5rem");
    expect(li.style.height).toBe("4rem");
    expect(li.querySelector("[data-seat-tile] svg, [data-seat-tile] [aria-hidden='true']")).not.toBeNull();
    expect(li.querySelector("[data-seat-name]")!.textContent).toContain("Quinn");
    expect(li.querySelector("[data-score]")!.textContent).toBe("Score 3");
    expect(li.querySelector("[data-caption]")!.textContent).toBe("Writing");
    expect(li.querySelector("[data-caption]")!.className).toContain("sr-only");
    expect(li.getAttribute("title")).toContain("Quinn");
    expect(li.getAttribute("title")).toContain("Writing");
  });
  test("the viewer has the focus ring and '(you)' in text", () => {
    const li = compact(model({ isViewer: true }), "lobby");
    expect(li.className).toContain("ring-focus");
    expect(li.querySelector("[data-seat-name]")!.textContent).toContain("(you)");
    expect(li.hasAttribute("data-viewer")).toBe(true);
  });
  test("a departed seat fades the avatar, shows a cross glyph and keeps its text", () => {
    const li = compact(model({ status: "left", departure: { round: 2, withdrawn: true } }), "judging");
    expect(li.hasAttribute("data-departed")).toBe(true);
    expect(li.querySelector("[data-avatar-fade]")!.className).toContain("opacity-60");
    expect(li.querySelector("[data-seat-tile]")!.className).not.toContain("opacity");
    expect(li.querySelector("[data-caption]")!.textContent).toBe("Left, card withdrawn");
    expect(li.getAttribute("title")).toContain("Left, card withdrawn");
    expect(li.querySelector("[data-glyph]")!.getAttribute("data-glyph")).toBe("gone");
    expect(li.querySelector("[data-glyph]")!.getAttribute("aria-hidden")).toBe("true");
    expect(li.querySelector("[data-glyph]")!.textContent).toBe("\u2715");
    expect(li.querySelector("[data-facedown]")).toBeNull();
    const removed = compact(model({ status: "removed", departure: { round: 2, withdrawn: false } }), "judging");
    expect(removed.querySelector("[data-glyph='gone']")).not.toBeNull();
    expect(removed.querySelector("[data-caption]")!.textContent).toBe("Removed");
    expect(removed.getAttribute("title")).toContain("Removed");
  });
});

describe("compact seat markers (C2, C3, C4)", () => {
  test("C2 the judge has an aria-hidden crown and an sr-only Judge badge", () => {
    const li = compact(model({ isJudge: true }), "submitting");
    const crown = li.querySelector("[data-glyph='crown']")!;
    expect(crown.getAttribute("aria-hidden")).toBe("true");
    const badge = li.querySelector("[data-badge='judge']")!;
    expect(badge.textContent).toBe("Judge");
    expect(badge.className).toContain("sr-only");
    expect(li.getAttribute("title")).toContain("Judge");
    expect(li.querySelector("[data-glyph='check']")).toBeNull();
  });
  test("C3 a seat that has played shows a check, an outline, sr-only Played and a title, with no face-down marker on the seat (#181)", () => {
    const li = compact(model({ played: true }), "submitting");
    expect(li.querySelector("[data-glyph='check']")!.getAttribute("aria-hidden")).toBe("true");
    expect(li.querySelector("[data-outline]")!.className).toContain("ring-2");
    expect(li.querySelector("[data-caption]")!.textContent).toBe("Played");
    expect(li.getAttribute("title")).toContain("Played");
    expect(li.querySelector("[data-facedown]")).toBeNull();
    expect(li.querySelector("[data-pool-facedown]")).toBeNull();
  });
  test("C3 no face-down marker on either density while judging, for a departed seat or submitting; a seat still choosing has no check", () => {
    const full = (seat: SeatModel, base: Base) => {
      const { container } = render(<ol><Seat seat={seat} base={base} at={{ x: 14, y: 88 }} density="full" /></ol>);
      return container.querySelector<HTMLElement>("li[data-seat]")!;
    };
    for (const li of [
      full(model({ played: true }), "submitting"),
      compact(model({ played: true }), "submitting"),
      compact(model({ played: true }), "judging"),
      compact(model({ played: true, departure: { round: 1, withdrawn: false } }), "submitting"),
    ]) {
      expect(li.querySelector("[data-facedown]")).toBeNull();
    }
    const fullPlayed = full(model({ played: true }), "submitting");
    expect(fullPlayed.querySelector("[data-caption]")!.textContent).toBe("Played");
    expect(fullPlayed.querySelector("[data-caption]")!.textContent).not.toBe("");
    const choosing = compact(model(), "submitting");
    expect(choosing.querySelector("[data-glyph]")).toBeNull();
    expect(choosing.querySelector("[data-caption]")!.textContent).toBe("Choosing");
  });
  test("C4 finished writing shows a check and sr-only text; writing shows the caption and the meter", () => {
    const done = compact(model({ status: "ready" }), "writing");
    expect(done.querySelector("[data-glyph='check']")).not.toBeNull();
    expect(done.querySelector("[data-caption]")!.textContent).toBe("Finished writing");
    const progress = { saved: { red: 4, green: 0 }, target: { red: 10, green: 0 } } as unknown as SeatModel["progress"];
    const writing = compact(model({ status: "writing", progress }), "writing");
    expect(writing.querySelector("[data-caption]")!.textContent).toBe("Writing 4 of 10");
    expect(writing.querySelector("[role='meter']")!.getAttribute("aria-valuenow")).toBe("4");
    expect(compact(model({ status: "writing", progress }), "judging").querySelector("[role='meter']")).toBeNull();
  });
  test("C4 leader, host and a late joiner are said in text and in the title", () => {
    const li = compact(model({ leader: true, isHost: true }), "judging");
    expect([...li.querySelectorAll("[data-badge]")].map((b) => [b.textContent, b.className.includes("sr-only")])).toEqual([["Leader", true], ["Host", true]]);
    expect(li.getAttribute("title")).toContain("Leader");
    expect(li.getAttribute("title")).toContain("Host");
    const late = compact(model({ status: "writing" }), "submitting");
    expect(late.querySelector("[data-caption]")!.textContent).toBe("Dealt in next round");
    expect(late.getAttribute("title")).toContain("Dealt in next round");
  });
  test("compactMarks maps public state to crown, check and gone only; the face-down marker is gone (#181)", () => {
    expect(compactMarks(model({ isJudge: true }), "judging")).toEqual({ crown: true, check: false, gone: false });
    expect(compactMarks(model({ played: true }), "submitting")).toEqual({ crown: false, check: true, gone: false });
    expect(compactMarks(model({ played: true }), "judging")).toEqual({ crown: false, check: false, gone: false });
    expect(compactMarks(model({ status: "ready" }), "writing")).toEqual({ crown: false, check: true, gone: false });
    expect(compactMarks(model({ status: "left", played: true, isJudge: true }), "submitting")).toEqual({ crown: false, check: false, gone: true });
    expect(Object.keys(compactMarks(model(), "submitting")).sort()).toEqual(["check", "crown", "gone"]);
  });
});

// #168 V2: the talk bubble on both densities, with text (never colour or motion) as the signal.
describe("talk bubble on a seat (#168)", () => {
  const full = (seat: SeatModel, base: Base) => {
    const { container } = render(<ol><Seat seat={seat} base={base} at={{ x: 50, y: 83 }} density="full" /></ol>);
    return container.querySelector<HTMLElement>("li[data-seat]")!;
  };

  test("a full seat shows talk in the caption slot and falls back to the public status when null or departed", () => {
    const talking = full(model({ status: "writing", talk: "Nice" }), "writing");
    expect(talking.querySelector("[data-caption]")!.textContent).toBe("Nice");
    expect(talking.querySelector("[data-talk]")).not.toBeNull();
    const fallback = full(model({ status: "writing", talk: null }), "writing");
    expect(fallback.querySelector("[data-caption]")!.textContent).toBe("Writing");
    expect(fallback.querySelector("[data-talk]")).toBeNull();
    const gone = full(model({ status: "left", departure: { round: 2, withdrawn: false }, talk: "Nice" }), "judging");
    expect(gone.querySelector("[data-caption]")!.textContent).toBe("Left");
    expect(gone.querySelector("[data-talk]")).toBeNull();
  });

  test("a compact plate keeps talk in screen-reader text and the title, and falls back for a departed seat", () => {
    const talking = compact(model({ status: "writing", talk: "Hurry up" }), "writing");
    expect(talking.querySelector("[data-caption]")!.textContent).toBe("Hurry up");
    expect(talking.querySelector("[data-caption]")!.className).toContain("sr-only");
    expect(talking.getAttribute("title")).toContain("Hurry up");
    expect(talking.querySelector("[data-talk]")).not.toBeNull();
    const gone = compact(model({ status: "removed", departure: { round: 2, withdrawn: false }, talk: "Hurry up" }), "judging");
    expect(gone.querySelector("[data-caption]")!.textContent).toBe("Removed");
    expect(gone.getAttribute("title")).toContain("Removed");
    expect(gone.getAttribute("title")).not.toContain("Hurry up");
    expect(gone.querySelector("[data-talk]")).toBeNull();
  });
});
