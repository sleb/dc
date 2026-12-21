import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { renderGame } from "../../test/game";
import { snap } from "../../test/fakes/fakeGameDeps";
import { pid, tableView, type TableViewOptions } from "../../test/tableFixtures";
import { ViewDocLooseSchema, type ViewDocLoose } from "@dc/contracts";
import { resetSessions } from "../session/sessionStore";
import { setReduceMotion } from "../lib/reduceMotion";
import { Screen } from "../ui/kit";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import * as spriteModule from "./sprite";
import { TableScene } from "./TableScene";

// A4/A5 (LLD 7 section 7.1a, #180): the framed pixel avatar is decorative (`aria-hidden`), plays one generic idle loop
// normally, and under reduced motion (the Me setting or the media query) renders one still frame with no animation class, no
// WAAPI animation, no timer, no animation frame and no `getAnimations()` call. Reduced motion suppresses one-shots and idle
// loops alike.
beforeEach(() => {
  resetSessions();
  setReduceMotion(false);
  localStorage.clear();
});
afterEach(() => {
  setReduceMotion(false);
  localStorage.clear();
});

async function scene(o: TableViewOptions) {
  const v = await renderGame(
    <TableScene header={<p>Header</p>}><Screen id="probe"><h1>Probe</h1></Screen></TableScene>,
    null,
  );
  await v.push(tableView(o));
  return v;
}
const avatars = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-avatar]")];
const bump = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;

describe("pixel avatar tile (A5, #180)", () => {
  test("renders an 8x8 crisp pixel sprite in a framed tile, hidden from assistive technology", async () => {
    const v = await scene({ n: 4, phase: "LOBBY" });
    const all = avatars(v.container);
    expect(all.length).toBe(4);
    for (const tile of all) {
      expect(tile.getAttribute("aria-hidden")).toBe("true");
      expect(tile.className).toContain("avatar-tile");
      expect(tile.className.split(/\s+/)).toContain(tile.closest("[data-seat]")!.hasAttribute("data-viewer") ? "border-ring-v" : "border-tile-frame");
      expect(tile.className).toContain("bg-tile");
      const svg = tile.querySelector("svg")!;
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
      expect(svg.getAttribute("viewBox")).toBe("0 0 8 8");
      const rects = [...svg.querySelectorAll("rect")];
      expect(rects.length).toBeGreaterThan(10);
      expect(new Set(rects.map((r) => r.getAttribute("fill"))).size).toBeGreaterThanOrEqual(3);
    }
    v.unmount();
  });

  // #222: the viewer and judge ring is the animated avatar tile's own 2 px border, so it moves with the sprite; the
  // border sits on the same element that carries the loop/one-shot transform classes, at both tile sizes.
  test("the avatar tile carries the viewer or judge ring as its own border class, otherwise the tile frame", () => {
    for (const size of [40, 32]) {
      const { container, unmount } = render(
        <>
          <Avatar id={pid(0)} size={size} />
          <Avatar id={pid(1)} size={size} ring="viewer" />
          <Avatar id={pid(2)} size={size} ring="judge" />
          <Avatar id={pid(3)} size={size} ring={null} />
        </>,
      );
      const tiles = avatars(container);
      expect(tiles.map((tile) => tile.style.width)).toEqual([`${size}px`, `${size}px`, `${size}px`, `${size}px`]);
      const classes = tiles.map((tile) => tile.className.split(/\s+/));
      for (const list of classes) expect(list).toContain("avatar-tile");
      for (const [i, border] of ["border-tile-frame", "border-ring-v", "border-ring-j", "border-tile-frame"].entries()) {
        expect(classes[i], `size ${size} border ${border}`).toContain(border);
        expect(tiles[i]!.className, `size ${size} loop class`).toContain("avatar-idle");
        expect(tiles[i]!.className.split(/\s+/), `size ${size} no other frame`).not.toContain(border === "border-tile-frame" ? "border-ring-v" : "border-tile-frame");
      }
      expect(tiles[0]!.className).not.toMatch(/\bborder-ring-[vj]\b/);
      expect(tiles[3]!.className).not.toMatch(/\bborder-ring-[vj]\b/);
      unmount();
    }
  });

  // #212 AV1-h: the three painted regions reach the DOM as three distinct fills (plus the background and the ink).
  test("a tile paints distinct background, skin, hair, shirt and ink fills from its palette", () => {
    const ids = Array.from({ length: 24 }, (_, i) => pid(i));
    const { container } = render(<>{ids.map((id) => <Avatar key={id} id={id} />)}</>);
    const tiles = avatars(container);
    expect(tiles.length).toBe(24);
    tiles.forEach((tile, i) => {
      const { pair } = spriteModule.spriteFor(ids[i]!);
      const fills = [...tile.querySelectorAll("svg > rect")].map((r) => r.getAttribute("fill"));
      for (const colour of [pair.bg, pair.skin, pair.hair, pair.shirt, spriteModule.INK]) expect(fills, `${ids[i]} ${colour}`).toContain(colour);
      expect(new Set(fills).size).toBe(5);
    });
  });

  // #212 AV1-h, AV1-i: pose accents keep their names and cell counts, stay on the 8x8 and never cover an eye or mouth cell or
  // repeat the colour they sit on (an accent that matches what is under it is invisible).
  test("pose accents keep their cell counts, stay in the grid, spare the eyes and differ from the cell under them", () => {
    const counts: Record<string, number> = { pencil: 3, chin: 3, arms: 4 };
    const poses = [["writing", "pencil"], ["thinking", "chin"], ["waiting", "arms"]] as const;
    const ids = Array.from({ length: 60 }, (_, i) => pid(i));
    const shapesSeen = new Set<string>();
    for (const id of ids) {
      const { shape, pair } = spriteModule.spriteFor(id);
      shapesSeen.add(shape);
      const grid = spriteModule.GRIDS[shape];
      const colours: Record<string, string> = { ".": pair.bg, S: pair.skin, H: pair.hair, T: pair.shirt, E: spriteModule.INK };
      for (const [pose, name] of poses) {
        const { container } = render(<Avatar id={id} state={{ expression: "neutral", oneShot: null, loop: "still", pose }} />);
        const group = container.querySelector(`[data-pose-accent="${name}"]`)!;
        const cells = [...group.querySelectorAll("rect")];
        expect(cells.length, `${shape} ${name}`).toBe(counts[name]!);
        for (const cell of cells) {
          const [x, y] = [Number(cell.getAttribute("x")), Number(cell.getAttribute("y"))];
          expect(x >= 0 && x < 8 && y >= 0 && y < 8, `${shape} ${name} (${x},${y}) in grid`).toBe(true);
          const under = grid[y * 8 + x]!;
          expect(under, `${shape} ${name} (${x},${y}) hides an eye`).not.toBe("E");
          expect(cell.getAttribute("fill"), `${shape} ${name} (${x},${y}) matches what is under it`).not.toBe(colours[under]!);
        }
        cleanup();
      }
    }
    expect(shapesSeen.size).toBe(spriteModule.SHAPES.length);
  });

  test("normal motion plays one generic idle loop with a per-id phase offset; a transition plays a one-shot and an equal view clears it", async () => {
    const v = await scene({ n: 4, phase: "LOBBY" });
    const all = avatars(v.container);
    for (const tile of all) {
      expect(tile.dataset["loop"]).toBe("idle");
      expect(tile.className).toContain("avatar-idle");
    }
    const phases = new Set(all.map((t) => t.style.getPropertyValue("--avatar-delay")));
    expect(phases.size).toBeGreaterThan(1);
    for (const tile of all) {
      expect(tile.style.getPropertyValue("--avatar-delay")).toMatch(/^-\d+ms$/);
      expect(tile.style.animationDelay).toBe("");
      expect(tile.querySelector("svg")!.style.animationDelay).toBe("");
    }
    const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
    const style = document.createElement("style");
    const block = css.slice(css.indexOf("@layer components"));
    style.textContent = block.slice(block.indexOf("{") + 1, block.lastIndexOf("}")).replace(/@media[^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
    document.head.appendChild(style);
    try {
      const svgDelays = new Set(all.map((t) => getComputedStyle(t.querySelector("svg")!).animationDelay));
      expect(svgDelays.size).toBeGreaterThan(1);
      for (const tile of all) expect(getComputedStyle(tile.querySelector("svg")!).animationDelay).toBe(getComputedStyle(tile).animationDelay);
    } finally {
      style.remove();
    }

    const next = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    await v.push(bump(next, 10));
    const submitted = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(2)}'] [data-avatar]`)!;
    expect(submitted.dataset["oneShot"]).toBe("submit");
    expect(submitted.className).toContain("avatar-shot");
    expect(v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(1)}'] [data-avatar]`)!.dataset["oneShot"]).toBe("judge");
    await v.push(bump(tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] }), 11));
    expect(v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(2)}'] [data-avatar]`)!.dataset["oneShot"]).toBeUndefined();
    expect(v.container.querySelector(`[data-seat-id='${pid(2)}'] [data-avatar]`)!.className).not.toContain("avatar-shot");
    v.unmount();
  });

  test("a departed seat is a still frame with no animation class and no leave one-shot", async () => {
    const v = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    await v.push(bump(tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], departed: [3] }), 10));
    const gone = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(3)}'] [data-avatar]`)!;
    expect(gone.dataset["loop"]).toBe("still");
    expect(gone.dataset["pose"]).toBe("still");
    expect(gone.hasAttribute("data-one-shot")).toBe(false);
    expect(gone.className).not.toMatch(/avatar-(idle|writing|think|bored|impatient|shot|toss)/);
    v.unmount();
  });

  test("a re-render with the same view keeps a one-shot until the next view", async () => {
    let bumpRender!: () => void;
    function Probe() {
      const [tick, setTick] = useState(0);
      bumpRender = () => setTick((n) => n + 1);
      return <TableScene header={<p>Header {tick}</p>}><Screen id="probe"><h1>Probe</h1></Screen></TableScene>;
    }
    const v = await renderGame(<Probe />, null);
    await v.push(tableView({ n: 4, phase: "LOBBY" }));
    const next = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    await v.push(bump(next, 10));
    const tile = () => v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(2)}'] [data-avatar]`)!;
    expect(tile().dataset["oneShot"]).toBe("submit");
    expect(tile().className).toContain("avatar-shot");
    act(() => bumpRender());
    expect(tile().dataset["oneShot"]).toBe("submit");
    expect(tile().className).toContain("avatar-shot");
    await v.push(bump(tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] }), 11));
    expect(tile().dataset["oneShot"]).toBeUndefined();
    expect(tile().className).not.toContain("avatar-shot");
    v.unmount();
  });
});

describe("reduced motion avatars (A4, #180)", () => {
  type Spies = { timers: number; rafs: number; animates: number; getAnimations: number; restore: () => void };
  function installSpies(): Spies {
    const s: Spies = { timers: 0, rafs: 0, animates: 0, getAnimations: 0, restore: () => {} };
    const w = window as unknown as Record<string, unknown>;
    const origTimeout = w.setTimeout;
    const origInterval = w.setInterval;
    const origRaf = w.requestAnimationFrame;
    const origAnimate = Element.prototype.animate;
    const origDocGet = document.getAnimations;
    const origElGet = Element.prototype.getAnimations;
    w.setTimeout = ((...a: Parameters<typeof setTimeout>) => { s.timers++; return (origTimeout as typeof setTimeout)(...a); }) as typeof setTimeout;
    w.setInterval = ((...a: Parameters<typeof setInterval>) => { s.timers++; return (origInterval as typeof setInterval)(...a); }) as typeof setInterval;
    w.requestAnimationFrame = ((cb: FrameRequestCallback) => { s.rafs++; return typeof origRaf === "function" ? origRaf(cb) : 0; }) as typeof requestAnimationFrame;
    Element.prototype.animate = function (...args: Parameters<Element["animate"]>) { s.animates++; return origAnimate.apply(this, args); };
    document.getAnimations = function () { s.getAnimations++; return typeof origDocGet === "function" ? origDocGet.call(this) : []; };
    Element.prototype.getAnimations = function () { s.getAnimations++; return typeof origElGet === "function" ? origElGet.call(this) : []; };
    s.restore = () => {
      w.setTimeout = origTimeout; w.setInterval = origInterval; w.requestAnimationFrame = origRaf;
      Element.prototype.animate = origAnimate; document.getAnimations = origDocGet; Element.prototype.getAnimations = origElGet;
    };
    return s;
  }

  test("the Me setting renders still frames, no animation class and no timer, frame or animation call, suppressing one-shots too", async () => {
    setReduceMotion(true);
    const spies = installSpies();
    try {
      const v = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 1: "Nice" } });
      const baseline = { timers: spies.timers, rafs: spies.rafs, animates: spies.animates, getAnimations: spies.getAnimations };
      const all = avatars(v.container);
      expect(all.length).toBe(4);
      for (const tile of all) {
        expect(tile.dataset["loop"]).toBe("still");
        expect(tile.className).not.toContain("avatar-idle");
        expect(tile.className).not.toContain("avatar-shot");
        expect(tile.hasAttribute("data-one-shot")).toBe(false);
      }
      const next = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [1, 2], talk: { 1: null } });
      await act(async () => {
        v.f.listener().next(snap(bump(next, 10)));
      });
      for (const tile of avatars(v.container)) {
        expect(tile.dataset["loop"]).toBe("still");
        expect(tile.className).not.toContain("avatar-idle");
        expect(tile.hasAttribute("data-one-shot")).toBe(false);
      }
      expect([spies.timers - baseline.timers, spies.rafs - baseline.rafs, spies.animates - baseline.animates, spies.getAnimations - baseline.getAnimations]).toEqual([0, 0, 0, 0]);
      expect([spies.animates, spies.getAnimations]).toEqual([0, 0]);
      v.unmount();
    } finally {
      spies.restore();
    }
  });

  test("a still avatar creates no timer, animation frame, WAAPI animation or getAnimations call", () => {
    const spies = installSpies();
    try {
      const { container, unmount } = render(<Avatar id={pid(0)} state={{ expression: "neutral", oneShot: null, loop: "still", pose: "still" }} />);
      expect(container.querySelector<HTMLElement>("[data-avatar]")!.className).not.toContain("avatar-idle");
      expect([spies.timers, spies.rafs, spies.animates, spies.getAnimations]).toEqual([0, 0, 0, 0]);
      unmount();
    } finally {
      spies.restore();
    }
  });

  test("the system media query also renders still frames and no timer, frame or animation call across a transition", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const spies = installSpies();
    try {
      const v = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
      const baseline = { timers: spies.timers, rafs: spies.rafs, animates: spies.animates, getAnimations: spies.getAnimations };
      for (const tile of avatars(v.container)) {
        expect(tile.dataset["loop"]).toBe("still");
        expect(tile.className).not.toContain("avatar-idle");
        expect(tile.hasAttribute("data-one-shot")).toBe(false);
      }
      const next = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [1, 2], talk: { 1: null } });
      await act(async () => {
        v.f.listener().next(snap(bump(next, 10)));
      });
      for (const tile of avatars(v.container)) {
        expect(tile.dataset["loop"]).toBe("still");
        expect(tile.className).not.toContain("avatar-idle");
        expect(tile.hasAttribute("data-one-shot")).toBe(false);
      }
      expect([spies.timers - baseline.timers, spies.rafs - baseline.rafs, spies.animates - baseline.animates, spies.getAnimations - baseline.getAnimations]).toEqual([0, 0, 0, 0]);
      expect([spies.animates, spies.getAnimations]).toEqual([0, 0]);
      v.unmount();
    } finally {
      spies.restore();
      window.matchMedia = real;
    }
  });

  test("CSS defends the reduced-motion media query and the style sheet keeps the avatar keyframes compact", () => {
    const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
    expect(css).toMatch(/@keyframes avatar-bob/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(css).toMatch(/avatar-idle|avatar-shot/);
    expect(css).toMatch(/\.avatar-tile\s*\{[^}]*box-shadow/);
    expect(css).toMatch(/\.avatar-idle\s*\{[^}]*animation-delay:\s*var\(--avatar-delay\)/);
    expect(css).toMatch(/\.avatar-idle svg\s*\{[^}]*animation-delay:\s*var\(--avatar-delay\)/);
    expect(css).toMatch(/\.avatar-shot svg\s*\{[^}]*animation:\s*avatar-shot\b[^}]*var\(--avatar-delay\)/);
    expect(css).toMatch(/\.avatar-shot svg\s*\{[^}]*animation-delay:\s*0s,\s*var\(--avatar-delay\)/);
    expect(css).not.toMatch(/\.avatar-shot svg\s*\{[^}]*animation:\s*avatar-bob/);
    expect(css).toMatch(/@keyframes avatar-shot\s*\{[^}]*scale/);
  });
});


// S2, S4 (#181): pose loops, id rotation and static accents on the aria-hidden tile; still frames keep distinct accents.
describe("avatar pose loops and static accents (#181)", () => {
  const boredFor = (id: string): string => {
    const fn = (spriteModule as unknown as { boredFor?: unknown }).boredFor;
    expect(typeof fn).toBe("function");
    return (fn as (id: string) => string)(id);
  };
  const state = (loop: AvatarState["loop"], pose: AvatarState["pose"]): AvatarState => ({ expression: "neutral", oneShot: null, loop, pose });
  const accent = (c: HTMLElement) => c.querySelector<SVGElement>("[data-pose-accent]");
  const accentKey = (c: HTMLElement) => accent(c)?.getAttribute("data-pose-accent") ?? null;

  test("writing, thinking, bored variants and impatient render distinct classes, data attributes and accents", () => {
    const id = pid(0);
    const variant = boredFor(id);
    const { container } = render(
      <>
        <Avatar id={id} state={state("writing", "writing")} />
        <Avatar id={id} state={state("thinking", "thinking")} />
        <Avatar id={id} state={state("bored", "waiting")} />
        <Avatar id={id} state={state("impatient", "waiting")} />
      </>,
    );
    const tiles = avatars(container);
    expect(tiles.map((t) => t.dataset["loop"])).toEqual(["writing", "thinking", "bored", "impatient"]);
    expect(tiles.map((t) => t.dataset["pose"])).toEqual(["writing", "thinking", `bored-${variant}`, "impatient"]);
    expect(tiles.map((t) => accentKey(t))).toEqual(["pencil", "chin", "arms", "arms"]);
    expect(new Set(tiles.map((t) => t.dataset["pose"])).size).toBe(4);
    expect(new Set(tiles.map((t) => accent(t)?.innerHTML)).size).toBe(3);
    expect(tiles[0]!.className).toContain("avatar-writing");
    expect(tiles[1]!.className).toContain("avatar-think");
    expect(tiles[2]!.className).toContain(`avatar-bored-${variant}`);
    expect(tiles[3]!.className).toContain("avatar-impatient");
    for (const tile of tiles) {
      expect(tile.className).toContain("avatar-tile");
      expect(tile.getAttribute("aria-hidden")).toBe("true");
      expect(tile.style.getPropertyValue("--avatar-delay")).toMatch(/^-\d+ms$/);
      expect(accent(tile)!.getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("waiting loops rotate foot-tap/watch-check/yawn by id and reach all three variants", () => {
    const ids = Array.from({ length: 10 }, (_, i) => pid(i));
    expect(new Set(ids.map(boredFor)).size).toBe(3);
    const { container } = render(<>{ids.map((id) => <Avatar key={id} id={id} state={state("bored", "waiting")} />)}</>);
    const tiles = avatars(container);
    expect(tiles.map((t) => [t.dataset["seatId"], t.dataset["pose"]])).toEqual(ids.map((id) => [undefined, `bored-${boredFor(id)}`]));
    expect(new Set(tiles.map((t) => t.dataset["pose"])).size).toBe(3);
  });

  test("reduced-motion still frames keep each state's distinct static pose accent and data-pose", () => {
    const { container } = render(
      <>
        <Avatar id={pid(0)} state={state("still", "writing")} />
        <Avatar id={pid(1)} state={state("still", "thinking")} />
        <Avatar id={pid(2)} state={state("still", "waiting")} />
      </>,
    );
    const tiles = avatars(container);
    expect(tiles.map((t) => t.dataset["loop"])).toEqual(["still", "still", "still"]);
    expect(tiles.map((t) => t.dataset["pose"])).toEqual(["writing", "thinking", "waiting"]);
    expect(tiles.map((t) => accentKey(t))).toEqual(["pencil", "chin", "arms"]);
    for (const tile of tiles) {
      expect(tile.className).not.toMatch(/avatar-(idle|writing|think|bored|impatient|shot)/);
      expect(tile.hasAttribute("data-one-shot")).toBe(false);
      expect(tile.getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("CSS defines transform/opacity-only loops for writing, thinking, the three bored variants, impatient and toss, with per-id delay and a reduced-motion backstop", () => {
    const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
    for (const [cls, anim] of [
      ["avatar-writing", "avatar-write"],
      ["avatar-think", "avatar-think"],
      ["avatar-bored-foot-tap", "avatar-foot"],
      ["avatar-bored-watch-check", "avatar-watch"],
      ["avatar-bored-yawn", "avatar-yawn"],
      ["avatar-impatient", "avatar-fidget"],
      ["avatar-toss", "avatar-toss"],
    ] as const) {
      expect(css, cls).toMatch(new RegExp(`\\.${cls}\\s*\\{[^}]*animation:\\s*${anim}\\b`));
    }
    for (const cls of ["avatar-writing", "avatar-think", "avatar-bored-foot-tap", "avatar-bored-watch-check", "avatar-bored-yawn", "avatar-impatient"]) {
      expect(css, cls).toMatch(new RegExp(`\\.${cls}\\s*\\{[^}]*animation-delay:\\s*var\\(--avatar-delay\\)`));
    }
    for (const keyframes of ["avatar-write", "avatar-think", "avatar-foot", "avatar-watch", "avatar-yawn", "avatar-fidget", "avatar-toss"]) {
      const match = new RegExp(`@keyframes\\s+${keyframes}\\s*\\{([\\s\\S]*?)\\n\\s*\\}`).exec(css);
      expect(match, keyframes).not.toBeNull();
      const body = match![1]!;
      expect(body, keyframes).toMatch(/transform|opacity/);
      expect(body, keyframes).not.toMatch(/\b(?:left|top|right|bottom|width|height|margin|padding|inset)\s*:/);
    }
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    for (const cls of ["avatar-writing", "avatar-think", "avatar-bored-foot-tap", "avatar-bored-watch-check", "avatar-bored-yawn", "avatar-impatient", "avatar-toss"]) {
      expect(reduced, cls).toContain(`.${cls}`);
    }
    expect(css).toMatch(/\.avatar-toss::after\s*\{[^}]*(?:background|border)[^}]*var\(--color-(?:fg|tile)/);
  });
});
