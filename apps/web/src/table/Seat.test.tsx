import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { pid } from "../../test/tableFixtures";
import { Seat } from "./Seat";
import { compactMarks } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { SEAT_LINES_PX } from "./slots";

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

describe("judge spotlight (V9, #222)", () => {
  test("the judge is spotlit while submitting and judging, at both densities, and never elsewhere", () => {
    for (const density of ["full", "compact"] as const) {
      const avatarOf = (li: HTMLElement) => li.querySelector<HTMLElement>("[data-avatar]")!;
      const tileOf = (li: HTMLElement) => li.querySelector<HTMLElement>("[data-seat-tile]")!;
      for (const base of ["submitting", "judging"] as const) {
        const { container } = render(<ol><Seat seat={model({ isJudge: true })} base={base} at={{ x: 14, y: 88 }} density={density} /></ol>);
        const li = container.querySelector<HTMLElement>("li[data-seat]")!;
        expect([density, base, li.getAttribute("data-spotlight")]).toEqual([density, base, "judge"]);
        expect(avatarOf(li).className.split(/\s+/)).toContain("border-ring-j");
        expect(avatarOf(li).className).toContain("avatar-tile");
        expect(avatarOf(li).style.width).toBe(density === "full" ? "40px" : "32px");
        expect(tileOf(li).className).not.toMatch(/\bring-[vj]\b/);
        expect(li.className).not.toMatch(/(^|\s)ring-/);
        if (density === "compact") {
          expect(li.className.split(/\s+/)).toContain("border-muted");
          expect(li.className).not.toMatch(/\bborder-(?:focus|fg|ring-[vj])\b/);
        }
      }
      const { container } = render(<ol><Seat seat={model({ isJudge: true })} base="writing" at={{ x: 14, y: 88 }} density={density} /></ol>);
      const nonRound = container.querySelector<HTMLElement>("li[data-seat]")!;
      expect(nonRound.getAttribute("data-spotlight")).toBeNull();
      expect(avatarOf(nonRound).className.split(/\s+/)).toContain("border-tile-frame");
      expect(avatarOf(nonRound).className).not.toContain("border-ring-j");
      const plain = render(<ol><Seat seat={model()} base="judging" at={{ x: 14, y: 88 }} density={density} /></ol>);
      const plainLi = plain.container.querySelector<HTMLElement>("li[data-seat]")!;
      expect(plainLi.getAttribute("data-spotlight")).toBeNull();
      expect(avatarOf(plainLi).className.split(/\s+/)).toContain("border-tile-frame");
      // A judge who left keeps no spotlight (review 4908998656); the compact plate keeps the muted border and the avatar its frame.
      const gone = render(<ol><Seat seat={model({ isJudge: true, status: "left", departure: { round: 2, withdrawn: false } })} base="judging" at={{ x: 14, y: 88 }} density={density} /></ol>);
      const left = gone.container.querySelector<HTMLElement>("li[data-seat]")!;
      expect([density, left.getAttribute("data-spotlight")]).toEqual([density, null]);
      expect(avatarOf(left).className.split(/\s+/)).toContain("border-tile-frame");
      expect(avatarOf(left).className).not.toContain("border-ring");
      if (density === "compact") {
        expect(left.className.split(/\s+/)).toContain("border-muted");
        expect(left.className).not.toMatch(/\bring-/);
      } else {
        expect(left.className).not.toMatch(/(^|\s)ring-/);
        expect(tileOf(left).className).not.toContain("ring-");
      }
    }
  });
  test("the viewer wins the avatar ring when the viewer is the judge, at both densities (#222)", () => {
    for (const density of ["full", "compact"] as const) {
      for (const base of ["submitting", "judging"] as const) {
        const { container } = render(<ol><Seat seat={model({ isViewer: true, isJudge: true })} base={base} at={{ x: 14, y: 88 }} density={density} /></ol>);
        const li = container.querySelector<HTMLElement>("li[data-seat]")!;
        expect([density, base, li.getAttribute("data-spotlight")]).toEqual([density, base, "judge"]);
        expect(li.hasAttribute("data-viewer")).toBe(true);
        const avatar = li.querySelector<HTMLElement>("[data-avatar]")!;
        const classes = avatar.className.split(/\s+/);
        expect(classes).toContain("border-ring-v");
        expect(classes).not.toContain("border-ring-j");
        expect(classes).not.toContain("border-tile-frame");
        expect(li.querySelector<HTMLElement>("[data-seat-tile]")!.className).not.toMatch(/\bring-[vj]\b/);
        if (density === "compact") {
          expect(li.className.split(/\s+/)).toContain("border-muted");
          expect(li.className).not.toMatch(/\bring-/);
        } else {
          expect(li.className).not.toMatch(/(^|\s)ring-/);
        }
      }
      const { container } = render(<ol><Seat seat={model({ isViewer: true, isJudge: true })} base="writing" at={{ x: 14, y: 88 }} density={density} /></ol>);
      const outside = container.querySelector<HTMLElement>("li[data-seat]")!;
      expect(outside.getAttribute("data-spotlight")).toBeNull();
      expect(outside.querySelector<HTMLElement>("[data-avatar]")!.className.split(/\s+/)).toContain("border-ring-v");
    }
  });
});

// #196 V3: the full seat is a transparent outer box holding a centred stack of a 40 px framed avatar tile (the viewer or
// judge ring is the animated avatar tile's own border, #222), a name/score plate, a 2-line caption bubble and visible
// Judge/Leader/Host chips; every text block keeps its own bg-seat surface so text contrast over the green felt is held.
describe("full seat (#196, V3)", () => {
  const full = (seat: SeatModel, base: Base) => {
    const { container } = render(<ol><Seat seat={seat} base={base} at={{ x: 50, y: 83 }} density="full" /></ol>);
    return container.querySelector<HTMLElement>("li[data-seat]")!;
  };
  const outerProblems = (className: string): string[] => {
    const tokens = className.split(/\s+/);
    const problems: string[] = [];
    if (tokens.includes("bg-seat")) problems.push("bg-seat");
    if (tokens.some((t) => t === "border" || t.startsWith("border-"))) problems.push("border");
    if (tokens.some((t) => t.startsWith("rounded"))) problems.push("rounded");
    if (tokens.some((t) => t.startsWith("ring-"))) problems.push("ring");
    return problems;
  };
  test("the outer seat is transparent: no bg-seat, card border, rounded box or outer ring; planted control fails", () => {
    const li = full(model({ isViewer: true }), "lobby");
    expect(li.dataset["density"]).toBe("full");
    expect(li.style.height).toBe("7.5rem");
    expect(outerProblems(li.className)).toEqual([]);
    expect(outerProblems(`${li.className} bg-seat rounded-lg border ring-2`)).toEqual(expect.arrayContaining(["bg-seat", "border", "rounded", "ring"]));
  });
  test("the tile wraps a 40 px avatar whose own border carries the viewer or spotlight ring; an ordinary avatar keeps the tile frame (#222)", () => {
    const plain = full(model(), "judging");
    const tile = plain.querySelector<HTMLElement>("[data-seat-tile]")!;
    const avatar = tile.querySelector<HTMLElement>("[data-avatar]")!;
    expect(avatar).not.toBeNull();
    expect(tile.contains(avatar)).toBe(true);
    expect(avatar.style.width).toBe("40px");
    expect(avatar.style.height).toBe("40px");
    expect(tile.className).not.toContain("ring-");
    expect(tile.className).toContain("relative");
    expect(avatar.className.split(/\s+/)).toContain("border-tile-frame");
    expect(avatar.className).not.toMatch(/\bborder-ring-[vj]\b/);
    const viewer = full(model({ isViewer: true }), "lobby");
    expect(viewer.querySelector<HTMLElement>("[data-seat-tile]")!.className).not.toContain("ring-");
    expect(viewer.querySelector<HTMLElement>("[data-avatar]")!.className.split(/\s+/)).toContain("border-ring-v");
    expect(viewer.querySelector<HTMLElement>("[data-avatar]")!.className).not.toContain("border-tile-frame");
    expect(viewer.className).not.toMatch(/(^|\s)ring-/);
    expect(viewer.hasAttribute("data-viewer")).toBe(true);
    for (const base of ["submitting", "judging"] as const) {
      const judge = full(model({ isJudge: true, slot: 2 }), base);
      expect(judge.querySelector<HTMLElement>("[data-seat-tile]")!.className).not.toContain("ring-");
      expect(judge.querySelector<HTMLElement>("[data-avatar]")!.className.split(/\s+/)).toContain("border-ring-j");
      expect(judge.querySelector<HTMLElement>("[data-avatar]")!.className).not.toContain("border-tile-frame");
      expect(judge.className).not.toMatch(/(^|\s)ring-/);
      expect(judge.getAttribute("data-spotlight")).toBe("judge");
      expect(judge.dataset["slot"]).toBe("2");
    }
  });
  test("plate, caption bubble and visible badge chips keep their own bg-seat surfaces and line heights", () => {
    const li = full(model({ isJudge: true, leader: true, isHost: true, talk: "Nice", status: "writing" }), "submitting");
    const name = li.querySelector<HTMLElement>("[data-seat-name]")!;
    const score = li.querySelector<HTMLElement>("[data-score]")!;
    expect(name.textContent).toContain("Quinn");
    expect(score.textContent).toBe("Score 3");
    expect(name.parentElement!.contains(score)).toBe(true);
    expect(name.parentElement!.className).toContain("bg-seat");
    expect(name.parentElement!.style.height).toBe("16px");
    const caption = li.querySelector<HTMLElement>("[data-caption]")!;
    expect(caption.textContent).toBe("Nice");
    expect(caption.hasAttribute("data-talk")).toBe(true);
    expect(caption.className).toContain("line-clamp-2");
    expect(caption.className).not.toContain("line-clamp-" + "3");
    expect(caption.className).toContain("bg-seat");
    expect(caption.className).toContain("text-[10px]");
    expect(caption.className).toContain("leading-3");
    // #196 review: no horizontal padding on the 79.2 px bubble, so Removed, card withdrawn fits two lines in Chromium.
    expect(caption.className).not.toMatch(/(^|\s)px-/);
    expect(caption.parentElement!.style.height).toBe(`${SEAT_LINES_PX.caption}px`);
    const badges = li.querySelector<HTMLElement>("[data-badges]")!;
    expect([...badges.children].map((b) => b.textContent)).toEqual(["Judge", "Leader", "Host"]);
    for (const badge of [...badges.children] as HTMLElement[]) {
      expect(badge.className).not.toContain("sr-only");
      expect(badge.className).toContain("bg-seat");
      expect(badge.className).toContain("leading-3");
    }
    expect(badges.className).toContain("flex-wrap");
    expect(badges.className).toContain("overflow-hidden");
    expect(badges.style.height).toBe(`${SEAT_LINES_PX.badges}px`);
  });
  test("the meter and caption share the 36 px slot; a departed seat fades only the avatar and keeps its text opaque", () => {
    const progress = { saved: { red: 4, green: 0 }, target: { red: 10, green: 0 } } as unknown as SeatModel["progress"];
    const writing = full(model({ status: "writing", progress }), "writing");
    expect(writing.querySelector("[role='meter']")!.getAttribute("aria-valuenow")).toBe("4");
    expect(writing.querySelector<HTMLElement>("[data-caption]")!.className).toContain("line-clamp-2");
    const gone = full(model({ isJudge: true, leader: true, isHost: true, status: "left", departure: { round: 2, withdrawn: true } }), "judging");
    expect(gone.hasAttribute("data-departed")).toBe(true);
    expect(gone.querySelector<HTMLElement>("[data-avatar-fade]")!.className).toContain("opacity-60");
    expect(gone.querySelector<HTMLElement>("[data-avatar-fade]")!.className).toContain("grayscale");
    expect(gone.querySelector<HTMLElement>("[data-seat-tile]")!.className).not.toContain("opacity");
    expect(gone.querySelector("[data-caption]")!.textContent).toBe("Left, card withdrawn");
    for (const sel of ["[data-seat-name]", "[data-score]", "[data-caption]", "[data-badge]"]) {
      const el = gone.querySelector<HTMLElement>(sel)!;
      expect(el).not.toBeNull();
      for (let n: HTMLElement | null = el; n !== null && n !== gone; n = n.parentElement) expect(n.className).not.toMatch(/(^|\s)opacity-/);
    }
    expect(gone.querySelector("[data-facedown], [data-pool-facedown]")).toBeNull();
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
  test("the viewer has the avatar ring and '(you)' in text; the plate keeps its neutral frame (#222)", () => {
    const li = compact(model({ isViewer: true }), "lobby");
    expect(li.className.split(/\s+/)).toContain("border-muted");
    expect(li.className).not.toMatch(/\bring-/);
    expect(li.className).not.toMatch(/\bborder-(?:focus|fg)\b/);
    expect(li.querySelector<HTMLElement>("[data-seat-tile]")!.className).not.toMatch(/\bring-[vj]\b/);
    const avatar = li.querySelector<HTMLElement>("[data-avatar]")!;
    expect(avatar.className.split(/\s+/)).toContain("border-ring-v");
    expect(avatar.className).not.toContain("border-tile-frame");
    expect(avatar.style.width).toBe("32px");
    expect(li.querySelector("[data-seat-name]")!.textContent).toContain("(you)");
    expect(li.hasAttribute("data-viewer")).toBe(true);
  });
  test("an ordinary compact avatar keeps the tile frame and the plate its neutral border; a judge's avatar carries the judge ring in a round (#222)", () => {
    const plain = compact(model(), "submitting");
    expect(plain.className.split(/\s+/)).toContain("border-muted");
    expect(plain.className).not.toMatch(/\bring-/);
    const plainAvatar = plain.querySelector<HTMLElement>("[data-avatar]")!;
    expect(plainAvatar.className.split(/\s+/)).toContain("border-tile-frame");
    expect(plainAvatar.className).not.toMatch(/\bborder-ring-[vj]\b/);
    const judge = compact(model({ isJudge: true }), "judging");
    expect(judge.querySelector<HTMLElement>("[data-avatar]")!.className.split(/\s+/)).toContain("border-ring-j");
    expect(judge.querySelector<HTMLElement>("[data-avatar]")!.className).not.toContain("border-tile-frame");
    expect(judge.className.split(/\s+/)).toContain("border-muted");
    expect(judge.className).not.toMatch(/\bring-/);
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
    const meter = writing.querySelector<HTMLElement>("[role='meter']")!;
    expect(meter.getAttribute("aria-valuenow")).toBe("4");
    // #196 review: the compact plate keeps its 4 px meter even though Seat.tsx passes the height as a literal.
    expect(meter.style.height).toBe("4px");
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
  test("compactMarks maps public state to crown, check, gone, leader, host and late (#181, #219)", () => {
    const none = { crown: false, check: false, gone: false, leader: false, host: false, late: false };
    expect(compactMarks(model({ isJudge: true }), "judging")).toEqual({ ...none, crown: true });
    expect(compactMarks(model({ played: true }), "submitting")).toEqual({ ...none, check: true });
    expect(compactMarks(model({ played: true }), "judging")).toEqual(none);
    expect(compactMarks(model({ status: "ready" }), "writing")).toEqual({ ...none, check: true });
    expect(compactMarks(model({ status: "left", played: true, isJudge: true, leader: true, isHost: true, sittingOut: true }), "submitting")).toEqual({ ...none, gone: true });
    expect(compactMarks(model({ leader: true }), "lobby")).toEqual({ ...none, leader: true });
    expect(compactMarks(model({ isHost: true }), "lobby")).toEqual({ ...none, host: true });
    expect(compactMarks(model({ status: "writing" }), "submitting")).toEqual({ ...none, late: true });
    expect(compactMarks(model({ status: "writing" }), "judging")).toEqual({ ...none, late: true });
    expect(compactMarks(model({ status: "writing" }), "writing")).toEqual(none);
    expect(compactMarks(model({ sittingOut: true }), "writing")).toEqual({ ...none, late: true });
    expect(compactMarks(model({ leader: true, isHost: true, isJudge: true, talk: "Hmm" }), "judging")).toEqual({ ...none, crown: true, leader: true, host: true });
    expect(Object.keys(compactMarks(model(), "submitting")).sort()).toEqual(["check", "crown", "gone", "host", "late", "leader"]);
  });
});

// #219 M2: the leader, host and late-joiner chips on the compact plate. Visible, aria-hidden, one row in the bottom marker zone;
// the screen-reader badges, the caption and the title are unchanged, and the full seat has no chips.
describe("compact seat leader, host and late-joiner chips (#219, M2)", () => {
  const chips = (li: HTMLElement) => [...li.querySelectorAll("[data-marks] [data-glyph]")];
  test("a leader, a host and a late joiner each show one aria-hidden chip, in that order, beside the unchanged text", () => {
    const li = compact(model({ leader: true, isHost: true, status: "writing" }), "submitting");
    expect(chips(li).map((c) => [c.getAttribute("data-glyph"), c.getAttribute("aria-hidden"), c.textContent])).toEqual([
      ["leader", "true", "\u2605"], ["host", "true", "\u2302"], ["late", "true", "+"],
    ]);
    expect(li.querySelector("[data-marks]")!.getAttribute("aria-live")).toBeNull();
    expect(li.querySelector("[data-marks] [role]")).toBeNull();
    expect([...li.querySelectorAll("[data-badge]")].map((b) => [b.textContent, b.className.includes("sr-only")])).toEqual([["Leader", true], ["Host", true]]);
    expect(li.querySelector("[data-caption]")!.textContent).toBe("Dealt in next round");
    expect(li.getAttribute("title")).toBe("Quinn, Leader, Host, Dealt in next round");
  });
  test("each chip alone, and a seat with none has no chip row", () => {
    expect(chips(compact(model({ leader: true }), "lobby")).map((c) => c.getAttribute("data-glyph"))).toEqual(["leader"]);
    expect(chips(compact(model({ isHost: true }), "lobby")).map((c) => c.getAttribute("data-glyph"))).toEqual(["host"]);
    expect(chips(compact(model({ sittingOut: true }), "writing")).map((c) => c.getAttribute("data-glyph"))).toEqual(["late"]);
    expect(compact(model(), "lobby").querySelector("[data-marks]")).toBeNull();
  });
  test("a late joiner who is talking keeps the chip; the caption and title say the emote", () => {
    const li = compact(model({ status: "writing", talk: "Hello" }), "submitting");
    expect(chips(li).map((c) => c.getAttribute("data-glyph"))).toEqual(["late"]);
    expect(li.querySelector("[data-caption]")!.textContent).toBe("Hello");
  });
  test("a departed seat has no chips, and the crown, check and cross stay on the tile corner", () => {
    const gone = compact(model({ leader: true, isHost: true, status: "left", departure: { round: 1, withdrawn: false } }), "judging");
    expect(gone.querySelector("[data-marks]")).toBeNull();
    const judge = compact(model({ isJudge: true, leader: true }), "judging");
    expect(judge.querySelector("[data-seat-tile] [data-glyph='crown']")).not.toBeNull();
    expect(judge.querySelector("[data-seat-tile] [data-marks]")).toBeNull();
    expect(chips(judge).map((c) => c.getAttribute("data-glyph"))).toEqual(["leader"]);
  });
  test("the full seat draws no chips, and the compact plate no longer clips its overflow", () => {
    const { container } = render(<ol><Seat seat={model({ leader: true, isHost: true })} base="lobby" at={{ x: 14, y: 88 }} density="full" /></ol>);
    expect(container.querySelector("[data-marks]")).toBeNull();
    expect(compact(model({ leader: true }), "lobby").className).not.toContain("overflow-hidden");
  });
  test("a writing seat keeps the DOM order tile, name, score, badges, caption, meter, with the meter placed visually over the tile's foot", () => {
    const progress = { saved: { red: 4, green: 0 }, target: { red: 10, green: 0 } } as unknown as SeatModel["progress"];
    const li = compact(model({ status: "writing", progress, isHost: true }), "writing");
    const order = [...li.children].map((c) => c.hasAttribute("data-seat-tile") ? "tile" : c.querySelector("[role='meter']") !== null ? "meter" : c.hasAttribute("data-marks") ? "marks" : c.hasAttribute("data-badges") ? "badges" : c.hasAttribute("data-caption") ? "caption" : "text");
    expect(order).toEqual(["tile", "text", "text", "badges", "caption", "meter", "marks"]);
    expect(li.querySelector("[role='meter']")!.parentElement!.className).toContain("absolute");
    expect(chips(li).length).toBe(1);
  });
});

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
    // #203 B4: the visible bubble is the table's layer, not the plate's: the plate adds no bubble, live region or role.
    expect(talking.querySelector("[data-talk-bubble]")).toBeNull();
    expect(talking.querySelector("[aria-live], [role='status'], [role='alert'], [role='log']")).toBeNull();
    const gone = compact(model({ status: "removed", departure: { round: 2, withdrawn: false }, talk: "Hurry up" }), "judging");
    expect(gone.querySelector("[data-caption]")!.textContent).toBe("Removed");
    expect(gone.getAttribute("title")).toContain("Removed");
    expect(gone.getAttribute("title")).not.toContain("Hurry up");
    expect(gone.querySelector("[data-talk]")).toBeNull();
  });
});
