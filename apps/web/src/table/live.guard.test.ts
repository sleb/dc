import { beforeEach, describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { tableView } from "../../test/tableFixtures";
import { resetSessions } from "../session/sessionStore";
import { LiveRegion } from "../ui/LiveRegion";
import { GameBody } from "../screens/Game";

// A2 (#166; LLD 7 sections 7.1a and 9.2): the game route owns the one polite live region; the table layer adds no copy. The
// screens and the header inside the scene keep their own status lines, though: `ConnectionChip` in the header, the writing
// screen's 5.4 save chip (`[data-save]`, `role="status"`) and, since #204, the talk picker in the header (`[data-talk-picker]`:
// its slot status, its error alert and its open Dialog's region). The source guard has a planted-region control; the DOM
// tests are scene-scoped and permit exactly those two.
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
    expect(sources()).toContain("ResultScene.tsx");
    expect(sources()).toContain("TalkBubbles.tsx"); // #203: the visible bubble layer adds no live region
    expect(sources().length).toBeGreaterThan(8);
  });

  test("no file under table/ adds live copy or a live region", () => {
    for (const file of sources()) expect({ file, live: liveCopy(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, live: false });
  });

  test("a live table scene holds no live region, and the route's region is its sibling outside it", async () => {
    for (const fixture of ["lobby__player", "judging__judge", "submitting__player-submitted", "finished__player", "ended__player"]) {
      const v = await renderGame(
        createElement(Fragment, null, createElement(LiveRegion, null, "It's your turn."), createElement(GameBody, { gameId: "g" })),
        fixture,
      );
      const scene = v.container.querySelector("[data-table-scene]");
      expect([fixture, scene !== null]).toEqual([fixture, true]);
      if (fixture === "finished__player" || fixture === "ended__player") expect([fixture, scene!.querySelector("[data-result-scene]") !== null]).toEqual([fixture, true]);
      const inside = [...scene!.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")];
      expect([fixture, inside.map((el) => el.outerHTML.slice(0, 40))]).toEqual([fixture, []]);
      const resultScene = scene!.querySelector("[data-result-scene]");
      if (resultScene !== null) expect([fixture, [...resultScene.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")]]).toEqual([fixture, []]);
      const regions = [...v.container.querySelectorAll("[aria-live='polite'].sr-only")];
      expect([fixture, regions.length]).toEqual([fixture, 1]);
      expect([fixture, scene!.contains(regions[0]!)]).toEqual([fixture, false]);
      v.unmount();
    }
    // The writing screen's save chip is the one status region inside the scene, and it is that node (not the table's).
    const write = await renderGame(createElement(Fragment, null, createElement(LiveRegion, null, "It's your turn."), createElement(GameBody, { gameId: "g" })), null);
    await write.push(tableView({ n: 4, phase: "WRITING" }));
    const statuses = [...write.container.querySelectorAll<HTMLElement>("[data-table-scene] [aria-live], [data-table-scene] [role='status'], [data-table-scene] [role='alert'], [data-table-scene] [role='log']")];
    expect(statuses.length).toBe(1);
    expect(statuses[0]!.hasAttribute("data-save")).toBe(true);
    expect(statuses[0]!.closest("[data-screen='write']")).not.toBeNull();
    write.unmount();
  });

  // #204: with a talk command in flight, the scene's only status is the picker's own slot line, inside [data-talk-picker]
  // in the header; with the sheet open, the Dialog's region is inside the picker too. Nothing else in the table speaks.
  test("a pending talk command and an open talk sheet are the picker's own regions, inside [data-talk-picker]", async () => {
    const v = await renderGame(createElement(Fragment, null, createElement(LiveRegion, null, "It's your turn."), createElement(GameBody, { gameId: "g" })), null);
    await v.push(tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" }));
    const scene = () => v.container.querySelector("[data-table-scene]")!;
    const regions = () => [...scene().querySelectorAll<HTMLElement>("[aria-live], [role='status'], [role='alert'], [role='log']")];
    const trigger = v.container.querySelector<HTMLButtonElement>("[data-talk-trigger]")!;
    await act(async () => void fireEvent.click(trigger));
    const open = regions();
    expect(open.length).toBe(1);
    expect(open[0]!.closest("dialog")?.closest("[data-talk-picker]")).not.toBeNull();
    await act(async () => void fireEvent.click(v.container.querySelector("dialog [data-talk-emote]")!));
    expect(v.sent().map(([name]) => name)).toEqual(["setTableTalk"]);
    const pending = regions();
    expect(pending.map((el) => [el.getAttribute("role"), el.textContent])).toEqual([["status", "Sending..."]]);
    expect(pending[0]!.closest("[data-scene-header] [data-talk-picker]")).not.toBeNull();
    const route = [...v.container.querySelectorAll("[aria-live='polite'].sr-only")].filter((el) => !scene().contains(el));
    expect(route.length).toBe(1);
  });
});
