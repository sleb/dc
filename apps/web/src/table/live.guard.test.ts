import { beforeEach, describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderGame } from "../../test/game";
import { resetSessions } from "../session/sessionStore";
import { LiveRegion } from "../ui/LiveRegion";
import { GameBody } from "../screens/Game";

// A2 (#166; LLD 7 sections 7.1a and 9.2): the game route owns the one polite live region. The table scene adds no copy, so a
// scene change is announced by the route's line alone. The source guard has a planted-region control; the DOM test is
// scene-scoped, because `ConnectionChip` (and a local `Toast`) carry their own `role="status"` outside the scene by design.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Anything that adds a second live region or announces from the table. `data-live` is not a region; these all are. */
const LIVE = /\baria-live\b|\brole=["'](?:status|alert|log)["']|\bLiveRegion\b|\buseAnnounce(?:r)?\b/;
export const liveCopy = (text: string): boolean => LIVE.test(strip(text));

beforeEach(resetSessions);

describe("table live-copy guard (A2)", () => {
  test("negative control: a planted live region, status role, LiveRegion and useAnnounce are each caught; a plain list is not", () => {
    expect(liveCopy('<div aria-live="polite" />')).toBe(true);
    expect(liveCopy('<div role="status" />')).toBe(true);
    expect(liveCopy('<p role="alert">x</p>')).toBe(true);
    expect(liveCopy("<LiveRegion>{message}</LiveRegion>")).toBe(true);
    expect(liveCopy("const announce = useAnnounce();")).toBe(true);
    expect(liveCopy("// <LiveRegion> in a comment only")).toBe(false);
    expect(liveCopy('<ol aria-label="Seats at the table" />')).toBe(false);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toContain("TableScene.tsx");
    expect(sources()).toContain("Pool.tsx");
    expect(sources().length).toBeGreaterThan(8);
  });

  test("no file under table/ adds live copy or a live region", () => {
    for (const file of sources()) expect({ file, live: liveCopy(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, live: false });
  });

  test("a live table scene holds no live region, and the route's region is its sibling outside it", async () => {
    for (const fixture of ["lobby__player", "judging__judge", "submitting__player-submitted"]) {
      const v = await renderGame(
        createElement(Fragment, null, createElement(LiveRegion, null, "It's your turn."), createElement(GameBody, { gameId: "g" })),
        fixture,
      );
      const scene = v.container.querySelector("[data-table-scene]");
      expect([fixture, scene !== null]).toEqual([fixture, true]);
      const inside = [...scene!.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")];
      expect([fixture, inside.map((el) => el.outerHTML.slice(0, 40))]).toEqual([fixture, []]);
      const regions = [...v.container.querySelectorAll("[aria-live='polite'].sr-only")];
      expect([fixture, regions.length]).toEqual([fixture, 1]);
      expect([fixture, scene!.contains(regions[0]!)]).toEqual([fixture, false]);
      v.unmount();
    }
  });
});
