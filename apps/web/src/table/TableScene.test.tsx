import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { HAND_MARKER, SUBMISSION_MARKER, pid, tableView, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import { resetSessions } from "../session/sessionStore";
import { Screen } from "../ui/kit";
import { TEXT_LIMITS, ViewDocLooseSchema, type GameViewLoose, type ViewDocLoose } from "@dc/contracts";
import { parsed, roundDoc } from "../../test/fixtures";
import { GameBody } from "../screens/Game";
import { RESULT_TOAST_MS } from "../screens/ResultPanel";
import { t } from "../i18n/t";
import { setReduceMotion } from "../lib/reduceMotion";
import { MotionDepsContext } from "../motion/useMotion";
import { Seat } from "./Seat";
import { TableScene } from "./TableScene";
import { DECK_BACKS, DECK_CARD_PX, DECK_STEP_PX, densityFor, FELT_GREEN_RADIUS, feltGreenFontPx, feltGreenHyphens, SEAT_LINES_PX } from "./slots";
import * as slotsModule from "./slots";
import * as resultLayoutModule from "./resultLayout";

// V4 (LLD 7 section 7.1a): the shell draws every base scene and layer at N = 3, 4, 5, 7 and 10 from public fields only.
beforeEach(resetSessions);

const NS = [3, 4, 5, 7, 10];
const BASES: Array<[string, Pick<TableViewOptions, "phase" | "roundPhase">]> = [
  ["lobby", { phase: "LOBBY" }], ["writing", { phase: "WRITING" }], ["submitting", { phase: "PLAYING", roundPhase: "SUBMITTING" }],
  ["judging", { phase: "PLAYING", roundPhase: "JUDGING" }], ["over", { phase: "FINISHED" }],
];

async function scene(o: TableViewOptions) {
  const v = await renderGame(
    <TableScene header={<p data-testid="header">Header</p>}>
      <Screen id="probe"><h1>Probe</h1></Screen>
    </TableScene>,
    null,
  );
  await v.push(tableView(o));
  return v;
}
const seats = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li")];
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("TableScene (V4)", () => {
  for (const [label, base] of BASES) for (const n of NS) {
    test(`${label} at N=${n}: ${label === "over" ? "the result scene ranks every player" : "every seat shows name, score and status text"}; the viewer is marked; no private text`, async () => {
      const v = await scene({ n, ...base });
      if (label === "over") {
        // #192: the over base is single-layer: ResultScene ranked rows carry every player, the viewer marker and no seats.
        expect(seats(v.container)).toHaveLength(0);
        expect(v.container.querySelector("[data-felt]")).toBeNull();
        const rows = [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row]")];
        expect(rows.length).toBe(n);
        expect(rows.filter((r) => r.textContent?.includes("(you)"))).toHaveLength(1);
        for (const row of rows) expect(row.querySelector("[data-score]")!.textContent).toMatch(/\d/);
        expect(v.container.textContent).not.toContain(HAND_MARKER);
        expect(v.container.querySelector("[data-banner='spectating']")).toBeNull();
        v.unmount();
        return;
      }
      const list = seats(v.container);
      expect(list.length).toBe(n);
      // #196 review: full seats carry visible caption text and visible chip text (never sr-only) in every base.
      const fullCaption = (i: number): string =>
        label === "lobby" ? "here"
        : label === "writing" ? "Writing 3 of 10"
        : label === "submitting" ? (i === 1 ? "Judging" : i === 2 ? "\u2713 Played" : "Choosing")
        : i === 1 ? "Judging" : "Waiting";
      list.forEach((li, i) => {
        expect(li.querySelector("[data-seat-name]")!.textContent).toContain(`Name${i}`);
        expect(li.querySelector("[data-score]")!.textContent).toMatch(/\d/);
        expect(li.querySelector("[data-caption]")).not.toBeNull();
        expect(li.dataset["slot"]).toBe(String(i));
        const avatar = li.querySelector<HTMLElement>("[data-avatar]")!;
        if (n <= 5) {
          // #196: the full seat's outer box is transparent; the 40 px avatar tile carries the ring, and badges are visible chips.
          expect(li.className).not.toContain("bg-seat");
          expect(li.className).not.toMatch(/(^|\s)(border|rounded|ring-)/);
          expect(li.querySelector("[data-seat-tile]")!.contains(avatar)).toBe(true);
          expect(avatar.style.width).toBe("40px");
          expect(avatar.style.height).toBe("40px");
          const caption = li.querySelector<HTMLElement>("[data-caption]")!;
          expect(caption.textContent, `${label} N=${n} seat ${i}`).toBe(fullCaption(i));
          expect(caption.className).not.toContain("sr-only");
          expect(caption.className).toContain("line-clamp-2");
          for (const badge of li.querySelectorAll("[data-badge]")) expect(badge.className).not.toContain("sr-only");
        } else {
          expect(avatar.style.width).toBe("32px");
        }
      });
      expect(list.filter((li) => li.querySelector("[data-badge='host']")).length).toBe(1);
      expect(list.filter((li) => li.hasAttribute("data-viewer")).length).toBe(1);
      const judges = list.filter((li) => li.querySelector("[data-badge='judge']"));
      expect(judges.length).toBe(label === "submitting" || label === "judging" ? 1 : 0);
      if (judges[0]) expect(judges[0].querySelector("[data-badge='judge']")!.textContent).toBe("Judge");
      if (n <= 5) {
        for (const [kind, text] of [["host", "Host"], ["leader", "Leader"], ["judge", "Judge"]] as const) {
          const chips = list.flatMap((li) => [...li.querySelectorAll<HTMLElement>(`[data-badge='${kind}']`)]);
          if (kind === "judge" && label !== "submitting" && label !== "judging") {
            expect(chips, `${label} N=${n} ${kind}`).toHaveLength(0);
            continue;
          }
          expect(chips.map((b) => [b.textContent, b.className.includes("sr-only")]), `${label} N=${n} ${kind}`).toEqual([[text, false]]);
        }
      }
      expect(v.container.textContent).not.toContain(HAND_MARKER);
      expect(v.container.querySelector("[data-banner='spectating']")).toBeNull();
    });
  }

  // A3 (#166; LLD 7 sections 7.1a and 11.3): DOM order is the reading order for every scene: the header slot, the felt,
  // the screen, the Spectating banner, then the seats last; seats in joinOrder, the reveal in reveal order, the pool seat-free.
  const SCENES: Array<[string, TableViewOptions]> = [
    ["lobby", { n: 4, phase: "LOBBY" }],
    ["writing", { n: 4, phase: "WRITING" }],
    ["submitting", { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 1] }],
    ["judging", { n: 4, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1] }],
    ["result", { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] }],
    ["pause", { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", paused: true }],
    ["departure", { n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2], departed: [3] }],
    ["over", { n: 4, phase: "FINISHED" }],
    ["spectator", { n: 5, phase: "PLAYING", audience: "spectator" }],
  ];
  for (const [label, o] of SCENES) {
    test(`${label}: header, ${label === "over" ? "result scene" : "felt"}, screen, banner, then the seats last, in join order`, async () => {
      const v = await scene(o);
      const header = v.getByTestId("header");
      const main = v.container.querySelector("main")!;
      const banner = v.container.querySelector("[data-banner='spectating']");
      if (label === "over") {
        // #192: the over base is single-layer: the result scene replaces the felt and seat list in the table-box cell.
        const resultScene = v.container.querySelector("[data-result-scene]")!;
        expect(resultScene).not.toBeNull();
        expect(resultScene.getAttribute("data-phase")).toBe("finished");
        expect(v.container.querySelector("[data-felt]")).toBeNull();
        expect(v.container.querySelector("ol[aria-label='Seats at the table']")).toBeNull();
        expect([label, before(header, resultScene) && before(resultScene, main)]).toEqual([label, true]);
        expect([label, before(resultScene, header)]).toEqual([label, false]);
        v.unmount();
        return;
      }
      const felt = v.container.querySelector("[data-felt]")!;
      const list = v.container.querySelector("ol[aria-label='Seats at the table']")!;
      expect([label, before(header, felt) && before(felt, main)]).toEqual([label, true]);
      if (banner !== null) expect([label, banner.textContent, before(main, banner) && before(banner, list)]).toEqual([label, "Spectating", true]);
      else expect([label, before(main, list)]).toEqual([label, true]);
      if (label === "result") {
        // A real result layer: an empty pool plus the resolved round doc draws the winning card (a second empty submitting
        // scene would assert nothing about the result).
        await act(async () => {
          v.f.listener("rounds").next(snap(roundDoc(1, { winnerCardId: "c_0000000w01" })));
          await flush();
        });
        await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
        expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("true");
      }
      const items = seats(v.container);
      expect([label, items.length]).toEqual([label, o.n]);
      expect([label, items.map((li) => li.dataset["seatId"])]).toEqual([label, Array.from({ length: o.n }, (_, i) => pid(i))]);
      // joinOrder, not array position: a shuffled players[] must not move a seat in the DOM.
      if (label === "lobby") {
        const doc = tableView(o);
        const live = doc.view as Extract<GameViewLoose, { kind: "live" }>;
        const swapped = [live.players[1]!, live.players[0]!, ...live.players.slice(2)] as typeof live.players;
        await v.push({ ...doc, version: doc.version + 1, view: { ...live, version: live.version + 1, players: swapped } });
        expect(seats(v.container).map((li) => [li.dataset["seatId"], li.dataset["slot"]])).toEqual(Array.from({ length: o.n }, (_, i) => [pid(i), String(i)]));
        for (const [i, li] of seats(v.container).entries()) expect(li.querySelector("[data-seat-name]")!.textContent).toContain(`Name${i}`);
      }
      // The reveal is drawn in `reveal` order, keyed by submissionId, and no pool card names a seat (WC5).
      if (label === "judging") {
        const reveal = (tableView(o).view as Extract<GameViewLoose, { kind: "live" }>).round!.reveal!;
        const pool = [...v.container.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
        expect(pool.map((c) => c.getAttribute("data-pool-card"))).toEqual(reveal.map((c) => c.submissionId));
        for (const c of pool) expect(c.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
      }
      v.unmount();
    });
  }

  // C3 (#201, LLD 7 section 7.1a): on the two judging screens the plays come first. The grid puts the screen wrapper in the
  // row above the table box (the felt and the seat list) in portrait; landscape keeps the table column beside it; the DOM
  // order is unchanged. Every other screen keeps the table above the screen.
  test("C3 judgeReveal and judgingWait place the screen above the table; other screens keep the table first", async () => {
    const cells = (c: HTMLElement) => ({
      screen: c.querySelector("[data-screen-wrap]")!.className.split(" "),
      felt: c.querySelector("[data-felt]")!.className.split(" "),
      list: c.querySelector("[data-seat-list]")!.className.split(" "),
    });
    for (const [fixture, screenId] of [["judging__judge", "judgeReveal"], ["judging__player-submitter", "judgingWait"]] as const) {
      const v = await renderGame(<GameBody gameId="g" />, fixture);
      expect(v.container.querySelector("[data-screen]")!.getAttribute("data-screen")).toBe(screenId);
      const c = cells(v.container);
      expect([fixture, c.screen.includes("row-start-3"), c.screen.includes("row-start-4")]).toEqual([fixture, true, false]);
      for (const box of [c.felt, c.list]) {
        expect([fixture, box.includes("row-start-4"), box.includes("row-start-3")]).toEqual([fixture, true, false]);
        expect([fixture, box.includes("landscape:row-start-3"), box.includes("landscape:col-start-2")]).toEqual([fixture, true, true]);
      }
      // Reading order is unchanged: the felt (aria-hidden) precedes the screen and the seats follow it.
      const main = v.container.querySelector("main")!;
      expect([fixture, before(v.container.querySelector("[data-felt]")!, main)]).toEqual([fixture, true]);
      expect([fixture, before(main, v.container.querySelector("[data-seat-list]")!)]).toEqual([fixture, true]);
      v.unmount();
    }
    for (const fixture of ["submitting__player-unsubmitted", "judging__spectator", "judging__unseatedHost", "paused__judge"]) {
      const v = await renderGame(<GameBody gameId="g" />, fixture);
      const c = cells(v.container);
      expect([fixture, c.screen.includes("row-start-4"), c.felt.includes("row-start-3"), c.list.includes("row-start-3")]).toEqual([fixture, true, true, true]);
      v.unmount();
    }
  });

  test("reading order helper reads DOM order, not just truth (negative control)", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", audience: "spectator" });
    const main = v.container.querySelector("main")!;
    const banner = v.container.querySelector("[data-banner='spectating']")!;
    expect(before(main, banner)).toBe(true);
    expect(before(banner, main)).toBe(false);
  });

  // K1 (#195; #206 fix; LLD 7 section 7.1a/7.3): the header strip starts at the 16 px screen gutter on every live scene.
  // The header cell itself adds no horizontal padding; the header slot wrapper owns the px-4, so the chrome rows (which
  // keep their own px-4) are not double-padded on phone widths.
  test("the header strip carries the 16 px gutter padding on every live scene, once (#195)", async () => {
    for (const o of [{ n: 4, phase: "LOBBY" }, { n: 4, phase: "PLAYING" }, { n: 4, phase: "FINISHED" }] as TableViewOptions[]) {
      const v = await scene(o);
      const cell = v.container.querySelector<HTMLElement>("[data-scene-header]")!;
      expect(cell, `${o.phase} header`).not.toBeNull();
      expect(cell.className.split(/\s+/), `${o.phase} cell classes`).not.toContain("px-4");
      const slot = cell.querySelector<HTMLElement>("[data-scene-header-slot]")!;
      expect(slot, `${o.phase} header slot`).not.toBeNull();
      expect(slot.className.split(/\s+/), `${o.phase} slot classes`).toContain("px-4");
      expect(slot.querySelector("[data-testid='header']")).not.toBeNull();
      v.unmount();
    }
  });

  // #206 C4 (LLD 7 section 7.1a): the top chrome slot renders inside the scene header cell above the header row, keeping
  // the same reading order before the felt, screen and seats; the header cell keeps its desktop classes.
  test("top chrome renders inside the scene header cell above the header, before the felt, screen and seats", async () => {
    const v = await renderGame(
      <TableScene chrome={<p data-testid="chrome">Status</p>} header={<p data-testid="header">Header</p>}>
        <Screen id="probe"><h1>Probe</h1></Screen>
      </TableScene>,
      null,
    );
    await v.push(tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" }));
    const c = v.container;
    const cell = c.querySelector("[data-scene-header]")!;
    const chrome = v.getByTestId("chrome");
    const header = v.getByTestId("header");
    expect(cell).not.toBeNull();
    expect(cell.contains(chrome)).toBe(true);
    expect(cell.contains(header)).toBe(true);
    expect(before(chrome, header), "chrome above the header row").toBe(true);
    const felt = c.querySelector("[data-felt]")!;
    const main = c.querySelector("main")!;
    const list = c.querySelector("ol[aria-label='Seats at the table']")!;
    expect(before(chrome, felt) && before(felt, main) && before(main, list)).toBe(true);
    expect(cell.className.split(/\s+/)).toEqual(expect.arrayContaining(["col-start-1", "row-start-1", "landscape:col-span-2"]));
    expect(cell.className.split(/\s+/), "the header cell adds no padding of its own").not.toContain("px-4");
    const slot = header.parentElement!;
    expect(slot.hasAttribute("data-scene-header-slot")).toBe(true);
    expect(slot.className.split(/\s+/)).toContain("px-4");
    v.unmount();
  });

  test("the felt and every sprite are aria-hidden; the lobby's green and pool areas are empty", async () => {
    const v = await scene({ n: 7, phase: "LOBBY" });
    const felt = v.container.querySelector("[data-felt]")!;
    expect(felt.getAttribute("aria-hidden")).toBe("true");
    expect(felt.querySelector("[data-area='pool']")!.querySelectorAll("[data-pool-card]").length).toBe(0);
    expect(felt.querySelector("[data-area='pool']")!.textContent).toBe("");
    expect(felt.querySelector("[data-area='green']")).not.toBeNull();
    const sprites = [...v.container.querySelectorAll("ol[aria-label='Seats at the table'] svg")];
    expect(sprites.length).toBe(7);
    for (const svg of sprites) expect(svg.closest("[aria-hidden='true']")).not.toBeNull();
  });

  test("the felt surface is empty decoration: no element children and no text, in the lobby and a full table (#210, FR1c)", async () => {
    for (const o of [{ n: 7, phase: "LOBBY" }, { n: 4, phase: "PLAYING" }] as const) {
      const v = await scene(o);
      const felt = v.container.querySelector("[data-felt]")!;
      expect(felt.getAttribute("aria-hidden")).toBe("true");
      const surface = felt.querySelector("[data-felt-surface]")!;
      expect([o.phase, surface.children.length, surface.textContent]).toEqual([o.phase, 0, ""]);
      expect([o.phase, surface.className.includes("bg-felt"), surface.className.includes("border-felt-edge")]).toEqual([o.phase, true, true]);
      // #277 T3: the felt surface is circular (rounded-full) as well as width=height; the browser keeps the geometry.
      const surfaceProblems = (className: string): string[] => {
        const tokens = className.split(/\s+/);
        return ["bg-felt", "border-felt-edge", "rounded-full"].filter((name) => !tokens.includes(name));
      };
      expect(surfaceProblems(surface.className), `${o.phase} surface classes`).toEqual([]);
      expect(surfaceProblems("absolute inset-0 border-4 border-felt-edge bg-felt"), `${o.phase} planted non-circular surface`).toEqual(["rounded-full"]);
      v.unmount();
    }
  });

  test("one main landmark: the scene root is not a landmark, and the screen keeps its main", async () => {
    const v = await scene({ n: 4, phase: "PLAYING" });
    expect(v.container.querySelectorAll("main").length).toBe(1);
    expect(v.container.querySelector("[data-table-scene]")!.tagName).toBe("DIV");
    expect(v.container.querySelector("main")!.className).not.toContain("min-h-dvh");
  });

  test("the Spectating banner shows for a spectator and a host outside the lobby only", async () => {
    for (const [audience, phase, shown] of [["spectator", "PLAYING", true], ["host", "PLAYING", true], ["host", "LOBBY", false], ["player", "PLAYING", false]] as const) {
      const v = await scene({ n: 4, phase, audience });
      expect(v.container.querySelector("[data-banner='spectating']") !== null).toBe(shown);
      v.unmount();
    }
  });

  test("the viewer sits at the bottom of the layout", async () => {
    for (const viewerIndex of [0, 2, 3]) {
      const v = await scene({ n: 4, phase: "PLAYING", viewerIndex });
      const list = seats(v.container);
      const top = (li: HTMLElement) => parseFloat(li.style.top);
      const mine = list.find((li) => li.hasAttribute("data-viewer"))!;
      for (const li of list) expect(top(mine)).toBeGreaterThanOrEqual(top(li));
      expect(mine.dataset["slot"]).toBe(String(viewerIndex));
      v.unmount();
    }
  });

  test("#179 the cutover: N 3 to 5 draw full seats, N 6 to 10 draw compact plates", async () => {
    for (const n of [3, 5, 6, 10]) {
      const v = await scene({ n, phase: "PLAYING", roundPhase: "SUBMITTING" });
      const density = n <= 5 ? "full" : "compact";
      for (const li of seats(v.container)) expect(li.dataset["density"], `N=${n}`).toBe(density);
      v.unmount();
    }
  });

  test("a spectator's layout puts slot 0 at the bottom", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", audience: "spectator" });
    expect(seats(v.container)[0]!.style.top).toBe("83%");
  });

  test("a departed seat is faded but its text still renders; a withdrawn card is said", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", departed: [3, 4] });
    const [, , , gone, left] = seats(v.container);
    expect(gone!.hasAttribute("data-departed")).toBe(true);
    expect(gone!.querySelector("[data-seat-name]")!.textContent).toContain("Name3");
    expect(gone!.querySelector("[data-caption]")!.textContent).toBe("Left, card withdrawn");
    expect(left!.querySelector("[data-caption]")!.textContent).toBe("Left");
    expect(v.container.querySelector("[data-layer='departure']")!.getAttribute("data-active")).toBe("true");
  });

  test("a late joiner is dealt in next round", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", lateJoiner: true });
    expect(seats(v.container)[4]!.querySelector("[data-caption]")!.textContent).toBe("Dealt in next round");
  });

  // #168 V2: a seat's bubble shows players[].talk when set, otherwise the public status; both densities carry the text.
  test("talk replaces the seat caption at full density and stays text in the compact title; a clear restores the status", async () => {
    const playing = { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", talk: { 1: "Nice" } } as const;
    const v = await scene(playing);
    expect(seats(v.container).map((li) => li.querySelector("[data-caption]")!.textContent)).toEqual(["Choosing", "Nice", "\u2713 Played", "Choosing"]);
    expect(seats(v.container)[1]!.querySelector("[data-talk]")).not.toBeNull();
    expect(seats(v.container)[0]!.querySelector("[data-talk]")).toBeNull();
    const cleared = tableView({ ...playing, talk: { 1: null } });
    await v.push({ ...cleared, version: 10, view: { ...cleared.view!, version: 10 } } as ViewDocLoose);
    expect(seats(v.container)[1]!.querySelector("[data-caption]")!.textContent).toBe("Judging");
    expect(seats(v.container)[1]!.querySelector("[data-talk]")).toBeNull();
    v.unmount();

    const compact = await scene({ n: 6, phase: "WRITING", talk: { 1: "Hurry up" } });
    const seat = seats(compact.container)[1]!;
    expect(seat.dataset["density"]).toBe("compact");
    expect(seat.querySelector("[data-caption]")!.textContent).toBe("Hurry up");
    expect(seat.querySelector("[data-caption]")!.className).toContain("sr-only");
    expect(seat.getAttribute("title")).toContain("Hurry up");
    expect(seat.querySelector("[data-talk]")).not.toBeNull();
    compact.unmount();
  });

  // #233 V4: lobby captions read "here" at both densities, with talk and Left/Removed precedence intact.
  test("lobby seats read here in the full caption and the compact title/sr-only text; talk and Left/Removed still win", async () => {
    const full = await scene({ n: 4, phase: "LOBBY" });
    expect(seats(full.container).map((li) => li.querySelector("[data-caption]")!.textContent)).toEqual(["here", "here", "here", "here"]);
    full.unmount();
    const compact = await scene({ n: 6, phase: "LOBBY", talk: { 1: "Nice" }, departed: [4] });
    const list = seats(compact.container);
    expect(list[0]!.dataset["density"]).toBe("compact");
    expect(list[0]!.querySelector("[data-caption]")!.textContent).toBe("here");
    expect(list[0]!.querySelector("[data-caption]")!.className).toContain("sr-only");
    expect(list[0]!.getAttribute("title")).toBe("Name0, Host, here");
    expect(list[1]!.querySelector("[data-caption]")!.textContent).toBe("Nice");
    expect(list[1]!.getAttribute("title")).toContain("Nice");
    expect(list[4]!.querySelector("[data-caption]")!.textContent).toBe("Left");
    expect(list[4]!.getAttribute("title")).toContain("Left");
    compact.unmount();
  });

  // #203 B3: a compact plate's talk is a visible, aria-hidden one-line bubble in a layer beside the seat list (the plate clips its own overflow).
  test("a compact table draws a visible aria-hidden bubble with the raw emote text beside the seat list, and none when talk is null, the seat is gone or the plates are full", async () => {
    const bubbles = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-talk-bubble]")];
    const talking = await scene({ n: 6, phase: "WRITING", talk: { 1: "Hurry up", 4: "GG" } });
    await waitFor(() => expect(bubbles(talking.container).length).toBe(2)); // the layer rides the lazy Sheets chunk
    const found = bubbles(talking.container);
    expect(found.map((b) => [b.dataset["seatId"], b.textContent])).toEqual([[pid(1), "Hurry up"], [pid(4), "GG"]]);
    for (const b of found) {
      expect(b.closest("[aria-hidden='true']")).not.toBeNull();
      expect(b.closest("ol, li")).toBeNull();
      expect(b.closest("[data-table-scene]")).not.toBeNull();
      expect(b.className).toContain("bg-seat");
      expect(b.style.left).toContain("%");
    }
    expect(seats(talking.container).filter((li) => li.querySelector("[data-talk]") !== null).map((li) => li.querySelector("[data-caption]")!.textContent)).toEqual(["Hurry up", "GG"]);
    expect(seats(talking.container).every((li) => li.querySelector("[data-talk-bubble]") === null)).toBe(true);
    talking.unmount();

    const quiet = await scene({ n: 6, phase: "WRITING" });
    expect(bubbles(quiet.container)).toEqual([]);
    quiet.unmount();
    const gone = await scene({ n: 6, phase: "PLAYING", roundPhase: "JUDGING", departed: [1], talk: { 1: "Nice" } });
    expect(bubbles(gone.container)).toEqual([]);
    gone.unmount();
    const full = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", talk: { 1: "Nice" } });
    expect(bubbles(full.container)).toEqual([]);
    full.unmount();
  });

  test("a paused table dims the bubble's frame like the plates' avatars and keeps its text at full opacity", async () => {
    const playing = { n: 6, phase: "PLAYING", roundPhase: "SUBMITTING", talk: { 1: "Nice" } } as const;
    const live = await scene(playing);
    await waitFor(() => expect(live.container.querySelector("[data-talk-bubble]")).not.toBeNull());
    expect(live.container.querySelector("[data-talk-bubble]")!.hasAttribute("data-dimmed")).toBe(false);
    live.unmount();
    const paused = await scene({ ...playing, paused: true });
    await waitFor(() => expect(paused.container.querySelector("[data-talk-bubble]")).not.toBeNull());
    const bubble = paused.container.querySelector<HTMLElement>("[data-talk-bubble]")!;
    expect(bubble.hasAttribute("data-dimmed")).toBe(true);
    expect(bubble.className).toContain("border-muted/50");
    expect(bubble.className).not.toMatch(/(^|\s)opacity-/);
    expect(bubble.closest("[data-talk-layer]")!.className).not.toMatch(/(^|\s)opacity-/);
    paused.unmount();
  });

  test("the bubble layer leaves the seat list, its order and the one announcement alone", async () => {
    const v = await scene({ n: 10, phase: "WRITING", talk: { 2: "Wow" } });
    await waitFor(() => expect(v.container.querySelector("[data-talk-bubble]")).not.toBeNull());
    expect(seats(v.container).length).toBe(10);
    expect(v.container.querySelectorAll("ol[aria-label='Seats at the table'] > *").length).toBe(10);
    const layer = v.container.querySelector("[data-talk-layer]")!;
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']").length).toBe(0);
    v.unmount();
  });

  test("the pause, departure and result layers are inert elements", async () => {
    const v = await scene({ n: 4, phase: "PLAYING", paused: true });
    const layers = [...v.container.querySelectorAll<HTMLElement>("[data-layer]")];
    expect(layers.map((l) => l.dataset["layer"]).sort()).toEqual(["departure", "pause", "result"]);
    expect(layers.map((l) => [l.dataset["layer"], l.dataset["active"]]).sort()).toEqual([["departure", "false"], ["pause", "true"], ["result", "false"]]);
    for (const l of layers) expect(l.textContent).toBe("");
  });

  test("a seat names more than 10 never draws the displaced holder", async () => {
    const v = await scene({ n: 11, phase: "PLAYING", departed: [4] });
    const names = seats(v.container).map((li) => li.querySelector("[data-seat-name]")!.textContent);
    expect(names.length).toBe(10);
    expect(names.join()).not.toContain("Name4,");
    expect(names).toContain("Name10");
  });

  test("the sprite is a function of the id: another name draws the same avatar", async () => {
    const a = await scene({ n: 4, phase: "LOBBY" });
    const first = seats(a.container).map((li) => li.querySelector("svg")!.outerHTML);
    a.unmount();
    const b = await scene({ n: 4, phase: "LOBBY", names: { 0: "Zed", 1: "Quinn", 2: "A very long name indeed", 3: "X" } });
    expect(seats(b.container).map((li) => li.querySelector("svg")!.outerHTML)).toEqual(first);
    expect(pid(0)).toBe("p_aaaaaaaa");
  });

  test("the screen keeps its state when the first view arrives", async () => {
    const v = await renderGame(<TableScene><Screen id="probe"><input aria-label="probe" /></Screen></TableScene>, null);
    const input = v.getByLabelText("probe") as HTMLInputElement;
    input.focus();
    input.value = "typed";
    await v.push(tableView({ n: 4, phase: "PLAYING" }));
    expect(v.container.querySelector("[data-table-scene]")).not.toBeNull();
    expect(v.getByLabelText("probe")).toBe(input);
    expect(input.value).toBe("typed");
    expect(document.activeElement).toBe(input);
  });

  test("a screen with no table (table false) keeps its node when the table comes back", async () => {
    let toggle!: (on: boolean) => void;
    const App = () => {
      const [table, setTable] = useState(false);
      toggle = setTable;
      return <TableScene table={table}><Screen id="probe"><input aria-label="probe" /></Screen></TableScene>;
    };
    const v = await renderGame(<App />, null);
    await v.push(tableView({ n: 4, phase: "PLAYING" }));
    expect(v.container.querySelector("[data-table-scene]")).toBeNull();
    const input = v.getByLabelText("probe");
    await act(async () => toggle(true));
    expect(v.container.querySelector("[data-table-scene]")).not.toBeNull();
    expect(v.getByLabelText("probe")).toBe(input);
  });

  test("a full seat shows judge, leader and host as visible wrapping chips and clamps the caption to two lines (#196)", () => {
    const model = { id: pid(1), name: "Quinn", score: 3, status: "removed", joinOrder: 1, isHost: true, isJudge: true, isViewer: false, leader: true, departure: { round: 2, withdrawn: true }, progress: null, slot: 1, played: false, sittingOut: false, talk: null };
    const { container } = render(<ol><Seat seat={model} base="judging" at={{ x: 14, y: 88 }} /></ol>);
    const badges = container.querySelector<HTMLElement>("[data-badges]")!;
    expect(badges.className).toContain("flex-wrap");
    expect(badges.style.height).toBe(`${SEAT_LINES_PX.badges}px`);
    expect([...badges.children].map((b) => b.textContent)).toEqual(["Judge", "Leader", "Host"]);
    for (const badge of [...badges.children] as HTMLElement[]) {
      expect(badge.className).not.toContain("sr-only");
      expect(badge.className).toContain("bg-seat");
    }
    const caption = container.querySelector<HTMLElement>("[data-caption]")!;
    expect(caption.textContent).toBe("Removed, card withdrawn");
    expect(caption.className).toContain("line-clamp-2");
    expect(caption.className).not.toContain("line-clamp-" + "3");
    expect(caption.className).not.toContain("truncate");
    expect(caption.parentElement!.style.height).toBe("28px");
    expect(caption.className).toContain("bg-seat");
  });

  // #209: the e2e `expectPlayers` reads the seats list's nameplates in join order (`[data-seat-name]`, stripping the viewer's
  // sr-only "(you)"). A seated player has no Players roster; the seats list is the one named list and names everyone.
  const namedLists = (c: HTMLElement) => [...c.querySelectorAll("ul[aria-label], ol[aria-label], [role='list'][aria-label]")].map((l) => l.getAttribute("aria-label"));
  test("a table-mounted player lobby has no Players roster and one seats list naming everyone in join order", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__player");
    const named = namedLists(v.container);
    expect(new Set(named).size).toBe(named.length);
    expect(v.queryAllByRole("list", { name: "Players" })).toHaveLength(0);
    const seatsList = v.getAllByRole("list", { name: "Seats at the table" });
    expect(seatsList).toHaveLength(1);
    const names = [...seatsList[0]!.querySelectorAll("[data-seat-name]")].map((el) => el.textContent!.replace(/ \(you\)$/, ""));
    const people = (parsed("lobby__player").view as { players: Array<{ name: string; joinOrder: number }> }).players.slice().sort((a, b) => a.joinOrder - b.joinOrder);
    expect(names).toEqual(people.map((p) => p.name));
    expect(v.container.querySelectorAll("ol[aria-label='Seats at the table'] [data-name]").length).toBe(0);
  });

  // Host fixtures keep one compact Players roster outside the seats list (with its existing Remove controls), and no two
  // named lists may share a name (CI found the duplicate-name shape once, unit tests did not).
  test("host lobbies keep one compact Players roster outside the seats list, with no two lists named alike", async () => {
    for (const [fixture, kind] of [["lobby__host", "seat"], ["lobby__unseatedHost", "host"]] as const) {
      const v = await renderGame(<GameBody gameId="g" />, fixture, { kind });
      const named = namedLists(v.container);
      expect([fixture, new Set(named).size]).toEqual([fixture, named.length]);
      const roster = v.getAllByRole("list", { name: "Players" });
      expect([fixture, roster.length]).toEqual([fixture, 1]);
      expect([fixture, roster[0]!.closest("ol[aria-label='Seats at the table']")]).toEqual([fixture, null]);
      const people = (parsed(fixture).view as { players: Array<{ name: string }> }).players;
      expect([fixture, [...roster[0]!.querySelectorAll("[data-name]")].map((el) => el.textContent)]).toEqual([fixture, people.map((p) => p.name)]);
      expect(v.getAllByRole("list", { name: "Seats at the table" })).toHaveLength(1);
      expect(v.getAllByRole("button", { name: /^Remove / })).toHaveLength(fixture === "lobby__unseatedHost" ? people.length : people.length - 1);
      v.unmount();
    }
  });

  test("no view yet or a departed view draws the children alone", async () => {
    const v = await renderGame(<TableScene><Screen id="probe"><h1>Probe</h1></Screen></TableScene>, null);
    expect(v.container.querySelector("[data-table-scene]")).toBeNull();
    expect(v.getByRole("heading", { name: "Probe" })).toBeDefined();
  });
});

// #160 (LLD 7 section 7.1a, as built in 6.4): each writing seat shows its saved count and a meter, from `progress` alone.
/** The committed writing fixtures predate 5.13 and carry a green write target; a pack game composes green 0 (as Write.test does). */
async function packWrite(fixture: string) {
  const v = await renderGame(<GameBody gameId="g" />, fixture);
  const doc = parsed(fixture);
  const view = doc.view as unknown as { version: number; you: { writeTarget: object | null; cardsLeft: object | null } };
  const you = { ...view.you, writeTarget: view.you.writeTarget === null ? null : { ...view.you.writeTarget, green: 0 }, cardsLeft: view.you.cardsLeft === null ? null : { ...view.you.cardsLeft, green: 0 } };
  await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, you } } as unknown as ViewDocLoose);
  return v;
}

describe("writing scene seats (#160)", () => {
  const meters = (li: Element) => [...li.querySelectorAll("[role='meter']")];
  test("W2 a writing seat has a named meter 0 to target at the saved count; none on finished, other bases or a late joiner", async () => {
    const v = await scene({ n: 4, phase: "WRITING", ready: [3], readyKeepsProgress: true, saved: { 0: 4, 1: 0, 2: 10, 3: 6 } });
    const [a, b, c, d] = seats(v.container);
    const m = meters(a!)[0]!;
    expect(m.getAttribute("aria-valuenow")).toBe("4");
    expect(m.getAttribute("aria-valuemin")).toBe("0");
    expect(m.getAttribute("aria-valuemax")).toBe("10");
    expect(m.getAttribute("aria-label")).toContain("Name0");
    expect(meters(b!)[0]!.getAttribute("aria-valuenow")).toBe("0");
    expect(meters(c!)[0]!.getAttribute("aria-valuenow")).toBe("10");
    expect(a!.querySelector("[data-caption]")!.textContent).toBe("Writing 4 of 10");
    expect(meters(d!).length).toBe(0);
    expect(d!.querySelector("[data-caption]")!.textContent).toContain("Finished writing");
    for (const o of [{ phase: "LOBBY" }, { phase: "PLAYING", roundPhase: "SUBMITTING" }, { phase: "PLAYING", roundPhase: "JUDGING" }, { phase: "FINISHED" }] as const) {
      const w = await scene({ n: 4, ...o });
      expect(w.container.querySelectorAll("[role='meter']").length).toBe(0);
      w.unmount();
    }
    const late = await scene({ n: 5, phase: "PLAYING", lateJoiner: true });
    expect(late.container.querySelectorAll("[role='meter']").length).toBe(0);
    const gone = await scene({ n: 4, phase: "WRITING", departed: [1] });
    expect(meters(seats(gone.container)[1]!).length).toBe(0);
  });

  test("W3 counts only: the DOM holds each seat's progress numbers, never cardsLeft or the viewer's hand", async () => {
    const v = await scene({ n: 4, phase: "WRITING", saved: { 0: 1, 1: 2, 3: 9 } });
    const captions = seats(v.container).map((li) => li.querySelector("[data-caption]")!.textContent);
    expect(captions).toEqual(["Writing 1 of 10", "Writing 2 of 10", "Writing 3 of 10", "Writing 9 of 10"]);
    // Every writer's cardsLeft differs (41 to 44) from its saved count: none of them may appear in any seat's text or meter.
    const live = tableViewOf({ n: 4, phase: "WRITING" }) as unknown as { players: Array<{ cardsLeft: { red: number } | null }> };
    const cardsLeft = live.players.map((p) => String(p.cardsLeft!.red));
    expect(cardsLeft).toEqual(["41", "42", "43", "44"]);
    for (const li of seats(v.container)) {
      const meter = li.querySelector("[role='meter']")!;
      const shown = [li.textContent!, meter.getAttribute("aria-valuenow")!, meter.getAttribute("aria-valuemax")!, meter.getAttribute("aria-label")!, meter.innerHTML];
      for (const n of cardsLeft) expect([n, shown.some((x) => x.includes(n))]).toEqual([n, false]);
    }
    expect(v.container.textContent).not.toContain(HAND_MARKER);
  });

  test("W7 a rev-5 doc without progress renders a plain Writing caption and no meter", async () => {
    const doc = tableView({ n: 4, phase: "WRITING" });
    const view = doc.view as unknown as { players: Array<Record<string, unknown>> };
    const old = { ...doc, view: { ...view, players: view.players.map(({ progress: _p, ...rest }) => rest) } };
    const v = await renderGame(<TableScene><Screen id="probe"><h1>Probe</h1></Screen></TableScene>, null);
    await v.push(ViewDocLooseSchema.parse(old));
    expect(seats(v.container)[0]!.querySelector("[data-caption]")!.textContent).toBe("Writing");
    expect(v.container.querySelectorAll("[role='meter']").length).toBe(0);
  });

  test("W6 the table, the primer and the Write screen share one scene: the late joiner caption and banner, no meter", async () => {
    const v = await packWrite("submitting__player-late-joiner-writing");
    expect(v.container.querySelector("[data-table-scene]")).not.toBeNull();
    await v.findByText("You joined a game in progress. Write your cards, then you'll be dealt in next round");
    expect(v.getByText("How a round works")).toBeDefined();
    expect(v.container.querySelectorAll("[role='meter']").length).toBe(0);
    expect(v.container.textContent).toContain("Dealt in next round");
  });

  test("W8 the primer precedes the red list inside the scene", async () => {
    const v = await packWrite("writing__player-writer");
    const primer = await v.findByText("How a round works");
    const list = v.container.querySelector("[data-screen='write'] input")!;
    expect(before(primer, list)).toBe(true);
    expect(before(list, primer)).toBe(false); // negative control: `before` reads DOM order, not just truth
  });

  test("W5 a finished seat reads Finished writing and Ready renders in the scene", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "writing__player-finished");
    expect(await v.findByRole("heading", { name: "You're ready" })).toBeDefined();
    expect(v.container.querySelector("[data-screen='ready']")).not.toBeNull();
    const mine = v.container.querySelector("[data-viewer]")!;
    expect(mine.querySelector("[data-caption]")!.textContent).toContain("Finished writing");
    expect(mine.querySelector("[role='meter']")).toBeNull();
    expect(v.getByRole("heading", { name: "You're ready" })).toBeDefined();
  });
});

// HT6, HT7 amended by #181: no persistent seat face-down marker; the pool carries one seat-less card per submittedBy and
// the played caption/check/outline/title remain.
describe("played seats and the pool without a seat face-down marker (HT6, HT7, #181)", () => {
  async function game(o: TableViewOptions) {
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push(tableView(o));
    return v;
  }
  const marks = (c: HTMLElement) => [...c.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map((li) => li.querySelector("[data-facedown]"));
  const poolCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
  const SUBMITTING = { phase: "PLAYING", roundPhase: "SUBMITTING" } as const;

  test("zero seat [data-facedown] at full and compact densities; pool count equals submittedBy and every card is an identical plain back; captions still say Played", async () => {
    for (const n of [3, 5, 10]) {
      const v = await game({ n, ...SUBMITTING, viewerSubmitted: true, played: [0, 2, 3] });
      const by = tableViewOf({ n, ...SUBMITTING, viewerSubmitted: true, played: [0, 2, 3] });
      const submittedBy = by.kind === "live" ? by.round!.submittedBy : [];
      expect(submittedBy.length).toBeGreaterThan(0);
      const found = marks(v.container);
      expect(found.filter(Boolean)).toHaveLength(0);
      await waitFor(() => expect(poolCards(v.container)).toHaveLength(submittedBy.length));
      expect(poolCards(v.container)).toHaveLength(submittedBy.length);
      expect(poolCards(v.container).filter((c) => c.hasAttribute("data-pool-own"))).toHaveLength(0);
      expect(poolCards(v.container).filter((c) => c.hasAttribute("data-pool-facedown"))).toHaveLength(submittedBy.length);
      expect(v.container.querySelectorAll("[data-pool-own], [data-yours]")).toHaveLength(0);
      for (const card of poolCards(v.container)) {
        expect(card.textContent).toBe("");
        expect(card.children).toHaveLength(0);
        expect(card.hasAttribute("data-pool-facedown")).toBe(true);
        expect(card.getAttribute("data-pool-card")).toBe("");
        expect(card.getAttribute("data-pose")).toBe("card");
        expect(card.className).toBe(poolCards(v.container)[0]!.className);
        expect(card.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
      }
      const seatsNow = seats(v.container);
      const fullSeats = densityFor(n) === "full";
      seatsNow.forEach((li, i) => {
        if (submittedBy.includes(pid(i))) {
          expect(li.querySelector("[data-caption]")!.textContent).toBe(fullSeats ? "\u2713 Played" : "Played");
          expect(li.querySelector("[data-outline]")).not.toBeNull();
        }
        const check = li.querySelector("[data-glyph='check'], [data-outline]");
        if (submittedBy.includes(pid(i))) expect(check).not.toBeNull();
      });
      // Planted negative control: the same check catches a marker on a seat.
      const planted = document.createElement("span");
      planted.setAttribute("data-facedown", "");
      seatsNow[0]!.append(planted);
      expect(marks(v.container).filter(Boolean)).toHaveLength(1);
      planted.remove();
      expect(marks(v.container).filter(Boolean)).toHaveLength(0);
      v.unmount();
    }
  });

  test("no seat face-down marker in the lobby, writing, judging, over, departed or late-join seats", async () => {
    const cases: TableViewOptions[] = [
      { n: 5, phase: "LOBBY" }, { n: 5, phase: "WRITING" }, { n: 5, phase: "PLAYING", roundPhase: "JUDGING" }, { n: 5, phase: "FINISHED" },
      { n: 5, ...SUBMITTING, departed: [2], viewerIndex: 3 }, { n: 5, ...SUBMITTING, lateJoiner: true, viewerIndex: 3, departed: [2] },
    ];
    for (const o of cases) {
      const v = await game(o);
      expect(marks(v.container).filter(Boolean)).toHaveLength(0);
      expect(v.container.querySelectorAll("[data-facedown]")).toHaveLength(0);
      v.unmount();
    }
  });

  test("HT6 a submitted viewer sees Submitted: no radios, no hand text, their play once, one main, Played and one plain back in the pool", async () => {
    const v = await game({ n: 5, ...SUBMITTING, viewerSubmitted: true });
    expect(v.container.querySelector("[data-screen]")!.getAttribute("data-screen")).toBe("submitted");
    expect(v.queryAllByRole("radio")).toHaveLength(0);
    expect(v.container.textContent).not.toContain(HAND_MARKER);
    const note = v.container.querySelectorAll("[data-submitted-note]");
    expect(note).toHaveLength(1);
    expect(note[0]!.textContent).toBe(`You played: \u201c${SUBMISSION_MARKER}\u201d. The judge sees plays in a shuffled order, with no names.`);
    expect(v.container.textContent).not.toContain(`You played: ${SUBMISSION_MARKER}`);
    expect(v.container.querySelectorAll("main")).toHaveLength(1);
    expect(v.container.querySelectorAll("[data-facedown]")).toHaveLength(0);
    expect(v.container.querySelector("[data-viewer] [data-caption]")!.textContent).toBe("\u2713 Played");
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(1));
    const card = poolCards(v.container)[0]!;
    expect(card.hasAttribute("data-pool-facedown")).toBe(true);
    expect(card.hasAttribute("data-pool-own")).toBe(false);
    expect(card.getAttribute("data-pool-card")).toBe("");
    expect(card.getAttribute("data-pose")).toBe("card");
    expect(card.textContent).toBe("");
    expect(card.children).toHaveLength(0);
    expect(card.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
    expect(v.container.querySelectorAll("[data-pool-own], [data-yours]")).toHaveLength(0);
    expect(v.container.querySelector("[data-felt]")!.getAttribute("aria-hidden")).toBe("true");
    expect(v.container.querySelector("[data-felt]")!.textContent).not.toContain(SUBMISSION_MARKER);
    expect(v.container.querySelector("[data-felt]")!.textContent).not.toContain("Yours");
    v.unmount();
  });
});

// #253 (LLD 7 sections 7.1a, 7.2 and 7.4): on Submitted the felt draws every submittedBy id, including the viewer's own play,
// as the same plain face-down red CARD back; no own/Yours hook, tag copy, face-up mark or play text reaches the felt. Other
// audiences see identical backs, judging reveal order is unchanged, and the pool is never treated as empty while a play is in it.
describe("submitting pool is all identical backs, including the viewer's own play (#253)", () => {
  async function game(o: TableViewOptions) {
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push(tableView(o));
    return v;
  }
  const SUBMITTING = { phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
  const poolCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
  const leaks = (el: Element): string[] => el.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a));
  const backProblems = (c: HTMLElement): string[] => {
    const problems: string[] = [];
    const cards = poolCards(c);
    const felt = c.querySelector("[data-felt]");
    if (c.querySelector("[data-pool-own]") !== null) problems.push("own hook");
    if (c.querySelector("[data-yours]") !== null) problems.push("yours hook");
    if ((felt?.textContent ?? "").includes("Yours")) problems.push("yours text");
    if ((felt?.textContent ?? "").includes(SUBMISSION_MARKER)) problems.push("play text");
    for (const card of cards) {
      if (card.hasAttribute("data-pool-own")) problems.push("own card");
      if (!card.hasAttribute("data-pool-facedown")) problems.push("not facedown");
      if (card.getAttribute("data-pool-card") !== "") problems.push("card hook");
      if (card.getAttribute("data-pose") !== "card") problems.push("pose");
      if (card.textContent !== "") problems.push("card text");
      if (card.children.length !== 0) problems.push("card mark");
      if (leaks(card).length > 0) problems.push("card leak");
      if (card.className !== cards[0]!.className) problems.push("not identical");
    }
    return [...new Set(problems)];
  };

  test("viewer's own play is an identical plain back among the backs in submittedBy order at both densities", async () => {
    for (const n of [5, 10]) {
      const o: TableViewOptions = { n, ...SUBMITTING, viewerIndex: 2, viewerSubmitted: true, played: [0, 2, 3] };
      const v = await game(o);
      const submittedBy = (tableViewOf(o) as Extract<GameViewLoose, { kind: "live" }>).round!.submittedBy;
      expect(submittedBy).toEqual([pid(0), pid(2), pid(3)]);
      await waitFor(() => expect(poolCards(v.container)).toHaveLength(submittedBy.length));
      const cards = poolCards(v.container);
      expect(cards).toHaveLength(submittedBy.length);
      expect(cards.map((c) => c.hasAttribute("data-pool-facedown"))).toEqual([true, true, true]);
      expect(cards.map((c) => c.hasAttribute("data-pool-own"))).toEqual([false, false, false]);
      expect(cards.every((c) => c.className === cards[0]!.className)).toBe(true);
      expect(cards[0]!.className.split(" ")).toEqual(expect.arrayContaining(["h-9", "w-6", "bg-card-red", "border-card-red-text"]));
      expect(cards[0]!.className).not.toContain("justify-center");
      expect(cards.every((c) => c.textContent === "" && c.children.length === 0)).toBe(true);
      expect(backProblems(v.container)).toEqual([]);
      expect(v.container.querySelector("[data-felt]")!.getAttribute("aria-hidden")).toBe("true");
      // Planted controls: an own hook, Yours tag, play text, face-up shape and mark are caught.
      const pool = v.container.querySelector("[data-area='pool']")!;
      const planted = document.createElement("div");
      planted.setAttribute("data-pool-card", "");
      planted.setAttribute("data-pool-own", "");
      planted.textContent = SUBMISSION_MARKER;
      pool.append(planted);
      expect(backProblems(v.container)).toEqual(expect.arrayContaining(["own hook", "own card", "card text", "play text", "not identical"]));
      planted.remove();
      const tag = document.createElement("span");
      tag.setAttribute("data-yours", "");
      tag.textContent = "Yours";
      pool.append(tag);
      expect(backProblems(v.container)).toEqual(expect.arrayContaining(["yours hook"]));
      tag.remove();
      const mark = document.createElement("span");
      cards[1]!.append(mark);
      expect(backProblems(v.container)).toContain("card mark");
      mark.remove();
      cards[1]!.removeAttribute("data-pool-facedown");
      expect(backProblems(v.container)).toContain("not facedown");
      v.unmount();
    }
  });

  test("compact submitting back rows use gap-0.5 while compact face-up judging rows keep gap-1", async () => {
    const row = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-area='pool'] > div.flex.items-center")!;
    const submitting = await game({ n: 10, ...SUBMITTING, played: [0, 2, 3, 4, 5, 6, 7, 8] });
    await waitFor(() => expect(poolCards(submitting.container)).toHaveLength(8));
    expect(poolCards(submitting.container).every((c) => c.hasAttribute("data-pool-facedown"))).toBe(true);
    expect(row(submitting.container).className.split(/\s+/)).toContain("gap-0.5");
    expect(row(submitting.container).className.split(/\s+/)).not.toContain("gap-1");
    submitting.unmount();
    const judging = await game({ n: 10, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3, 4, 5, 6, 7, 8] });
    await waitFor(() => expect(poolCards(judging.container)).toHaveLength(8));
    expect(poolCards(judging.container).every((c) => !c.hasAttribute("data-pool-facedown"))).toBe(true);
    expect(row(judging.container).className.split(/\s+/)).toContain("gap-1");
    expect(row(judging.container).className.split(/\s+/)).not.toContain("gap-0.5");
    judging.unmount();
  });

  test("non-submitters, spectators, the unseated host and judging views stay unchanged with no own card or Yours tag", async () => {
    const cases: Array<[string, TableViewOptions]> = [
      ["unsubmitted player", { n: 5, ...SUBMITTING, viewerIndex: 2, played: [0, 3] }],
      ["other submitted seats", { n: 5, ...SUBMITTING, viewerIndex: 2, played: [0, 3], viewerSubmitted: false }],
      ["spectator", { n: 5, ...SUBMITTING, audience: "spectator", played: [0, 2, 3], viewerSubmitted: true }],
      ["unseated host", { n: 5, ...SUBMITTING, audience: "host", played: [0, 2, 3], viewerSubmitted: true }],
    ];
    for (const [label, o] of cases) {
      const v = await game(o);
      const expected = (tableViewOf(o) as Extract<GameViewLoose, { kind: "live" }>).round!.submittedBy.length;
      await waitFor(() => expect(poolCards(v.container), label).toHaveLength(expected));
      const cards = poolCards(v.container);
      expect(cards.length, label).toBeGreaterThan(0);
      expect(backProblems(v.container), label).toEqual([]);
      for (const card of cards) {
        expect(card.hasAttribute("data-pool-facedown"), label).toBe(true);
        expect(card.hasAttribute("data-pool-own"), label).toBe(false);
        expect(card.textContent, label).toBe("");
        expect(leaks(card), label).toEqual([]);
      }
      expect(cards.every((c) => c.className === cards[0]!.className), label).toBe(true);
      expect(v.container.querySelectorAll("[data-pool-own], [data-yours]"), label).toHaveLength(0);
      v.unmount();
    }
    // Judging: the reveal is unchanged; no own card or tag leaks into it even when the viewer submitted.
    const judging: TableViewOptions = { n: 5, phase: "PLAYING", roundPhase: "JUDGING", viewerIndex: 2, viewerSubmitted: true, played: [0, 2, 3] };
    const v = await game(judging);
    const reveal = (tableViewOf(judging) as Extract<GameViewLoose, { kind: "live" }>).round!.reveal!;
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(reveal.length));
    expect(poolCards(v.container).map((c) => c.getAttribute("data-pool-card"))).toEqual(reveal.map((c) => c.submissionId));
    expect(v.container.querySelectorAll("[data-pool-own], [data-yours]")).toHaveLength(0);
    expect(poolCards(v.container).every((c) => !c.hasAttribute("data-pool-facedown") && c.textContent === "")).toBe(true);
    v.unmount();
  });

  test("the viewer's own play text, pitch and cardId never reach the felt or any pool card", async () => {
    const base = tableView({ n: 5, ...SUBMITTING, viewerIndex: 2, viewerSubmitted: true, played: [0, 2, 3] });
    const view = base.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const marker = "OWN-SECRET-253";
    const ownCardId = "c_abcdefghij";
    const next = {
      ...view,
      version: view.version + 1,
      you: { ...view.you, yourSubmission: { cardId: ownCardId, text: marker, pitch: "PITCH-253" } },
    };
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push({ ...base, version: base.version + 1, view: next } as ViewDocLoose);
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(3));
    const felt = v.container.querySelector("[data-felt]")!;
    expect(felt.textContent).not.toContain(marker);
    expect(felt.textContent).not.toContain("PITCH-253");
    expect(felt.innerHTML).not.toContain(ownCardId);
    expect(felt.textContent).not.toContain("Yours");
    for (const card of poolCards(v.container)) {
      expect(card.outerHTML).not.toContain(ownCardId);
      expect(card.hasAttribute("data-pool-facedown")).toBe(true);
      expect(card.hasAttribute("data-pool-own")).toBe(false);
    }
    expect(v.container.querySelector("[data-screen] [data-submitted-note]")!.textContent).toContain(marker);
    expect(v.container.querySelectorAll("[data-pool-own], [data-yours]")).toHaveLength(0);
    v.unmount();
  });

  test("the result card never replaces a non-empty back-only submitting pool (drawn requires an empty pool)", async () => {
    const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
    await v.push(tableView({ n: 5, ...SUBMITTING, viewerIndex: 2, viewerSubmitted: true, played: [2] }));
    await act(async () => {
      v.f.listener("rounds").next(snap(roundDoc(1, { winnerCardId: "c_0000000w01" })));
      await flush();
    });
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(1));
    expect(v.container.querySelector("[data-result-card]")).toBeNull();
    expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
    expect(poolCards(v.container)[0]!.hasAttribute("data-pool-facedown")).toBe(true);
    expect(poolCards(v.container)[0]!.hasAttribute("data-pool-own")).toBe(false);
    v.unmount();
  });
});

// V1–V4 (#181; LLD 7 section 7.1a): pose loops on fixture tables of 4 (full) and 10 (compact), driven by local timing.
function fakeClock() {
  const realNow = Date.now;
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  let now = 1_000_000;
  let next = 0;
  const timers = new Map<number, { fn: () => void; at: number; ms: number }>();
  Date.now = () => now;
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    const wait = ms ?? 0;
    if (wait < 1000) return realSet(fn as TimerHandler, wait, ...args);
    const id = ++next;
    if (typeof fn === "function") timers.set(id, { fn: () => fn(...args), at: now + wait, ms: wait });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    if (!timers.delete(id as number)) realClear(id as ReturnType<typeof setTimeout>);
  }) as typeof clearTimeout;
  const advance = (ms: number) => {
    now += ms;
    const due = [...timers.entries()].filter(([, t]) => t.at <= now);
    for (const [id, t] of due) {
      timers.delete(id);
      t.fn();
    }
  };
  return {
    timers,
    advance,
    restore() {
      Date.now = realNow;
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    },
  };
}
const tileOf = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-seat-id='${id}'] [data-avatar]`)!;
const accentOf = (tile: HTMLElement) => tile.querySelector("[data-pose-accent]")?.getAttribute("data-pose-accent") ?? null;

describe("avatar pose loops on the fixture tables (#181)", () => {
  test("writing at N=4: writing seats play the writing loop with a pencil accent; a ready seat waits with arms; captions and meters stay", async () => {
    const clock = fakeClock();
    try {
      const v = await scene({ n: 4, phase: "WRITING", ready: [3], saved: { 0: 4, 1: 0, 2: 10, 3: 6 } });
      const list = seats(v.container);
      for (const i of [0, 1, 2]) {
        const tile = tileOf(list[i]!, pid(i));
        expect(tile.dataset["loop"]).toBe("writing");
        expect(tile.dataset["pose"]).toBe("writing");
        expect(tile.className).toContain("avatar-writing");
        expect(accentOf(tile)).toBe("pencil");
        expect(tile.getAttribute("aria-hidden")).toBe("true");
      }
      const ready = tileOf(list[3]!, pid(3));
      expect(ready.dataset["pose"]).toBe("idle");
      expect(accentOf(ready)).toBe("arms");
      expect(ready.dataset["loop"]).toBe("idle");
      expect(list[0]!.querySelector("[data-caption]")!.textContent).toBe("Writing 4 of 10");
      expect(list[3]!.querySelector("[data-caption]")!.textContent).toContain("Finished writing");
      expect(v.container.querySelectorAll("[role='meter']").length).toBe(3);
      expect(clock.timers.size).toBe(1);
      act(() => clock.advance(3000));
      expect(ready.dataset["loop"]).toBe("bored");
      expect(ready.className).toMatch(/avatar-bored-(foot-tap|watch-check|yawn)/);
      expect(ready.dataset["pose"]).toMatch(/^bored-(foot-tap|watch-check|yawn)$/);
      v.unmount();
    } finally { clock.restore(); }
  });

  test("submitting at N=4: judge and choosers think, a played seat waits then bored at grace and impatient at 20 s, still at 60 s", async () => {
    const clock = fakeClock();
    try {
      const v = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
      const list = seats(v.container);
      for (const i of [0, 1, 3]) {
        const tile = tileOf(list[i]!, pid(i));
        expect(tile.dataset["loop"]).toBe("thinking");
        expect(tile.dataset["pose"]).toBe("thinking");
        expect(tile.className).toContain("avatar-think");
        expect(accentOf(tile)).toBe("chin");
      }
      expect(list[1]!.querySelector("[data-badge='judge']")!.textContent).toBe("Judge");
      const played = tileOf(list[2]!, pid(2));
      expect(played.dataset["loop"]).toBe("idle");
      expect(accentOf(played)).toBe("arms");
      expect(list[2]!.querySelector("[data-caption]")!.textContent).toBe("\u2713 Played");
      act(() => clock.advance(3000));
      expect(played.dataset["loop"]).toBe("bored");
      expect(played.className).toContain("avatar-bored-");
      expect(played.dataset["pose"]).toMatch(/^bored-/);
      act(() => clock.advance(17000));
      expect(played.dataset["loop"]).toBe("impatient");
      expect(played.className).toContain("avatar-impatient");
      expect(played.dataset["pose"]).toBe("impatient");
      act(() => clock.advance(40000));
      expect(played.dataset["loop"]).toBe("still");
      expect(played.className).not.toMatch(/avatar-(idle|writing|think|bored|impatient)/);
      expect(played.dataset["pose"]).toBe("waiting");
      expect(accentOf(played)).toBe("arms");
      // Captions and the compact title still carry state; avatars stay aria-hidden.
      expect(list[2]!.querySelector("[data-caption]")!.textContent).toBe("\u2713 Played");
      for (const tile of v.container.querySelectorAll("[data-avatar]")) expect(tile.getAttribute("aria-hidden")).toBe("true");
      v.unmount();
    } finally { clock.restore(); }
  });

  test("N=10 compact: waiting loops rotate across foot-tap, watch-check and yawn by id, judge stays thinking, captions/titles carry state", async () => {
    const clock = fakeClock();
    try {
      const played = [0, 2, 3, 4, 5, 6, 7, 8, 9];
      const v = await scene({ n: 10, phase: "PLAYING", roundPhase: "SUBMITTING", played, talk: { 6: "Hurry up" } });
      const list = seats(v.container);
      for (const li of list) expect(li.dataset["density"]).toBe("compact");
      const judge = tileOf(list[1]!, pid(1));
      expect(judge.dataset["loop"]).toBe("thinking");
      expect(judge.className).toContain("avatar-think");
      expect(list[1]!.querySelector("[data-caption]")!.textContent).toBe("Judging");
      expect(list[1]!.getAttribute("title")).toContain("Judging");
      act(() => clock.advance(3000));
      const variants = new Set<string>();
      for (const i of played) {
        if (i === 6) continue; // talking overrides the waiting loop
        const tile = tileOf(list[i]!, pid(i));
        expect(tile.dataset["loop"]).toBe("bored");
        expect(tile.dataset["pose"]).toMatch(/^bored-(foot-tap|watch-check|yawn)$/);
        const variantsSeen = /avatar-bored-(foot-tap|watch-check|yawn)/.exec(tile.className)?.[1];
        expect(variantsSeen).toBeTruthy();
        variants.add(variantsSeen!);
      }
      expect(variants.size).toBe(3);
      const talked = tileOf(list[6]!, pid(6));
      expect(talked.dataset["loop"]).toBe("idle");
      expect(talked.dataset["expression"]).toBe("surprised");
      expect(list[6]!.querySelector("[data-caption]")!.textContent).toBe("Hurry up");
      expect(list[6]!.getAttribute("title")).toContain("Hurry up");
      for (const li of list) {
        expect(li.querySelector("[data-caption]")!.className).toContain("sr-only");
        expect(li.getAttribute("title")).toBeTruthy();
        expect(li.querySelector("[data-avatar]")!.getAttribute("aria-hidden")).toBe("true");
      }
      expect(variants.size).toBe(3);
      v.unmount();
    } finally { clock.restore(); }
  });

  test("talk overrides a played seat's waiting loop and clearing restores its prior timed pose; writing keeps its loop", async () => {
    const clock = fakeClock();
    try {
      const playing: TableViewOptions = { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 2: "Nice" } };
      const v = await scene(playing);
      const tile = () => v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(2)}'] [data-avatar]`)!;
      expect(tile().dataset["loop"]).toBe("idle");
      expect(tile().dataset["expression"]).toBe("surprised");
      expect(accentOf(tile())).toBeNull();
      act(() => clock.advance(10000));
      const cleared = tableView({ ...playing, talk: { 2: null } });
      await v.push(bumpDoc({ ...cleared, version: 10, view: { ...cleared.view!, version: 10 } } as ViewDocLoose, 10));
      expect(tile().dataset["loop"]).toBe("bored");
      expect(accentOf(tile())).toBe("arms");
      v.unmount();
      const w = await scene({ n: 4, phase: "WRITING", talk: { 0: "Hi" } });
      expect(tileOf(seats(w.container)[0]!, pid(0)).dataset["loop"]).toBe("writing");
      expect(tileOf(seats(w.container)[0]!, pid(0)).dataset["expression"]).toBe("surprised");
      w.unmount();
    } finally { clock.restore(); }
  });

  test("reduced motion renders each pose as a still frame with its accent, schedules no timer and adds no toss class", async () => {
    setReduceMotion(true);
    const clock = fakeClock();
    try {
      const v = await scene({ n: 4, phase: "WRITING", ready: [3] });
      const list = seats(v.container);
      expect(tileOf(list[0]!, pid(0)).dataset["loop"]).toBe("still");
      expect(tileOf(list[0]!, pid(0)).dataset["pose"]).toBe("writing");
      expect(accentOf(tileOf(list[0]!, pid(0)))).toBe("pencil");
      expect(accentOf(tileOf(list[3]!, pid(3)))).toBe("arms");
      for (const tile of v.container.querySelectorAll<HTMLElement>("[data-avatar]")) {
        expect(tile.dataset["loop"]).toBe("still");
        expect(tile.className).not.toMatch(/avatar-(idle|writing|think|bored|impatient|shot|toss)/);
      }
      expect(clock.timers.size).toBe(0);
      v.unmount();
      const playing = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
      const p = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
      const list2 = seats(p.container);
      expect(accentOf(tileOf(list2[1]!, pid(1)))).toBe("chin");
      expect(accentOf(tileOf(list2[2]!, pid(2)))).toBe("arms");
      expect(tileOf(list2[2]!, pid(2)).dataset["pose"]).toBe("waiting");
      await p.push(bumpDoc({ ...playing, version: 10, view: { ...playing.view!, version: 10, round: { ...(playing.view as Extract<GameViewLoose, { kind: "live" }>).round!, submittedBy: [pid(2), pid(3)] } } } as ViewDocLoose, 10));
      const poolCards = p.container.querySelectorAll("[data-area='pool'] [data-pool-facedown]");
      expect(poolCards).toHaveLength(2);
      for (const card of poolCards) expect(card.getAttribute("data-pose")).toBe("card");
      expect(p.container.querySelectorAll(".avatar-toss")).toHaveLength(0);
      expect(p.container.querySelectorAll("[data-flight='pool']")).toHaveLength(0);
      expect(clock.timers.size).toBe(0);
      p.unmount();
    } finally { clock.restore(); setReduceMotion(false); }
  });
});

// V2, V7, V8, V9 (#164; LLD 7 section 7.1a, Scenes submitting and judging, Anonymity): the felt's seat-less pool and the
// judge spotlight, from public fields only. No pool card names a seat; the reveal flips face-up in reveal order.
describe("the felt pool (V2, V7, V8)", () => {
  const poolCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
  /** Attribute names that could pair a pool card with a seat (position is allowed: the pool has its own order). */
  const leaks = (el: Element): string[] => el.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a));
  const bumped = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;
  const submitting = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
  async function game(o: TableViewOptions) {
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push(tableView(o));
    return v;
  }

  test("one empty, seat-free face-down card per submittedBy id while submitting", async () => {
    const v = await game({ ...submitting, played: [0, 1, 3] });
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(3));
    for (const c of poolCards(v.container)) {
      expect(c.textContent).toBe("");
      expect(leaks(c)).toEqual([]);
      expect(c.getAttribute("data-pool-card")).toBe("");
    }
    expect(v.container.querySelectorAll("[data-pool-card][data-seat-id], [data-pool-card][data-player-id]")).toHaveLength(0);
    // The planted control: the same check catches a seat attribute on a pool card.
    const planted = document.createElement("div");
    planted.setAttribute("data-pool-card", "");
    planted.setAttribute("data-seat-id", pid(0));
    expect(leaks(planted)).toEqual(["data-seat-id"]);
  });

  test("SUBMITTING to JUDGING rebuilds the pool: no arrival node or slot survives, the cards are in reveal order with no text", async () => {
    const v = await game({ ...submitting, played: [0, 1, 3] });
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(3));
    const arrived = poolCards(v.container);
    expect(arrived.map((c) => c.getAttribute("data-pool-card"))).toEqual(["", "", ""]);
    const judging = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1, 3], revealOrder: [2, 0, 1] });
    const reveal = (judging.view as Extract<GameViewLoose, { kind: "live" }>).round!.reveal!;
    await v.push(bumped(judging, 10));
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(reveal.length));
    const rebuilt = poolCards(v.container);
    // Rebuilt, not reused: every node is new, so nothing of the arrival order or position carries over.
    expect(rebuilt.some((c) => arrived.includes(c))).toBe(false);
    expect(rebuilt.map((c) => c.getAttribute("data-pool-card"))).toEqual(reveal.map((c) => c.submissionId));
    expect(rebuilt.map((c) => c.textContent)).toEqual(reveal.map(() => ""));
    for (const c of rebuilt) expect(leaks(c)).toEqual([]);
    // The arrival slots and the reveal slots are different orders: the reveal permutation is a derangement here.
    expect(rebuilt.map((c) => c.getAttribute("data-pool-card"))).not.toEqual(["", "", ""]);
  });

  test("no pool card names a player on the judge, non-judge, host and spectator judging views (V8)", async () => {
    for (const name of ["judging__judge", "judging__player-submitter", "judging__host", "judging__spectator"]) {
      const v = await renderGame(<GameBody gameId="g" />, name);
      await v.settle();
      const view = parsed(name).view as Extract<GameViewLoose, { kind: "live" }>;
      const names = view.players.map((p) => p.name);
      const ids = view.players.map((p) => p.id);
      const cards = [...v.container.querySelectorAll<HTMLElement>("[data-card], [data-pool-card]")];
      expect([name, cards.length > 0]).toEqual([name, true]);
      for (const card of cards) {
        for (const n of names) expect([name, card.textContent?.includes(n)]).toEqual([name, false]);
        for (const id of ids) expect([name, card.outerHTML.includes(id)]).toEqual([name, false]);
        expect([name, leaks(card)]).toEqual([name, []]);
      }
      v.unmount();
    }
  });

  test("the result layer draws the winning card between rounds from rounds/{resolved}, and hides once a play arrives (V4)", async () => {
    const doc = roundDoc(1, { winnerCardId: "c_0000000w01" });
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push(tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] }));
    expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
    await act(async () => {
      v.f.listener("rounds").next(snap(doc));
      await flush();
    });
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    const card = v.container.querySelector<HTMLElement>("[data-result-card]")!;
    expect(card.getAttribute("data-result-card")).toBe(doc.winnerCardId);
    expect(card.textContent).toBe("Winning 1");
    expect(leaks(card)).toEqual([]);
    expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("true");
    // The first play of the next round replaces it with the face-down pool.
    await v.push(bumped(tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0] }), 10));
    await waitFor(() => expect(poolCards(v.container)).toHaveLength(1));
    expect(v.container.querySelector("[data-result-card]")).toBeNull();
    expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
  });

  // #241 (LLD 7 section 7.1a): the winning card lives RESULT_TOAST_MS after it is first drawn, with or without reduced motion.
  for (const reduced of [false, true]) {
    test(`the winning card clears ${RESULT_TOAST_MS} ms after it is first drawn and stays gone until the next resolve (#241${reduced ? ", reduced motion" : ""})`, async () => {
      setReduceMotion(reduced);
      const clock = fakeClock();
      try {
        const v = await renderGame(<GameBody gameId="g" />, null);
        await v.push(tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] }));
        await act(async () => {
          v.f.listener("rounds").next(snap(roundDoc(1, { winnerCardId: "c_0000000w01" })));
          await flush();
        });
        await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
        await act(async () => clock.advance(RESULT_TOAST_MS - 1));
        expect(v.container.querySelector("[data-result-card]")).not.toBeNull();
        await act(async () => clock.advance(1));
        expect(v.container.querySelector("[data-result-card]")).toBeNull();
        expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
        expect(poolCards(v.container)).toHaveLength(0);
        v.unmount();
      } finally { clock.restore(); setReduceMotion(false); }
    });
  }

  test("the judge is spotlit by judgeId alone: one seat, and it moves with the id (V9)", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "judging__judge");
    await v.settle();
    const spots = [...v.container.querySelectorAll<HTMLElement>("[data-spotlight='judge']")];
    expect(spots).toHaveLength(1);
    expect(spots[0]!.getAttribute("data-seat-id")).toBe((parsed("judging__judge").view as Extract<GameViewLoose, { kind: "live" }>).round!.judgeId);
    const moved = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1, 3] });
    const view = { ...(moved.view as Extract<GameViewLoose, { kind: "live" }>), version: 10, round: { ...(moved.view as Extract<GameViewLoose, { kind: "live" }>).round!, judgeId: pid(3) } };
    await v.push({ ...moved, version: 10, view } as ViewDocLoose);
    const after = [...v.container.querySelectorAll<HTMLElement>("[data-spotlight='judge']")];
    expect(after.map((el) => el.getAttribute("data-seat-id"))).toEqual([pid(3)]);
    for (const phase of ["LOBBY", "WRITING", "FINISHED"] as const) {
      const w = await scene({ n: 5, phase });
      expect(w.container.querySelector("[data-spotlight='judge']")).toBeNull();
      w.unmount();
    }
  });
});

// P1 (#197; LLD 7 section 7.1a): face-up pool cards are text-free red shapes; the screen's reveal list carries the words.
describe("face-up pool cards are text-free shapes (#197)", () => {
  const LONG_WORD = "Supercalifragilisticexpialidocious";
  const poolCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
  const faceUp = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]:not([data-pool-facedown])")];
  const leaks = (el: Element): string[] => el.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a));
  const bumped = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;

  /** P1.1/P1.3: problems with face-up felt cards: text, text treatment, missing empty CSS-only mark, aria-hidden, seat links. */
  const faceUpProblems = (cards: HTMLElement[]): string[] => {
    const problems: string[] = [];
    for (const card of cards) {
      if (card.textContent !== "") problems.push(`text:${card.textContent}`);
      const classes = card.className;
      for (const bad of ["line-clamp", "overflow-hidden", "overflow-wrap", "truncate", "text-[", "leading-["]) if (classes.includes(bad)) problems.push(`class:${bad}`);
      for (const bad of ["line-clamp", "overflow-hidden", "overflow-wrap", "truncate"]) if (card.innerHTML.includes(bad)) problems.push(`markup:${bad}`);
      if (card.closest("[aria-hidden='true']") === null) problems.push("not inside aria-hidden");
      if (leaks(card).length > 0) problems.push(`leak:${leaks(card).join(",")}`);
      // The mark: one empty CSS-only child (distinct from a bare face-down card).
      if (card.children.length !== 1) problems.push(`mark:${card.children.length}`);
      else {
        const mark = card.firstElementChild as HTMLElement;
        if (mark.tagName !== "SPAN") problems.push(`mark-tag:${mark.tagName}`);
        if (mark.textContent !== "") problems.push(`mark-text:${mark.textContent}`);
        if (!mark.className.includes("bg-card-red-text")) problems.push("mark-token");
        if (mark.className.includes("line-clamp") || mark.className.includes("overflow")) problems.push("mark-text-treatment");
      }
    }
    return problems;
  };

  test("face-up pool cards render no text at N=4 and N=10 with long single-word reveal text; face-down cards stay text-free; order is preserved (planted control fails)", async () => {
    for (const [n, played] of [[4, [0, 2, 3]], [10, [0, 2, 3, 4, 5, 6, 7, 8, 9]]] as const) {
      // Long single-word tokens (a 35-letter token each) exercise the old 24x36 px clipped text case.
      const texts = Array.from({ length: played.length }, (_, i) => `${LONG_WORD}${String.fromCharCode(97 + i)}`);
      const v = await renderGame(<GameBody gameId="g" />, null);
      // While submitting: one text-free face-down card per play, with data-pool-facedown and data-pose="card".
      await v.push(tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [...played] }));
      await waitFor(() => expect(poolCards(v.container)).toHaveLength(played.length));
      const down = poolCards(v.container);
      expect(down).toHaveLength(n - 1);
      for (const c of down) {
        expect(c.textContent).toBe("");
        expect(c.hasAttribute("data-pool-facedown")).toBe(true);
        expect(c.getAttribute("data-pose")).toBe("card");
        expect(c.closest("[aria-hidden='true']")).not.toBeNull();
        expect(leaks(c)).toEqual([]);
      }
      const downClass = down[0]!.className;
      // Judging: the pool is rebuilt face up in reveal order, text-free, with no text span or clamp.
      const revealOrder = played.map((_, i) => (i + 1) % played.length);
      const judging = tableView({ n, phase: "PLAYING", roundPhase: "JUDGING", played: [...played], revealOrder, revealTexts: texts });
      const reveal = (judging.view as Extract<GameViewLoose, { kind: "live" }>).round!.reveal!;
      await v.push(bumped(judging, 10));
      await waitFor(() => expect(faceUp(v.container)).toHaveLength(reveal.length));
      const up = faceUp(v.container);
      expect(up).toHaveLength(n - 1);
      expect(up.map((c) => c.getAttribute("data-pool-card"))).toEqual(reveal.map((c) => c.submissionId));
      expect(faceUpProblems(up)).toEqual([]);
      for (const c of up) expect(c.className).not.toBe(downClass);
      expect(reveal.map((c) => c.text)).toEqual(revealOrder.map((i) => texts[i]!));
      const feltText = v.container.querySelector("[data-felt]")!.textContent ?? "";
      for (const c of reveal) expect(feltText).not.toContain(c.text);
      // Planted negative control: a face-up card bearing text fails the same helper check.
      const planted = up[0]!.cloneNode(true) as HTMLElement;
      planted.append(LONG_WORD);
      expect(faceUpProblems([planted])).toContain(`text:${LONG_WORD}`);
      v.unmount();
    }
  });

  test("P1.2 the screen's reveal still renders every full long text in reveal order; the felt carries no words", async () => {
    const doc = parsed("judging__player-submitter");
    const view = doc.view as Extract<GameViewLoose, { kind: "live" }>;
    const texts = view.round!.reveal!.map((_, i) => `${LONG_WORD}${String.fromCharCode(97 + i)}`);
    const next = { ...view, version: view.version + 1, round: { ...view.round!, reveal: view.round!.reveal!.map((c, i) => ({ ...c, text: texts[i]! })) } };
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push({ ...doc, version: doc.version + 1, view: next } as ViewDocLoose);
    await waitFor(() => expect(faceUp(v.container)).toHaveLength(texts.length));
    const revealCards = [...v.container.querySelectorAll<HTMLElement>("[data-screen] [data-card][data-submission-id]")];
    expect(revealCards.map((c) => c.getAttribute("data-submission-id"))).toEqual(view.round!.reveal!.map((c) => c.submissionId));
    expect(revealCards.map((c) => c.querySelector("[data-card-text]")!.textContent!)).toEqual(texts);
    expect(faceUp(v.container).map((c) => c.textContent)).toEqual(texts.map(() => ""));
    expect(faceUpProblems(faceUp(v.container))).toEqual([]);
    const feltText = v.container.querySelector("[data-felt]")!.textContent ?? "";
    for (const text of texts) expect(feltText).not.toContain(text);
    v.unmount();
  });
});

// MO14, MO15, MO16 (#163; LLD 7 section 7.1a): the skip handler, reduced motion and the felt's green card, on an injected `animate`.
describe("motion in the scene (MO14 to MO16)", () => {
  type Rec = { el: Element; options: KeyframeAnimationOptions; cancelled: boolean };
  let recs: Rec[];
  const animate = (el: Element, _k: Keyframe[], options: KeyframeAnimationOptions) => {
    const rec = { el, options, cancelled: false };
    recs.push(rec);
    return { cancel: () => void (rec.cancelled = true), onfinish: null as (() => void) | null };
  };
  const rect = () => ({ left: 5, top: 5, width: 100, height: 60 });
  const bump = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;
  const SUBMITTED = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", viewerSubmitted: true } as const;
  const HAND = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
  beforeEach(() => ((recs = []), setReduceMotion(false)));

  /** A viewer who has played (no hand), then the next view deals seven cards: seven flights on the injected `animate`. */
  async function dealing() {
    const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null);
    await v.push(tableView(SUBMITTED));
    await v.push(bump(tableView(HAND), 10));
    return v;
  }
  const running = () => recs.filter((r) => !r.cancelled).length;
  const sceneRoot = (v: { container: HTMLElement }) => v.container.querySelector("[data-table-scene]")!;
  const press = async (target: Element, type: string, init: object = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true, ...init });
    Object.assign(event, init);
    await act(async () => void target.dispatchEvent(event));
    return event;
  };

  test("MO13 seven deal flights are drawn in the aria-hidden layer, a sibling of the hand, and the cards are in place", async () => {
    const v = await dealing();
    const layer = v.container.querySelector("[data-motion-layer]")!;
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.querySelectorAll("[data-flight='deal']")).toHaveLength(7);
    expect(layer.contains(v.container.querySelector("[data-confirm-bar]"))).toBe(false);
    expect(v.container.querySelector("[role='radiogroup']")!.contains(layer)).toBe(false);
    expect(v.container.querySelectorAll("[data-card-id]")).toHaveLength(7);
    expect(v.queryAllByRole("radio")).toHaveLength(7);
  });

  test("MO14 pointerdown on the scene root and on the confirm bar finishes the plan, and is never prevented", async () => {
    for (const pick of [(c: HTMLElement) => sceneRoot({ container: c }), (c: HTMLElement) => c.querySelector("[data-confirm-bar]")!, (c: HTMLElement) => c.querySelector("[data-seat]")!]) {
      recs = [];
      const v = await dealing();
      expect(running()).toBeGreaterThan(0);
      const event = await press(pick(v.container), "pointerdown");
      expect(running()).toBe(0);
      expect(event.defaultPrevented).toBe(false);
      expect(v.container.querySelectorAll("[data-flight]")).toHaveLength(0);
      v.unmount();
    }
  });

  test("MO14 pointerdown in the header slot does not finish the plan", async () => {
    const v = await dealing();
    const header = v.container.querySelector("[data-scene-header]")!;
    expect(header).not.toBeNull();
    const before = running();
    await press(header, "pointerdown");
    expect(running()).toBe(before);
  });

  // #204 T4: the talk trigger lives in the header slot, so tapping it or a key on it, and choosing an emote by pointer or key,
  // do not skip the running plan.
  test("MO14 pointerdown and keydown on the talk trigger and on an emote in its sheet do not finish the plan", async () => {
    const v = await dealing();
    const trigger = v.container.querySelector<HTMLButtonElement>("[data-talk-trigger]")!;
    expect(trigger).not.toBeNull();
    const before = running();
    expect(before).toBeGreaterThan(0);
    await press(trigger, "pointerdown");
    for (const key of ["Enter", " ", "Tab"]) expect((await press(trigger, "keydown", { key })).defaultPrevented).toBe(false);
    expect(running()).toBe(before);
    await act(async () => void fireEvent.click(trigger));
    expect(running()).toBe(before);
    const emote = v.container.querySelector("dialog [data-talk-emote]")!;
    expect(emote).not.toBeNull();
    await press(emote, "pointerdown");
    for (const key of ["ArrowDown", "Enter", "Escape"]) await press(emote, "keydown", { key });
    expect(running()).toBe(before);
  });

  test("MO14 a keydown finishes in the bubble phase, but not one that is already defaultPrevented, and never prevents", async () => {
    const v = await dealing();
    const card = v.container.querySelector("[data-card-id]")!;
    const before = running();
    const arrow = fireEvent.keyDown(card, { key: "ArrowDown" });
    expect(arrow).toBe(false); // the hand's roving prevented it
    expect(running()).toBe(before);
    const tab = await press(card, "keydown", { key: "Tab" });
    expect(running()).toBe(0);
    expect(tab.defaultPrevented).toBe(false);
  });

  test("MO15 reduced motion makes zero animate calls and shows the end state at once", async () => {
    setReduceMotion(true);
    const v = await dealing();
    expect(recs).toHaveLength(0);
    expect(v.container.querySelectorAll("[data-flight], [data-motion]")).toHaveLength(0);
    expect(v.queryAllByRole("radio")).toHaveLength(7);
    setReduceMotion(false);
  });

  test("V11 reduced motion shows the judging pool face up at once, with no flip node and no animate call", async () => {
    setReduceMotion(true);
    const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null);
    await v.push(tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 1] }));
    await v.push(bump(tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1] }), 10));
    await waitFor(() => expect(v.container.querySelectorAll("[data-pool-card]").length).toBe(2));
    expect(recs).toHaveLength(0);
    expect(v.container.querySelectorAll("[data-flight], [data-motion]")).toHaveLength(0);
    for (const card of v.container.querySelectorAll("[data-pool-card]")) {
      expect(card.hasAttribute("data-pool-facedown")).toBe(false);
      expect(card.textContent).toBe("");
    }
    v.unmount();
    setReduceMotion(false);
  });

  // #168 V3/V4: a newly set non-null talk pops the bubble in the scene step (200 ms), and reduced motion draws it statically.
  test("a new talk pops that seat's bubble; a clear, equal view and reduced motion play no animation", async () => {
    const play = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
    const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null);
    await v.push(tableView(play));
    await v.push(bump(tableView({ ...play, talk: { 1: "Nice" } }), 10));
    const bubble = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(1)}'] [data-talk]`);
    expect(bubble).not.toBeNull();
    expect(bubble!.textContent).toBe("Nice");
    const pop = recs.filter((r) => r.el === bubble);
    expect(pop).toHaveLength(1);
    expect(pop[0]!.options.duration).toBe(200);
    expect(pop[0]!.options.fill).toBe("backwards");
    // An equal view re-applied or a clear draws no new pop.
    const before = recs.length;
    await v.push(bump(tableView({ ...play, talk: { 1: "Nice" } }), 11));
    expect(recs.length).toBe(before);
    await v.push(bump(tableView({ ...play, talk: { 1: null } }), 12));
    expect(recs.length).toBe(before);
    expect(v.container.querySelector(`[data-seat-id='${pid(1)}'] [data-talk]`)).toBeNull();
    v.unmount();

    const beforeReduced = recs.length;
    setReduceMotion(true);
    const reduced = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null);
    await reduced.push(tableView(play));
    await reduced.push(bump(tableView({ ...play, talk: { 1: "GG" } }), 20));
    const staticBubble = reduced.container.querySelector<HTMLElement>(`[data-seat-id='${pid(1)}'] [data-talk]`);
    expect(staticBubble).not.toBeNull();
    expect(staticBubble!.textContent).toBe("GG");
    expect(recs).toHaveLength(beforeReduced);
    expect(reduced.container.querySelectorAll("[data-flight], [data-motion]")).toHaveLength(0);
    reduced.unmount();
    setReduceMotion(false);
  });

  test("MO16 the felt carries an aria-hidden mini green card with the screen's text; the screen's accessible copy is the green line (#205)", async () => {
    const v = await dealing();
    const area = v.container.querySelector("[data-area='green']")!;
    const mini = area.querySelector("[data-felt-green]")!;
    expect(mini.getAttribute("aria-hidden")).toBe("true");
    const line = v.container.querySelector("[data-screen] [data-green-line]")!;
    expect(line).not.toBeNull();
    expect(mini.textContent).toContain("the green card");
    expect(line.textContent).toBe(`Green: ${mini.textContent}`);
    expect(line.closest("[aria-hidden='true']")).toBeNull();
    expect(v.container.querySelector("[data-screen] [data-card][data-kind='green']")).toBeNull();
    expect(v.container.querySelectorAll("[data-felt] [data-felt-green]")).toHaveLength(1);
  });

  test("MO16 no green card on the felt without a round, and the lobby has none", async () => {
    const v = await renderGame(<GameBody gameId="g" />, null);
    await v.push(tableView({ n: 4, phase: "LOBBY" }));
    expect(v.container.querySelector("[data-felt-green]")).toBeNull();
  });

  // Review: the seat boxes kept for the next glide are the final ones, not the first keyframe of a glide that is still running.
  test("two consecutive joins each glide from the previous final box", async () => {
    const calls: Array<{ el: Element; transform: unknown; rec: Rec }> = [];
    const gl = (el: Element, k: Keyframe[], options: KeyframeAnimationOptions) => {
      const a = animate(el, k, options);
      const rec = recs.at(-1)!;
      if (el.hasAttribute("data-seat-id") && k[0]!["transform"] !== undefined) calls.push({ el, transform: k[0]!["transform"], rec });
      return a;
    };
    // A running (not cancelled) glide shows the seat at its first keyframe, as `fill: "backwards"` does; otherwise at its final box.
    const place = (el: Element) => {
      const seat = el.closest("[data-seat-id]");
      if (seat !== null && calls.some((c) => c.el === seat && !c.rec.cancelled)) return { left: -5000, top: 0, width: 10, height: 10 };
      const list = [...document.querySelectorAll("[data-seat-id]")];
      return { left: list.indexOf(el as HTMLElement) * 100 + list.length, top: 0, width: 10, height: 10 };
    };
    const v = await renderGame(<MotionDepsContext value={{ animate: gl, rect: place }}><GameBody gameId="g" /></MotionDepsContext>, null);
    await v.push(tableView({ n: 3, phase: "LOBBY" }));
    await v.push(bump(tableView({ n: 4, phase: "LOBBY" }), 10));
    const first = calls.length;
    expect(first).toBe(3);
    expect(calls.map((c) => c.transform)).toEqual(Array(3).fill("translate(-1px, 0px)"));
    await v.push(bump(tableView({ n: 5, phase: "LOBBY" }), 11));
    expect(calls.slice(first).map((c) => c.transform)).toEqual(Array(4).fill("translate(-1px, 0px)"));
  });
});

// Lobby, pause, departure, displacement, sit out and over scenes (#165; LLD 7 section 7.1a, Scenes). Each is drawn from public
// fields only, and the pause and over layers are the collapsed/dimmed end state React draws while the stage decorates it.
type Live = Extract<GameViewLoose, { kind: "live" }>;
const bumpDoc = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;
const tableScene = (c: HTMLElement) => c.querySelector("[data-table-scene]");
const seatList = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-seat-list]")!;
const seatOf = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`ol[aria-label='Seats at the table'] > li[data-seat-id='${id}']`);
const fakeSeen = (resolved = 99) => {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: resolved, lastWaitingOnMe: false, lastSeenAt: 1 });
  return fake;
};

describe("lobby scene (V1)", () => {
  test("the host's settings and Start stay in the lobby screen inside the scene", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "lobby__host");
    const scene = tableScene(v.container)!;
    const screen = scene.querySelector("[data-screen='lobby']")!;
    expect(scene.contains(v.getByRole("button", { name: "Start game" }))).toBe(true);
    expect(screen.contains(v.getByLabelText("Score target"))).toBe(true);
  });

});

describe("pause scene (V2)", () => {
  const playing = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
  const PAUSED = /(^|\s)(opacity-\d+)(\s|$)/;
  const dimmed = (el: Element): string | null => PAUSED.exec((el as HTMLElement).className)?.[2] ?? null;
  /** The first dim class between an element and the scene root: an ancestor above the list is seen too, and text must
   *  find none (the felt wrapper, the green card and the pool are all inside the scene). */
  const dimIn = (el: Element, stop: Element): string | null => {
    for (let node: Element | null = el; node !== null && node !== stop; node = node.parentElement) {
      const found = dimmed(node);
      if (found !== null) return found;
    }
    return null;
  };
  const textNodes = (root: ParentNode) => [...root.querySelectorAll("[data-seat-name], [data-score], [data-caption], [data-badge], [data-glyph], [role='meter'], [data-felt-green], [data-felt-green] span")];

  // A7, ruling 1 (#166; LLD 7 section 7.1a, Scene pause and WCAG 1.4.3): the pause dims the decorative felt surface, each
  // avatar and the played outline. No text dims anywhere in the scene — the seat list and the felt's green card included —
  // so a paused caption stays 4.5:1 and the felt's text does not composite at 3.3:1.
  test("a pause dims the felt surface, the avatars and the played outlines, and no text anywhere in the scene", async () => {
    const v = await scene(playing);
    const sceneRoot = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
    const before = seats(v.container).map((li) => [li.dataset["seatId"], li.dataset["slot"], li.style.left, li.style.top]);
    await v.push(bumpDoc(tableView({ ...playing, paused: true }), 10));
    expect(v.container.querySelector("[data-felt-surface]")!.className).toContain("opacity-50");
    expect(v.container.querySelector("[data-felt]")!.className).not.toContain("opacity-50");
    expect(seatList(v.container).className).not.toContain("opacity-50");
    expect(v.container.querySelector("[data-screen-wrap]")!.className).not.toContain("opacity-50");
    expect(dimIn(sceneRoot, sceneRoot)).toBeNull();
    const avatars = [...seatList(v.container).querySelectorAll("[data-avatar-fade]")];
    expect(avatars.length).toBe(5);
    for (const avatar of avatars) expect(dimmed(avatar)).toBe("opacity-50");
    const text = textNodes(v.container);
    expect(text.length).toBeGreaterThan(10);
    for (const el of text) expect([el.tagName, dimIn(el, sceneRoot)]).toEqual([el.tagName, null]);
    expect(v.container.querySelector("[data-layer='pause']")!.getAttribute("data-active")).toBe("true");
    expect(seats(v.container).map((li) => [li.dataset["seatId"], li.dataset["slot"], li.style.left, li.style.top])).toEqual(before);
    // The pinned control: a dim class on the felt's green text is caught by the same reader the text check uses.
    const greenText = v.container.querySelector("[data-felt-green] span") as HTMLElement;
    greenText.className += " opacity-50";
    expect(dimIn(greenText, sceneRoot)).toBe("opacity-50");
    greenText.className = greenText.className.replace(" opacity-50", "");
    expect(dimIn(greenText, sceneRoot)).toBeNull();
  });

  test("a paused judging table leaves the felt's green card and the pool's face-up cards at full opacity", async () => {
    const judging: TableViewOptions = { n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3] };
    const v = await scene({ ...judging, paused: true });
    const sceneRoot = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
    const cards = [...v.container.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
    expect(cards.length).toBe(3);
    for (const card of cards) {
      expect(card.textContent).toBe("");
      expect(dimmed(card)).toBeNull();
      expect(dimIn(card, sceneRoot)).toBeNull();
    }
    const green = v.container.querySelector<HTMLElement>("[data-felt-green]")!;
    expect(green.textContent).not.toBe("");
    expect(dimmed(green)).toBeNull();
    expect(dimIn(green, sceneRoot)).toBeNull();
  });

  test("a paused departed avatar keeps its committed grey and takes no pause dim class", async () => {
    const o: TableViewOptions = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", departed: [3] };
    const v = await scene(o);
    await v.push(bumpDoc(tableView({ ...o, paused: true }), 10));
    const avatar = seatOf(v.container, pid(3))!.querySelector<HTMLElement>("[data-avatar-fade]")!;
    expect(avatar.className).toContain("grayscale");
    expect(dimmed(avatar)).toBe("opacity-60");
  });

  test("a paused compact plate dims its avatar and its played outline, and the outline is its own element", async () => {
    const v = await scene({ n: 6, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 3, 4] });
    await v.push(bumpDoc(tableView({ n: 6, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 3, 4], paused: true }), 10));
    const played = seats(v.container).filter((li) => li.querySelector("[data-outline]"));
    expect(played.length).toBe(3);
    const sceneRoot = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
    expect(textNodes(v.container).length).toBeGreaterThan(10);
    for (const li of played) {
      expect(dimmed(li.querySelector("[data-outline]")!)).toBe("opacity-50");
      expect(dimmed(li.querySelector("[data-avatar-fade]")!)).toBe("opacity-50");
      expect(dimIn(li.querySelector("[data-caption]")!, sceneRoot)).toBeNull();
    }
    // A plate that has not played has no outline element at all (the selection is not vacuous: three plates do).
    expect(seats(v.container).filter((li) => li.querySelector("[data-outline]"))).toHaveLength(3);
  });

  test("a paused full seat dims its avatar and its played outline, and the outline is its own tile layer (#230)", async () => {
    const o: TableViewOptions = { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 3] };
    const v = await scene(o);
    expect(seats(v.container).filter((li) => li.querySelector("[data-outline]"))).toHaveLength(2);
    await v.push(bumpDoc(tableView({ ...o, paused: true }), 10));
    const played = seats(v.container).filter((li) => li.querySelector("[data-outline]"));
    expect(played.length).toBe(2);
    const sceneRoot = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
    for (const li of played) {
      expect(li.dataset["density"]).toBe("full");
      const outline = li.querySelector<HTMLElement>("[data-outline]")!;
      expect(outline.parentElement!.hasAttribute("data-seat-tile")).toBe(true);
      expect(outline.className).toContain("ring-v");
      expect(dimmed(outline)).toBe("opacity-50");
      expect(dimmed(li.querySelector("[data-avatar-fade]")!)).toBe("opacity-50");
      expect(dimIn(li.querySelector("[data-caption]")!, sceneRoot)).toBeNull();
    }
  });

  test("M2/M3 the viewer plate is tinted at both densities and played seats carry the separate outline; #222 rings stay on the avatar border", async () => {
    for (const n of [4, 6] as const) {
      const v = await scene({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 3], viewerIndex: 2 });
      const viewer = v.container.querySelector<HTMLElement>("[data-viewer]")!;
      const full = n === 4;
      const plate = full ? viewer.querySelector<HTMLElement>("[data-seat-name]")!.parentElement! : viewer.querySelector<HTMLElement>("[data-seat-name]")!;
      expect(plate.className.split(/\s+/), `N=${n} viewer plate`).toContain("bg-seat-you");
      expect(plate.className.split(/\s+/), `N=${n} viewer plate text`).toContain("text-fg");
      if (full) expect(viewer.querySelector<HTMLElement>("[data-score]")!.className.split(/\s+/)).toContain("text-fg");
      const played = seats(v.container).filter((li) => li.querySelector("[data-outline]"));
      expect(played.length, `N=${n} played seats`).toBe(2);
      for (const li of played) {
        const outline = li.querySelector<HTMLElement>("[data-outline]")!;
        expect(li.querySelector<HTMLElement>("[data-seat-tile]")!.contains(outline)).toBe(true);
        expect(outline.className.split(/\s+/)).toContain("ring-v");
        expect((full ? li.querySelector("[data-caption]")!.textContent : "").includes("\u2713")).toBe(full);
      }
      for (const li of seats(v.container)) {
        const avatar = li.querySelector<HTMLElement>("[data-avatar]")!.className.split(/\s+/);
        if (li.hasAttribute("data-viewer")) expect(avatar).toContain("border-ring-v");
        else if (li.getAttribute("data-spotlight") === null && li.querySelector("[data-badge='judge']") === null) expect(avatar).toContain("border-tile-frame");
      }
      v.unmount();
    }
  });

  test("a resume undims the table and plays the new view's plan", async () => {
    const v = await scene(playing);
    await v.push(bumpDoc(tableView({ ...playing, paused: true }), 10));
    await v.push(bumpDoc(tableView({ ...playing, played: [0] }), 11));
    expect(v.container.querySelector("[data-felt-surface]")!.className).not.toContain("opacity-50");
    expect(seatList(v.container).className).not.toContain("opacity-50");
    for (const avatar of seatList(v.container).querySelectorAll("[data-avatar-fade]")) expect(dimmed(avatar)).toBeNull();
    expect(v.container.querySelector("[data-layer='pause']")!.getAttribute("data-active")).toBe("false");
    expect(v.container.querySelectorAll("[data-area='pool'] [data-pool-card]")).toHaveLength(1);
  });
});

describe("departure scene (V3)", () => {
  const judging: TableViewOptions = { n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3] };
  test("a leaver greys in place at the slot it held and says why", async () => {
    const v = await scene(judging);
    const slot = seatOf(v.container, pid(3))!.dataset["slot"];
    const [left, top] = [seatOf(v.container, pid(3))!.style.left, seatOf(v.container, pid(3))!.style.top];
    await v.push(bumpDoc(tableView({ ...judging, departed: [3], revealOrder: [0, 1] }), 10));
    const seat = seatOf(v.container, pid(3))!;
    expect(seat.dataset["slot"]).toBe(slot);
    expect([seat.style.left, seat.style.top]).toEqual([left, top]);
    expect(seat.hasAttribute("data-departed")).toBe(true);
    expect(seat.querySelector("[data-caption]")!.textContent).toBe("Left, card withdrawn");
    expect(seat.querySelector("[data-avatar-fade]")!.className).toContain("grayscale");
    expect(v.container.querySelector("[data-layer='departure']")!.getAttribute("data-active")).toBe("true");
  });

  test("removed and a withdrawn card each say so, from status and departure alone", async () => {
    const doc = tableView(judging);
    const view = doc.view as Live;
    const withSeat = (status: "left" | "removed", withdrawn: boolean) =>
      ({ ...view, players: view.players.map((p) => (p.id === pid(3) ? { ...p, status, departure: { round: 2, withdrawn } } : p)) });
    const removed = await scene({ ...judging, departed: [3], withdrawn: [] });
    await removed.push(bumpDoc({ ...doc, view: withSeat("removed", false) } as ViewDocLoose, 10));
    expect(seatOf(removed.container, pid(3))!.querySelector("[data-caption]")!.textContent).toBe("Removed");
    const left = await scene({ ...judging, departed: [3], withdrawn: [] });
    await left.push(bumpDoc({ ...doc, view: withSeat("left", false) } as ViewDocLoose, 10));
    expect(seatOf(left.container, pid(3))!.querySelector("[data-caption]")!.textContent).toBe("Left");
  });

  test("the #126 notice still names the leaver in the same view", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen() });
    await v.push(tableView({ ...judging, departed: [3], revealOrder: [0, 1] }));
    expect(v.container.textContent).toContain("Name3 left; their card was withdrawn");
  });
});

describe("displacement at ten seats (V4)", () => {
  test("a joiner takes the displaced holder's slot, and the holder is not drawn", async () => {
    const v = await scene({ n: 10, phase: "PLAYING", departed: [4] });
    expect(seats(v.container)).toHaveLength(10);
    await v.push(bumpDoc(tableView({ n: 11, phase: "PLAYING", departed: [4] }), 10));
    expect(seats(v.container)).toHaveLength(10);
    expect(seats(v.container).map((li) => li.querySelector("[data-seat-name]")!.textContent)).not.toContain("Name4");
    expect(seatOf(v.container, pid(4))).toBeNull();
    const joiner = seatOf(v.container, pid(10))!;
    expect(joiner.dataset["slot"]).toBe("4");
    expect(joiner.querySelector("[data-seat-name]")!.textContent).toContain("Name10");
  });
});

describe("sit out and spectator scenes (V5)", () => {
  test("the viewer sitting out reads the existing dealt-in-next-round copy on their own seat", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-sitting-out");
    expect(v.container.querySelector("[data-screen='sitOut']")).not.toBeNull();
    expect(v.container.querySelector("[data-viewer] [data-caption]")!.textContent).toBe("Dealt in next round");
    expect(v.container.textContent).toContain("You're sitting this round out");
  });

  test("a spectator's table carries the banner, and a disabled spectator doc shows the copy with no table", async () => {
    const spectator = await renderGame(<GameBody gameId={G} />, "submitting__spectator");
    expect(spectator.container.querySelector("[data-banner='spectating']")).not.toBeNull();
    expect(tableScene(spectator.container)).not.toBeNull();
    const disabled = await renderGame(<GameBody gameId={G} />, null, { fake: fakeServices() });
    await disabled.push({ ...parsed("lobby__spectator"), view: null } as ViewDocLoose);
    expect(disabled.container.textContent).toContain("Spectating isn't available");
    expect(tableScene(disabled.container)).toBeNull();
  });
});

describe("over result scene (V1, V2, V3, V6, #192, #227)", () => {
  const resultScene = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-result-scene]");
  const pushDoc = async (v: Awaited<ReturnType<typeof renderGame>>, doc: unknown) => {
    await act(async () => {
      v.f.listener("rounds").next(snap(doc));
      await flush();
    });
  };
  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const step = (result: HTMLElement, medal: string) => result.querySelector<HTMLElement>(`[data-result-podium] [data-result-step='${medal}']`)!;
  const slotOf = (result: HTMLElement, medal: string) => step(result, medal).querySelector<HTMLElement>("[data-result-step-slot]")!;

  test("FINISHED renders the styled result scene in one column: styled winner, 2-1-3 pixel podium, standings bars, rounds and mini winning cards", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    await pushDoc(v, roundDoc(3));
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    const scene = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
    const result = resultScene(v.container)!;
    expect(result).not.toBeNull();
    expect(result.getAttribute("data-phase")).toBe("finished");
    expect(scene.getAttribute("data-base")).toBe("over");
    expect(scene.contains(result)).toBe(true);
    // #227: the result scene is no longer the `.tbl` table-box cell; it is a padded column panel block.
    expect(result.className.split(/\s+/)).not.toContain("tbl");
    expect(result.className).not.toContain("col-start-1");
    expect(result.className).not.toContain("row-start-3");
    expect(result.className).not.toContain("aspect-square");
    expect(result.className.split(/\s+/)).toContain("result-scene");
    // No felt, no seat list, no hidden table layer.
    expect(v.container.querySelector("[data-felt]")).toBeNull();
    expect(v.container.querySelector("[data-seat-list]")).toBeNull();
    expect(v.container.querySelector("ol[aria-label='Seats at the table']")).toBeNull();
    // Header standings are the strip alone: no Scores list above the table.
    const header = v.container.querySelector("[data-scene-header]")!;
    expect(header.querySelector("[data-standings-strip]")!.textContent).toBe("You 1 of 3");
    expect(header.querySelector("[data-scores]")).toBeNull();
    expect(header.textContent).not.toContain("Scores");
    expect(header.querySelector("[data-standings-played]")).toBeNull();
    // Styled winner line in the scene; the Over screen keeps no duplicate Winner line.
    const winner = result.querySelector<HTMLElement>("[data-result-winner]")!;
    expect(winner.textContent).toBe("Winner: Name2");
    expect(winner.className).toContain("font-semibold");
    expect(v.container.querySelector("main")!.textContent).not.toContain("Winner:");
    // Panels in the new order: podium wrap -> winning-card panel -> standings panel with rounds played, before Over's main.
    const podium = result.querySelector<HTMLElement>("[data-result-podium]")!;
    const winning = result.querySelector<HTMLElement>("[data-result-winning]")!;
    const standingsPanel = result.querySelector<HTMLElement>("[data-result-standings]")!;
    const main = v.container.querySelector("main")!;
    expect(podium && winning && standingsPanel).not.toBeNull();
    expect(before(podium, winning)).toBe(true);
    expect(before(winning, standingsPanel)).toBe(true);
    expect(before(standingsPanel, main)).toBe(true);
    // 2-1-3 decorative podium: aria-hidden, three token-based medal steps, avatars 40/34/34, mono names, numeric score slots.
    expect(podium.getAttribute("aria-hidden")).toBe("true");
    const entries = [...podium.children] as HTMLElement[];
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.textContent)).toEqual([
      expect.stringContaining("Name3"),
      expect.stringContaining("Name2"),
      expect.stringContaining("Name0"),
    ]);
    expect(entries[0]!.textContent).toContain("#2");
    expect(entries[1]!.textContent).toContain("#1");
    expect(entries[2]!.textContent).toContain("#3");
    expect(entries.map((e) => e.getAttribute("data-result-step"))).toEqual(["silver", "gold", "bronze"]);
    expect(podium.textContent).not.toContain("Score ");
    expect(["silver", "gold", "bronze"].map((medal) => slotOf(result, medal).textContent)).toEqual(["1", "3", "0"]);
    expect(["silver", "gold", "bronze"].map((medal) => slotOf(result, medal).style.height)).toEqual(["66px", "90px", "48px"]);
    for (const medal of ["silver", "gold", "bronze"]) expect(slotOf(result, medal).className.split(/\s+/)).toContain("result-slot");
    expect(["silver", "gold", "bronze"].map((medal) => step(result, medal).querySelector<HTMLElement>("[data-avatar]")!.style.width)).toEqual(["34px", "40px", "34px"]);
    expect(["silver", "gold", "bronze"].map((medal) => step(result, medal).querySelector<HTMLElement>("[data-avatar]")!.style.height)).toEqual(["34px", "40px", "34px"]);
    expect(step(result, "gold").querySelector("b")!.className).toContain("font-mono");
    expect(podium.querySelectorAll("[data-avatar]").length).toBe(3);
    // Full ranked standings are the single accessible copy: rank, name, viewer marker, score and a decorative proportional bar for every player.
    const standings = v.getByRole("list", { name: "Final standings" });
    expect(result.contains(standings)).toBe(true);
    expect(standingsPanel.contains(standings)).toBe(true);
    const rows = [...standings.querySelectorAll<HTMLElement>("[data-result-row]")];
    expect(rows.map((r) => r.getAttribute("data-result-row"))).toEqual([pid(2), pid(3), pid(0), pid(1)]);
    ["Name2", "Name3", "Name0", "Name1"].forEach((name, i) => {
      expect(rows[i]!.textContent).toContain(`#${i + 1}`);
      expect(rows[i]!.textContent).toContain(name);
    });
    expect(rows.map((r) => r.querySelector("[data-score]")!.textContent)).toEqual(["Score 3", "Score 1", "Score 0", "Score 0"]);
    expect(rows[1]!.textContent).toContain("(you)");
    expect(rows[0]!.textContent).not.toContain("(you)");
    for (const [i, row] of rows.entries()) {
      const bar = row.querySelector<HTMLElement>("[data-result-bar]")!;
      expect(bar, `row ${i} bar`).not.toBeNull();
      expect(bar.closest("[aria-hidden='true']")).not.toBeNull();
      expect(parseFloat(bar.style.width), `row ${i} width`).toBeCloseTo([100, 100 / 3, 0, 0][i]!, 5);
      expect(row.querySelector<HTMLElement>("[data-result-name]")!.className).toContain("[overflow-wrap:anywhere]");
    }
    expect(standingsPanel.textContent).toContain("3 rounds played");
    // Winning-card panel: compact label, inline mini green -> red cards on the card tokens and owner from rounds/{resolved}.
    expect(winning.textContent).toContain("Winning card · round 3");
    const greenCard = winning.querySelector<HTMLElement>("[data-card][data-kind='green']")!;
    expect(greenCard.textContent).toContain("Green 3");
    expect(greenCard.className.split(/\s+/)).toEqual(expect.arrayContaining(["bg-card-green", "text-card-green-text", "[overflow-wrap:anywhere]", "[hyphens:auto]"]));
    const card = winning.querySelector<HTMLElement>("[data-result-card]")!;
    expect(card.getAttribute("data-result-card")).toBe("c_0000000w03");
    expect(card.textContent).toContain("Winning 3");
    expect(card.className.split(/\s+/)).toEqual(expect.arrayContaining(["bg-card-red", "text-card-red-text", "[overflow-wrap:anywhere]", "[hyphens:auto]"]));
    expect(winning.querySelector("[aria-hidden='true']")!.textContent).toBe("→");
    expect(winning.querySelector("[data-winner-owner]")!.textContent).toBe("Winning card by Name2");
    // No full-size confirmation Card block, and no clamp/truncate/overflow-hidden in the result scene.
    const cardEls = [...result.querySelectorAll<HTMLElement>("[data-card]")];
    expect(cardEls).toHaveLength(2);
    for (const el of cardEls) {
      expect(el.className).not.toContain("min-h-[88px]");
      expect(el.className).not.toMatch(/(^|\s)p-4(\s|$)/);
    }
    for (const bad of ["line-clamp", "truncate", "overflow-hidden"]) expect(result.innerHTML, bad).not.toContain(bad);
    // No headings before Over's h1 and no card text or ids in labels/titles.
    expect(result.querySelectorAll("h1, h2, h3, h4, h5, h6")).toHaveLength(0);
    expect(v.container.querySelector("h1, h2, h3, h4, h5, h6")!.tagName).toBe("H1");
    for (const el of [result, ...result.querySelectorAll("[aria-label], [title]")]) {
      const text = `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`;
      expect(text).not.toContain("Winning 3");
      expect(text).not.toContain("Green 3");
      expect(text).not.toContain("c_0000000w03");
      expect(text).not.toContain("Name2");
    }
    // No inline ResultPanel, no Dismiss, no old podium/award list duplicate.
    expect(v.container.querySelector("[data-result]")).toBeNull();
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(v.container.querySelector("main [data-podium]")).not.toBeNull();
    expect(result.querySelector("[data-podium]")).toBeNull();
    expect(v.container.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']").length).toBe(0);
    expect(v.container.textContent).not.toContain(HAND_MARKER);
    v.unmount();
  });

  test("score bars are width = score / topScore, full for the top row and zero when every score is 0", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    const bars = () => [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row] [data-result-bar]")].map((el) => el.style.width);
    const widths = bars().map((w) => parseFloat(w));
    expect(widths[0]).toBe(100);
    expect(widths[1]).toBeCloseTo(100 / 3, 5);
    expect(widths.slice(2)).toEqual([0, 0]);
    expect(bars()[0]).toBe("100%");
    v.unmount();
    const zero = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen() });
    await zero.push(tableView({ n: 4, phase: "FINISHED", scores: { 0: 0, 1: 0, 2: 0, 3: 0 } }));
    const zeroBars = [...zero.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row] [data-result-bar]")].map((el) => el.style.width);
    expect(zeroBars).toEqual(["0%", "0%", "0%", "0%"]);
    zero.unmount();
  });

  test("when the resolved doc has no matching winning play, the owner falls back to the projected winner name", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    await pushDoc(v, roundDoc(3, { plays: [] }));
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    const result = resultScene(v.container)!;
    // #192 cross-step review: the owner text is always in the DOM so the winnerOwner motion target stays in sync.
    expect(result.querySelector("[data-winner-owner]")!.textContent).toBe("Winning card by Name2");
    expect(result.querySelector("[data-result-card]")!.textContent).toContain("[card removed]");
    v.unmount();
  });

  test("before rounds/{resolved} arrives the winning-card panel shows only its neutral round label; when it arrives owner and mini cards appear", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    const result = resultScene(v.container)!;
    const winning = result.querySelector<HTMLElement>("[data-result-winning]")!;
    expect(winning.textContent).toContain("Winning card · round 3");
    expect(result.textContent).not.toContain("Winning 3");
    expect(result.textContent).not.toContain("Green 3");
    expect(result.querySelector("[data-result-card]")).toBeNull();
    expect(result.querySelector("[data-card]")).toBeNull();
    expect(result.querySelector("[data-winner-owner]")).toBeNull();
    await pushDoc(v, roundDoc(3));
    await waitFor(() => expect(result.querySelector("[data-result-card]")).not.toBeNull());
    expect(winning.textContent).toContain("Winning card · round 3");
    expect(result.textContent).toContain("Winning 3");
    expect(result.querySelector("[data-card][data-kind='green']")!.textContent).toContain("Green 3");
    expect(result.querySelector("[data-winner-owner]")!.textContent).toContain("Name2");
    v.unmount();
  });

  test("a redacted winning card and green text use [card removed]", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    await pushDoc(v, roundDoc(3, {
      green: { id: "c_0000000g03", text: null },
      plays: [{ playerId: "p_aaaaaaac", cardId: "c_0000000w03", text: null, pitch: null }],
    }));
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    const result = resultScene(v.container)!;
    expect(result.querySelector("[data-card][data-kind='green']")!.textContent).toContain("[card removed]");
    expect(result.querySelector("[data-result-card]")!.textContent).toContain("[card removed]");
    v.unmount();
  });

  test("the 80-code-point winning and green texts stay whole in the wrapped mini cards with no clamp or overflow-hidden", async () => {
    const LONG_RED = "W".repeat(TEXT_LIMITS.card);
    const LONG_GREEN = "G".repeat(TEXT_LIMITS.card);
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake: fakeSeen() });
    await pushDoc(v, roundDoc(3, {
      green: { id: "c_0000000g03", text: LONG_GREEN },
      plays: [{ playerId: "p_aaaaaaac", cardId: "c_0000000w03", text: LONG_RED, pitch: null }],
    }));
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    const result = resultScene(v.container)!;
    const green = result.querySelector<HTMLElement>("[data-card][data-kind='green']")!;
    const card = result.querySelector<HTMLElement>("[data-result-card]")!;
    expect(green.textContent).toBe(LONG_GREEN);
    expect(card.textContent).toBe(LONG_RED);
    for (const el of [green, card]) {
      expect(el.className).toContain("[overflow-wrap:anywhere]");
      expect(el.className).toMatch(/\[hyphens:auto\]/);
      expect(el.className).not.toMatch(/line-clamp|truncate|overflow-hidden|break-all/);
    }
    v.unmount();
  });

  test("a podium with fewer than three players renders the available token-based steps only", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen() });
    await v.push(tableView({ n: 2, phase: "FINISHED" }));
    const podium = v.container.querySelector<HTMLElement>("[data-result-podium]")!;
    expect(podium.children).toHaveLength(2);
    expect(podium.getAttribute("aria-hidden")).toBe("true");
    expect([...podium.children].map((e) => e.getAttribute("data-result-step"))).toEqual(["silver", "gold"]);
    const result = resultScene(v.container)!;
    expect(slotOf(result, "silver").style.height).toBe("66px");
    expect(slotOf(result, "gold").style.height).toBe("90px");
    expect(result.querySelectorAll("[data-result-row]")).toHaveLength(2);
    v.unmount();
    const one = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen() });
    await one.push(tableView({ n: 1, phase: "FINISHED" }));
    const solo = one.container.querySelector<HTMLElement>("[data-result-podium]")!;
    expect([...solo.children].map((e) => e.getAttribute("data-result-step"))).toEqual(["gold"]);
    expect(solo.querySelector<HTMLElement>("[data-avatar]")!.style.width).toBe("40px");
    one.unmount();
  });

  test("ENDED renders the styled podium and standings with the ended note, no winner line/winning-card panel and no result motion", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "ended__player", { fake: fakeSeen() });
    await pushDoc(v, roundDoc(1));
    const result = resultScene(v.container)!;
    expect(result.getAttribute("data-phase")).toBe("ended");
    expect(result.textContent).toContain("The host ended this game");
    expect(result.textContent).not.toContain("Winner:");
    expect(result.querySelector("[data-result-winner]")).toBeNull();
    expect(result.querySelector("[data-result-winning]")).toBeNull();
    expect(result.querySelector("[data-card]")).toBeNull();
    expect(result.querySelector("[data-result-card]")).toBeNull();
    expect(result.querySelector("[data-winner-owner]")).toBeNull();
    const podium = result.querySelector<HTMLElement>("[data-result-podium]")!;
    expect(podium).not.toBeNull();
    expect(podium.getAttribute("aria-hidden")).toBe("true");
    expect([...podium.children].map((e) => e.getAttribute("data-result-step"))).toEqual(["silver", "gold", "bronze"]);
    const standingsPanel = result.querySelector<HTMLElement>("[data-result-standings]")!;
    expect(standingsPanel.querySelectorAll("[data-result-row]")).toHaveLength(4);
    expect(standingsPanel.textContent).toContain("1 round played");
    for (const bar of standingsPanel.querySelectorAll<HTMLElement>("[data-result-bar]")) expect(bar.style.width).toBe("0%");
    expect(v.container.querySelector("[data-felt]")).toBeNull();
    expect(v.container.querySelector("[data-seat-list]")).toBeNull();
    const main = v.container.querySelector("main")!;
    // #228: the title and the Ended subtitle are in the header bar; the screen holds no heading of its own.
    expect(v.container.querySelector("[data-scene-bar] h1")!.textContent).toBe("Final results");
    expect(v.container.querySelector("[data-scene-bar] [data-scene-subtitle]")!.textContent).toBe("Ended");
    expect(main.querySelector("h1, h2")).toBeNull();
    expect(main.textContent).toContain("The host ended this game");
    expect(main.textContent).not.toContain("Winner:");
    v.unmount();
  });

  test("the FINISHED plan animates the result card, owner, burst pixels and result-row tick", async () => {
    const animated: Element[] = [];
    const animate = (el: Element): { cancel(): void; onfinish: (() => void) | null } => {
      animated.push(el);
      return { cancel() {}, onfinish: null };
    };
    const rect = () => ({ left: 0, top: 0, width: 100, height: 60 });
    const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId={G} /></MotionDepsContext>, null);
    const judging = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1, 3], viewerIndex: 2 });
    await v.push(judging);
    const won = (judging.view as Live).round!.reveal![0]!;
    await act(async () => {
      v.f.listener("rounds").next(snap(roundDoc(2, { winnerCardId: won.submissionId, winnerId: pid(0), plays: [{ playerId: pid(0), cardId: won.submissionId, text: "Winning 2", pitch: null }] })));
      await flush();
    });
    const finished = tableView({ n: 5, phase: "FINISHED" });
    const live = finished.view as Live;
    const rose = { ...finished, version: 10, view: { ...live, version: 10, resolved: 2, players: live.players.map((p) => (p.id === pid(0) ? { ...p, score: p.score + 1 } : p)) } } as ViewDocLoose;
    await v.push(rose);
    await waitFor(() => expect(animated.some((el) => el.hasAttribute("data-result-card"))).toBe(true));
    expect(v.container.querySelector("[data-result-card]")!.textContent).toContain("Winning 2");
    expect(animated.some((el) => el.hasAttribute("data-winner-owner"))).toBe(true);
    expect(animated.some((el) => el.getAttribute("data-motion") === "winner-burst")).toBe(true);
    expect(animated.some((el) => el === v.container.querySelector(`[data-result-row='${pid(0)}'] [data-score]`))).toBe(true);
    expect(v.container.querySelector("[data-winner-owner]")!.textContent).toBe("Winning card by Name0");
    v.unmount();
  });

  test("reduced motion renders the final result frame with zero animate calls and no burst nodes", async () => {
    setReduceMotion(true);
    let animateCalls = 0;
    const animate = (): { cancel(): void; onfinish: (() => void) | null } => {
      animateCalls += 1;
      return { cancel() {}, onfinish: null };
    };
    const rect = () => ({ left: 0, top: 0, width: 100, height: 60 });
    const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId={G} /></MotionDepsContext>, null, { fake: fakeSeen() });
    const judging = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1, 3], viewerIndex: 2 });
    await v.push(judging);
    const won = (judging.view as Live).round!.reveal![0]!;
    await act(async () => {
      v.f.listener("rounds").next(snap(roundDoc(2, { winnerCardId: won.submissionId, winnerId: pid(0), plays: [{ playerId: pid(0), cardId: won.submissionId, text: "Winning 2", pitch: null }] })));
      await flush();
    });
    const finished = tableView({ n: 5, phase: "FINISHED" });
    const live = finished.view as Live;
    await v.push({ ...finished, version: 10, view: { ...live, version: 10, resolved: 2, players: live.players.map((p) => (p.id === pid(0) ? { ...p, score: p.score + 1 } : p)) } } as ViewDocLoose);
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    expect(animateCalls).toBe(0);
    const result = resultScene(v.container)!;
    expect(result.textContent).toContain("Winner: Name0");
    expect(result.querySelector("[data-winner-owner]")!.textContent).toBe("Winning card by Name0");
    expect(result.querySelector("[data-result-card]")!.textContent).toContain("Winning 2");
    expect(v.container.querySelectorAll("[data-motion='winner-burst'], [data-flight]")).toHaveLength(0);
    expect(v.container.querySelector("[data-motion-layer]")!.children).toHaveLength(0);
    v.unmount();
    setReduceMotion(false);
  });
});

// G1 and G2 (#190; LLD 7 section 7.1a): the felt green card uses proportionate density radii inline, wraps anywhere with
// no clamp or ellipsis at either density; the screen's accessible copy is the one-line green line (#205).
describe("felt green card shape and wrapping (G1, G2, #190)", () => {
  const playing = { phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
  const LONG = ["Dangerously affectionate", "Commitment-phobic", "Forbidden"];

  test("G1 N=4 full and N=10 compact apply FELT_GREEN_RADIUS inline and drop fixed 26 px, pill, overflow and clamp classes", async () => {
    for (const n of [4, 10]) {
      const density = n >= 6 ? "compact" : "full";
      const v = await scene({ n, ...playing, green: "Forbidden" });
      const card = v.container.querySelector<HTMLElement>("[data-felt-green]")!;
      expect(card, `N=${n}`).not.toBeNull();
      expect(card.getAttribute("aria-hidden")).toBe("true");
      expect(card.style.borderRadius, `N=${n}`).toBe(`${FELT_GREEN_RADIUS[density].top}px ${FELT_GREEN_RADIUS[density].top}px ${FELT_GREEN_RADIUS[density].bottom}px ${FELT_GREEN_RADIUS[density].bottom}px`);
      const tokens = card.className.split(/\s+/);
      expect(tokens, `N=${n} padding`).toContain(density === "full" ? "p-0.5" : "p-2");
      expect(tokens, `N=${n} padding`).not.toContain(density === "full" ? "p-2" : "p-0.5");
      for (const old of ["rounded-t-[26px]", "rounded-b-lg", "overflow-hidden", ["line", "clamp", "6"].join("-"), "truncate"]) expect(card.className, `N=${n}`).not.toContain(old);
      expect(card.className).not.toContain("text-[11px]");
      const phrase = card.querySelector("span")!;
      expect(phrase.style.fontSize, `N=${n} font`).toBe(`${feltGreenFontPx(phrase.textContent ?? "", density)}px`);
      expect(phrase.closest("[lang]")?.getAttribute("lang") ?? "en", `N=${n} lang`).toBe("en");
      expect(card.className).toContain("leading-tight");
      const span = card.querySelector("span")!;
      expect(span.className).toContain("[overflow-wrap:anywhere]");
      expect(span.className).not.toMatch(/line-clamp|truncate/);
      v.unmount();
    }
  });

  test("#231 V2 both densities draw the 3 px dark card edge on the felt green card without changing its radii, padding or wrap rules", async () => {
    for (const n of [4, 10]) {
      const density = n >= 6 ? "compact" : "full";
      const v = await scene({ n, ...playing, green: "Forbidden" });
      const card = v.container.querySelector<HTMLElement>("[data-felt-green]")!;
      expect(card, `N=${n}`).not.toBeNull();
      const tokens = card.className.split(/\s+/);
      expect(tokens, `N=${n} border width class`).toContain("border-[3px]");
      expect(tokens, `N=${n} card edge token class`).toContain("border-card-edge");
      expect(card.style.borderRadius, `N=${n} radii unchanged`).toBe(`${FELT_GREEN_RADIUS[density].top}px ${FELT_GREEN_RADIUS[density].top}px ${FELT_GREEN_RADIUS[density].bottom}px ${FELT_GREEN_RADIUS[density].bottom}px`);
      expect(tokens, `N=${n} padding unchanged`).toContain(density === "full" ? "p-0.5" : "p-2");
      expect(card.className, `N=${n} wrap unchanged`).toContain("leading-tight");
      const span = card.querySelector<HTMLElement>("span")!;
      expect(span.className, `N=${n} overflow wrap`).toContain("[overflow-wrap:anywhere]");
      expect(span.className, `N=${n} no clamp`).not.toMatch(/line-clamp|truncate|overflow-hidden/);
      expect(span.style.fontSize, `N=${n} recalibrated font`).toBe(`${feltGreenFontPx(span.textContent ?? "", density)}px`);
      expect(tokens.some((c) => /^border-\[(?!3px)/.test(c)), `N=${n} no other border width`).toBe(false);
      v.unmount();
    }
  });

  test("#289 the felt green phrase hyphenates only when its longest word cannot fit", async () => {
    for (const [phrase, hyphens] of [["Some assembly required", "manual"], ["Scientifically accurate", "auto"]] as const) {
      const v = await scene({ n: 4, ...playing, green: phrase });
      const span = v.container.querySelector<HTMLElement>("[data-felt-green] span")!;
      expect(feltGreenHyphens(phrase, "full"), phrase).toBe(hyphens);
      expect(span.style.hyphens, phrase).toBe(hyphens);
      v.unmount();
    }
  });

  test("G2 long shipped greens render whole at both densities with no clamp, ellipsis or hidden lines", async () => {
    for (const n of [4, 10]) for (const phrase of LONG) {
      const v = await scene({ n, ...playing, green: phrase });
      const card = v.container.querySelector<HTMLElement>("[data-felt-green]")!;
      expect(card, `N=${n} ${phrase}`).not.toBeNull();
      const span = card.querySelector("span")!;
      // #289: at full density the felt may carry soft hyphens; no letter is lost or added.
      expect(span.textContent!.replaceAll("\u00AD", ""), `N=${n} ${phrase}`).toBe(phrase);
      expect(card.textContent, `N=${n} ${phrase}`).toBe(span.textContent);
      expect(span.className, `N=${n} ${phrase}`).toContain("[overflow-wrap:anywhere]");
      expect(span.className, `N=${n} ${phrase}`).not.toMatch(/line-clamp|truncate|overflow-hidden/);
      v.unmount();
    }
  });
});

// #231 (LLD 7 section 7.1a, Scenes submitting/judging/result, Mount, Accessibility): the decorative face-down deck
// [data-area="deck"] renders beside the felt green card whenever the standalone green is drawn (submitting/judging, hand
// included), hides with it while the result frame is drawn, and is absent in lobby, writing and over. It is aria-hidden,
// text-free and holds no focusable descendant, and the table holds no focusable element.
describe("felt face-down deck lifetime and accessibility (#231, V3)", () => {
  // The hand-fold table definition: the whole table is the felt plus the seat list, and a focusable in either is a tab stop.
  const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
  const deckOf = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-area='deck']");
  const tableFocusable = (c: HTMLElement): Element[] => [...c.querySelectorAll("[data-felt], ol[aria-label='Seats at the table']")]
    .flatMap((el) => [...el.querySelectorAll(FOCUSABLE)]);
  const deckProblems = (deck: Element | null): string[] => {
    if (deck === null) return ["missing deck"];
    const problems: string[] = [];
    if (deck.getAttribute("aria-hidden") !== "true") problems.push("aria-hidden");
    if (deck.textContent !== "") problems.push("text");
    if (deck.querySelectorAll(FOCUSABLE).length !== 0) problems.push("focusable descendant");
    if (deck.closest("[aria-hidden='true']") === null) problems.push("outside aria-hidden");
    return problems;
  };
  test("deck renders beside the standalone green in submitting and judging at both densities, aria-hidden, text-free and with no focusable descendants (planted controls fail)", async () => {
    const bases: Array<[string, TableViewOptions]> = [
      ["submitting", { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", green: "Sticky" }],
      ["judging", { n: 4, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1], green: "Sticky" }],
    ];
    for (const [label, base] of bases) for (const n of [4, 6]) {
      const v = await scene({ ...base, n });
      await waitFor(() => expect(deckOf(v.container), `${label} N=${n} deck`).not.toBeNull());
      const felt = v.container.querySelector("[data-felt]")!;
      const green = felt.querySelector("[data-area='green']")!;
      const deck = deckOf(v.container)!;
      expect(deck, `${label} N=${n} deck`).not.toBeNull();
      expect(deckProblems(deck), `${label} N=${n} deck accessibility`).toEqual([]);
      expect(deck.getAttribute("aria-hidden"), `${label} N=${n} aria-hidden`).toBe("true");
      expect(deck.textContent, `${label} N=${n} text-free`).toBe("");
      expect(deck.querySelectorAll(FOCUSABLE).length, `${label} N=${n} no focusable descendants`).toBe(0);
      // Planted controls: a deck missing aria-hidden or holding a focusable child fails the same helper.
      const missingAria = deck.cloneNode(true) as HTMLElement;
      missingAria.removeAttribute("aria-hidden");
      expect(deckProblems(missingAria)).toContain("aria-hidden");
      const focusableChild = deck.cloneNode(true) as HTMLElement;
      focusableChild.append(document.createElement("button"));
      expect(deckProblems(focusableChild)).toContain("focusable descendant");
      const withText = deck.cloneNode(true) as HTMLElement;
      withText.textContent = "GREEN";
      expect(deckProblems(withText)).toContain("text");
      expect(felt.querySelectorAll("[data-area='deck']"), `${label} N=${n} one deck`).toHaveLength(1);
      expect(deck.parentElement, `${label} N=${n} sibling of green area`).toBe(green.parentElement);
      expect(before(green, deck), `${label} N=${n} deck after green in DOM order`).toBe(true);
      expect(deck.closest("[aria-hidden='true']"), `${label} N=${n} inside the aria-hidden felt`).not.toBeNull();
      expect(tableFocusable(v.container), `${label} N=${n} table has no focusable element`).toEqual([]);
      // Planted control: a focusable added to the seat list is caught by the same whole-table predicate.
      const seatList = v.container.querySelector("ol[aria-label='Seats at the table']")!;
      const plantedButton = document.createElement("button");
      seatList.append(plantedButton);
      expect(tableFocusable(v.container), `${label} N=${n} planted seat-list focusable`).toContain(plantedButton);
      plantedButton.remove();
      expect(tableFocusable(v.container), `${label} N=${n} table clean after removing the planted button`).toEqual([]);
      v.unmount();
    }
  });
  test("deck renders DECK_BACKS backs at DECK_CARD_PX size with DECK_STEP_PX offsets from the shared constants", async () => {
    const v = await scene({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", green: "Sticky" });
    await waitFor(() => expect(deckOf(v.container), "deck for back geometry").not.toBeNull());
    const deck = deckOf(v.container)!;
    const readBacks = (el: Element) => [...el.children].map((child) => {
      const back = child as HTMLElement;
      return { width: back.style.width, height: back.style.height, left: back.style.left, top: back.style.top };
    });
    const expected = Array.from({ length: DECK_BACKS }, (_, i) => ({
      width: `${DECK_CARD_PX.w}px`, height: `${DECK_CARD_PX.h}px`, left: `${i * DECK_STEP_PX}px`, top: `${(DECK_BACKS - 1 - i) * DECK_STEP_PX}px`,
    }));
    expect(readBacks(deck)).toEqual(expected);
    // Planted drift: a hard-coded back size or step fails the same predicate.
    const drifted = deck.cloneNode(true) as HTMLElement;
    (drifted.children[0] as HTMLElement).style.width = `${DECK_CARD_PX.w + 2}px`;
    expect(readBacks(drifted)).not.toEqual(expected);
    const stepped = deck.cloneNode(true) as HTMLElement;
    (stepped.children[1] as HTMLElement).style.left = `${DECK_STEP_PX * 2}px`;
    expect(readBacks(stepped)).not.toEqual(expected);
    v.unmount();
  });
  test("deck renders beside the green on the viewer's Hand screen at both densities", async () => {
    for (const n of [4, 6]) {
      const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
      await v.push(tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", green: "Sticky" }));
      expect(v.container.querySelector("[data-screen]")!.getAttribute("data-screen"), `N=${n} screen`).toBe("hand");
      await waitFor(() => expect(deckOf(v.container), `N=${n} hand deck`).not.toBeNull());
      expect(deckProblems(deckOf(v.container)), `N=${n} hand deck accessibility`).toEqual([]);
      expect(v.container.querySelector("[data-area='green'] [data-felt-green]"), `N=${n} hand green`).not.toBeNull();
      expect(tableFocusable(v.container), `N=${n} hand table has no focusable element`).toEqual([]);
      v.unmount();
    }
  });
  test("deck is absent in lobby, writing and over; the result frame hides the deck with the standalone green and clearing restores it", async () => {
    for (const [label, base] of [["lobby", { n: 4, phase: "LOBBY" }], ["writing", { n: 4, phase: "WRITING" }], ["over", { n: 4, phase: "FINISHED" }]] as Array<[string, TableViewOptions]>) {
      const v = await scene(base);
      expect(deckOf(v.container), `${label} has no deck`).toBeNull();
      v.unmount();
    }
    const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
    const round = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], green: "Sticky" });
    await v.push(round);
    await waitFor(() => expect(deckOf(v.container), "deck before the result").not.toBeNull());
    expect(v.container.querySelector("[data-area='green'] [data-felt-green]"), "standalone green before the result").not.toBeNull();
    await act(async () => {
      v.f.listener("rounds").next(snap(roundDoc(1, {
        winnerCardId: "c_0000000w01", winnerId: pid(2), judgeId: pid(1),
        green: { id: "c_0000000g01", text: "Sticky" },
        plays: [{ playerId: pid(2), cardId: "c_0000000w01", text: "Winning 1", pitch: null }],
      })));
      await flush();
    });
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).not.toBeNull());
    expect(v.container.querySelector("[data-result-green]"), "result frame paired green").not.toBeNull();
    expect(v.container.querySelector("[data-area='green']"), "standalone green hidden with the result frame").toBeNull();
    expect(deckOf(v.container), "deck hidden with the result frame").toBeNull();
    const next = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], green: "Fresh green" });
    await v.push({ ...next, version: 11, view: { ...next.view!, version: 11 } } as ViewDocLoose);
    await waitFor(() => expect(v.container.querySelector("[data-result-card]")).toBeNull());
    await waitFor(() => expect(deckOf(v.container), "deck restored on the newer view").not.toBeNull());
    expect(v.container.querySelector("[data-area='green'] [data-felt-green]"), "standalone green restored").not.toBeNull();
    v.unmount();
  });
});

// #232 (LLD 7 section 7.1a, Scenes lobby/writing): the decorative aria-hidden felt centre label. Lobby shows the room code
// plus lobby.waiting for non-host viewers and the room code alone for the host; writing shows "Writing" and "N of M done"
// from status/progress only, counting present seats with status ready as done; the label is present only in lobby/writing,
// holds no focusable descendant or tab stop, and no deck renders in lobby/writing. Planted missing-aria-hidden,
// focusable-child and stale-count controls fail the same helper; the styling guard pins the existing white token and no shadow/new CSS.
describe("felt centre label (#232, L4/L5)", () => {
  const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
  const labelOf = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-area='label']");
  const tableFocusable = (c: HTMLElement): Element[] => [...c.querySelectorAll("[data-felt], ol[aria-label='Seats at the table']")]
    .flatMap((el) => [...el.querySelectorAll(FOCUSABLE)]);
  type Want = { room?: string | null; waiting?: boolean; title?: boolean; count?: string };
  const problems = (label: Element | null, want: Want): string[] => {
    if (label === null) return ["missing"];
    const out: string[] = [];
    if (label.getAttribute("aria-hidden") !== "true") out.push("aria-hidden");
    if (label.closest("[aria-hidden='true']") === null) out.push("outside aria-hidden");
    if (label.querySelectorAll(FOCUSABLE).length !== 0) out.push("focusable descendant");
    if (want.room !== undefined) {
      const room = label.querySelector("[data-label-room]")?.textContent ?? null;
      if (room !== want.room) out.push(`room ${room}`);
    }
    if (want.waiting !== undefined) {
      const waiting = label.querySelector("[data-label-waiting]")?.textContent ?? null;
      if (want.waiting ? waiting !== t("lobby.waiting") : waiting !== null) out.push(`waiting ${waiting}`);
    }
    if (want.title === true && (label.querySelector("[data-label-title]")?.textContent ?? null) !== t("table.writing")) out.push("title");
    if (want.count !== undefined && (label.querySelector("[data-label-count]")?.textContent ?? null) !== want.count) out.push(`count ${label.querySelector("[data-label-count]")?.textContent ?? null}`);
    return out;
  };
  test("lobby shows the room code and lobby.waiting for a non-host viewer, the room code alone for the host, with no deck or tab stop; planted controls fail", async () => {
    const v = await scene({ n: 4, phase: "LOBBY" });
    const label = labelOf(v.container);
    expect(problems(label, { room: "BCDF", waiting: true })).toEqual([]);
    expect(label!.textContent, "non-host lobby text").toContain("BCDF");
    expect(label!.textContent, "non-host lobby waiting line").toContain(t("lobby.waiting"));
    expect(v.container.querySelector("[data-area='deck']")).toBeNull();
    expect(tableFocusable(v.container), "table has no focusable element").toEqual([]);
    // Planted controls: missing aria-hidden, a focusable child and a stale/absent room fail the same helper.
    const missingAria = label!.cloneNode(true) as HTMLElement;
    missingAria.removeAttribute("aria-hidden");
    expect(problems(missingAria, { room: "BCDF", waiting: true })).toContain("aria-hidden");
    const focusable = label!.cloneNode(true) as HTMLElement;
    focusable.append(document.createElement("button"));
    expect(problems(focusable, { room: "BCDF", waiting: true })).toContain("focusable descendant");
    expect(problems(label, { room: "KQBD", waiting: true })).toContain("room BCDF");
    v.unmount();

    for (const [o, fixture] of [
      [{ n: 4, phase: "LOBBY", viewerIndex: 0 }, "seated host"],
      [{ n: 4, phase: "LOBBY", audience: "host" }, "unseated host"],
    ] as const) {
      const host = await scene(o);
      expect(problems(labelOf(host.container), { room: "BCDF", waiting: false }), fixture).toEqual([]);
      expect(labelOf(host.container)!.textContent, fixture).toContain("BCDF");
      expect(labelOf(host.container)!.textContent, fixture).not.toContain(t("lobby.waiting"));
      host.unmount();
    }
  });
  test("writing shows Writing and N of M done from status only, updates as a seat becomes ready, excludes departed seats and ignores progress; planted stale count fails", async () => {
    const v = await scene({ n: 5, phase: "WRITING", ready: [0], departed: [3], readyKeepsProgress: true });
    const label = labelOf(v.container);
    expect(problems(label, { title: true, count: "1 of 4 done" })).toEqual([]);
    expect(label!.textContent).toContain(t("table.writing"));
    expect(label!.textContent).toContain("1 of 4 done");
    expect(v.container.querySelector("[data-area='deck']")).toBeNull();
    expect(tableFocusable(v.container), "table has no focusable element").toEqual([]);
    // Seat 4 has progress saved 10 of 10 but status writing: progress never decides done. Seats 0-2 ready: 3 of 4 done.
    const next = tableView({ n: 5, phase: "WRITING", ready: [0, 1, 2], departed: [3], saved: { 4: 10 }, readyKeepsProgress: true });
    await v.push({ ...next, version: 10, view: { ...next.view!, version: 10 } } as ViewDocLoose);
    expect(problems(labelOf(v.container), { title: true, count: "3 of 4 done" })).toEqual([]);
    // Planted stale-count control: the old copy fails the same predicate.
    const stale = labelOf(v.container)!.cloneNode(true) as HTMLElement;
    stale.querySelector("[data-label-count]")!.textContent = "1 of 4 done";
    expect(problems(stale, { title: true, count: "3 of 4 done" })).toContain("count 1 of 4 done");
    v.unmount();
  });
  test("spectator lobby keeps the waiting line in the decorative label with no room code, and the Board carries it accessibly", async () => {
    const v = await scene({ n: 4, phase: "LOBBY", audience: "spectator" });
    const label = labelOf(v.container);
    expect(problems(label, { room: null, waiting: true })).toEqual([]);
    expect(label!.querySelector("[data-label-room]")).toBeNull();
    expect(label!.textContent).toContain(t("lobby.waiting"));
    v.unmount();
    const board = await renderGame(<GameBody gameId={G} />, "lobby__spectator");
    const screen = board.container.querySelector("[data-screen='board']")!;
    expect(screen.textContent).toContain(t("lobby.waiting"));
    const wait = [...screen.querySelectorAll("p")].find((p) => p.textContent === t("lobby.waiting"));
    expect(wait, "Board carries the lobby waiting line accessibly").toBeDefined();
    expect(wait!.closest("[aria-hidden='true']")).toBeNull();
    board.unmount();
  });
  test("the centre label is absent in submitting, judging and over; no deck renders in lobby or writing", async () => {
    for (const [label, o] of [
      ["submitting", { n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" }],
      ["judging", { n: 4, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 1] }],
      ["over", { n: 4, phase: "FINISHED" }],
    ] as Array<[string, TableViewOptions]>) {
      const v = await scene(o);
      expect(labelOf(v.container), `${label} has no label`).toBeNull();
      v.unmount();
    }
    for (const o of [{ n: 4, phase: "LOBBY" }, { n: 4, phase: "WRITING" }] as TableViewOptions[]) {
      const v = await scene(o);
      expect(labelOf(v.container), `${o.phase} label present`).not.toBeNull();
      expect(v.container.querySelector("[data-area='deck']"), `${o.phase} has no deck`).toBeNull();
      v.unmount();
    }
  });
  test("the PLAYING late-joiner Write fixture is on the submitting table: deck renders, no writing centre label, Dealt in next round and no meter", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "submitting__player-late-joiner-writing", { fake: fakeSeen(0) });
    expect(v.container.querySelector("[data-screen]")!.getAttribute("data-screen")).toBe("write");
    await waitFor(() => expect(v.container.querySelector("[data-area='deck']"), "late joiner deck").not.toBeNull());
    expect(labelOf(v.container), "late joiner has no writing centre label").toBeNull();
    const viewer = v.container.querySelector("ol[aria-label='Seats at the table'] > li[data-viewer]")!;
    expect(viewer.querySelector("[data-caption]")!.textContent).toBe("Dealt in next round");
    expect(viewer.querySelector("[role='meter']")).toBeNull();
    v.unmount();
  });
  test("styling uses the existing contrast-pinned card-green-text token and existing text classes only, no shadow, raw hex or new CSS; planted broken classes fail", () => {
    const source = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    const guard = (text: string): string[] => {
      const p: string[] = [];
      const at = text.indexOf('data-area="label"');
      if (at < 0) return ["missing label"];
      const start = text.lastIndexOf("<", at);
      const end = text.indexOf(">", at);
      const tag = start < 0 || end < 0 ? "" : text.slice(start, end + 1);
      for (const required of ['aria-hidden="true"', "text-card-green-text", "font-mono", "uppercase"]) if (!tag.includes(required)) p.push(`missing ${required}`);
      if (/shadow|drop-shadow/.test(tag)) p.push("shadow");
      const next = text.indexOf('data-area="green"', at);
      const block = text.slice(at, next > at ? next : text.length).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (/#[0-9a-f]{3,8}\b/i.test(block)) p.push("raw hex");
      for (const key of ['t("lobby.waiting")', 't("table.writing")', 't("table.writingDone"']) {
        if (!block.includes(key)) p.push(`missing ${key}`);
      }
      return [...new Set(p)];
    };
    expect(guard(source)).toEqual([]);
    expect(guard(source.replace("text-card-green-text", "text-danger"))).toContain("missing text-card-green-text");
    expect(guard(source.replace('data-area="label" aria-hidden="true"', 'data-area="label"'))).toContain('missing aria-hidden="true"');
    expect(guard(source.replace("font-bold uppercase", "font-bold uppercase shadow-lg"))).toContain("shadow");
    // Composed so Tailwind's scanner does not emit dead utility rules from this planted control into the entry CSS.
    const plantedHex = ["text-[", "#", "fff]"].join("");
    expect(guard(source.replace("text-card-green-text", plantedHex))).toEqual(expect.arrayContaining(["missing text-card-green-text", "raw hex"]));
    expect(guard(source.replace(/t\("lobby\.waiting"\)/g, 't("table.players")'))).toContain('missing t("lobby.waiting")');
  });
});

// #198 (LLD 7 section 7.1a, Scene result and The pool's text): the winning result card is centred on the pool, keeps its
// result hook and density-specific wrap classes, renders long single-word and redacted winning text whole, and keeps the
// unchanged 500 ms winnerLift targeting the card itself.
describe("winning result card on the felt (#198)", () => {
  const LONG_WINNING = "Supercalifragilisticexpialidocious".repeat(2) + "Antidisestab";
  const pushed = (doc: ViewDocLoose, version: number, viewOver: Record<string, unknown> = {}): ViewDocLoose => ({
    ...doc,
    version,
    view: { ...doc.view!, ...viewOver, version } as ViewDocLoose["view"],
  });
  const leaks = (el: Element): string[] => el.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a));

  test("W1.3 full and compact result cards render the full 80-codepoint winning word, keep the result hook and layers, and the first play replaces the card", async () => {
    expect(LONG_WINNING.length).toBe(TEXT_LIMITS.card);
    for (const [n, density] of [[4, "full"], [6, "compact"], [10, "compact"]] as const) {
      const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen(0) });
      await v.push(tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] }));
      const winId = "c_0000000w01";
      const doc = roundDoc(1, { winnerCardId: winId, plays: [{ playerId: pid(2), cardId: winId, text: LONG_WINNING, pitch: null }] });
      await act(async () => {
        v.f.listener("rounds").next(snap(doc));
        await flush();
      });
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${winId}"]`)!;
      expect(card, `N=${n}`).not.toBeNull();
      expect(card.textContent, `N=${n} full winning text`).toBe(LONG_WINNING);
      expect(card.getAttribute("data-result-card"), `N=${n} hook`).toBe(winId);
      expect(card.className, `N=${n} overflow-wrap`).toContain("[overflow-wrap:anywhere]");
      for (const bad of [["line", "clamp"].join("-"), "truncate", ["overflow", "hidden"].join("-"), ["break", "all"].join("-")]) expect(card.className, `N=${n} ${bad}`).not.toContain(bad);
      const classes = card.className.split(/\s+/);
      const layout = (resultLayoutModule as unknown as { RESULT_LAYOUT?: Record<"full" | "compact", { card: { w: number; h: number } }> }).RESULT_LAYOUT;
      expect(layout, `N=${n} result layout constants`).toBeDefined();
      expect([card.style.width, card.style.height], `N=${n} result layout size`).toEqual([`${layout![density].card.w}px`, `${layout![density].card.h}px`]);
      const group = card.closest<HTMLElement>("[data-result-group]")!;
      expect(group, `N=${n} result group wrapper`).not.toBeNull();
      expect(group.hasAttribute("data-result-card"), `N=${n} hook on the card, not the wrapper`).toBe(false);
      expect(group.querySelector("[data-result-green]"), `N=${n} paired green card`).not.toBeNull();
      expect(leaks(card), `N=${n} no seat fields`).toEqual([]);
      expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("true");
      expect(v.container.querySelector("[data-felt]")!.getAttribute("aria-hidden")).toBe("true");
      expect(v.container.querySelector("[data-area='pool']")!.contains(card), `N=${n} card inside pool`).toBe(true);
      // The result toast remains the accessible copy naming the owner and the winning text.
      await waitFor(() => expect(v.container.querySelector("[data-result]")?.textContent ?? "").toContain("Name2"));
      expect(v.container.querySelector("[data-result]")!.textContent).toContain(LONG_WINNING);
      // The first play of the next round replaces the result card with the face-down pool and marks the layer inactive.
      const next = tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0] });
      await v.push(pushed(next, 10));
      await waitFor(() => expect(v.container.querySelector("[data-result-card]")).toBeNull());
      const pool = [...v.container.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
      expect(pool, `N=${n} face-down pool after play`).toHaveLength(1);
      expect(pool[0]!.hasAttribute("data-pool-facedown")).toBe(true);
      expect(pool[0]!.textContent).toBe("");
      expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
      v.unmount();
    }
  });

  test("W1.3 a redacted winning play renders [card removed] at full and compact density with the same hook and wrapping", async () => {
    for (const n of [4, 6]) {
      const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeSeen(0) });
      await v.push(tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] }));
      const winId = "c_0000000w01";
      const doc = roundDoc(1, { winnerCardId: winId, plays: [{ playerId: pid(2), cardId: winId, text: null, pitch: null }] });
      await act(async () => {
        v.f.listener("rounds").next(snap(doc));
        await flush();
      });
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${winId}"]`)!;
      expect(card.textContent, `N=${n} removed text`).toBe("[card removed]");
      expect(card.className).toContain("[overflow-wrap:anywhere]");
      expect(card.getAttribute("data-result-card")).toBe(winId);
      expect(leaks(card)).toEqual([]);
      await waitFor(() => expect(v.container.querySelector("[data-result]")?.textContent ?? "").toContain("[card removed]"));
      v.unmount();
    }
  });

  test("W1.5 winnerLift and the rising seat's tick both run in the full late result step on the mid-game pool result; reduced motion plays none", async () => {
    const calls: Array<{ el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean }> = [];
    const animate = (el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      const rec = { el, keyframes, options, cancelled: false };
      calls.push(rec);
      return { cancel: () => void (rec.cancelled = true), onfinish: null };
    };
    const rect = () => ({ left: 0, top: 0, width: 100, height: 60 });
    const prev = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3], viewerIndex: 2 });
    const won = (prev.view as Live).round!.reveal![0]!;
    const doc = roundDoc(2, { winnerCardId: won.submissionId, winnerId: pid(0), plays: [{ playerId: pid(0), cardId: won.submissionId, text: "Winning 2", pitch: null }] });
    const next = tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], scores: { 0: 1 } });
    const nextLive = next.view as Live;
    const nextRose = pushed(next, 10, { resolved: 2, round: { ...nextLive.round!, number: 3 } });
    try {
      setReduceMotion(false);
      const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId={G} /></MotionDepsContext>, null);
      await v.push(prev);
      // Real arrival order (#198 review): the raised view arrives first with no round doc, an equal-pair listener snapshot
      // can replace the view object at the same version/viewsRev (a store re-delivery, not a new view), then the doc arrives
      // in a later task as an equal-pair offer; the deferred full result step (lift and tick) must still play once the card renders.
      await v.push(nextRose);
      await v.push({ ...nextRose, view: { ...(nextRose.view as object) } } as ViewDocLoose);
      expect(v.container.querySelector("[data-result-card]"), "no result card before its round doc").toBeNull();
      const score = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(0)}'] [data-score]`)!;
      expect(score, "rising score element rendered before the doc").not.toBeNull();
      expect(calls.filter((c) => c.el === score).length, "the pre-doc plan scheduled the tick").toBeGreaterThan(0);
      await act(async () => {
        v.f.listener("rounds").next(snap(doc));
        await flush();
      });
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${won.submissionId}"]`)).not.toBeNull());
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${won.submissionId}"]`)!;
      await waitFor(() => expect(calls.some((c) => c.el === card)).toBe(true));
      await waitFor(() => expect(calls.some((c) => c.el === score && !c.cancelled)).toBe(true));
      const lifts = calls.filter((c) => c.el === card);
      expect(lifts, "one lift on the card element").toHaveLength(1);
      expect(lifts[0]!.cancelled).toBe(false);
      expect(card.hasAttribute("data-result-card"), "animated target carries the hook itself").toBe(true);
      expect(calls.some((c) => c.el === card.parentElement), "wrapper is not animated").toBe(false);
      const ownerEl = v.container.querySelector<HTMLElement>("[data-result-owner]")!;
      expect(ownerEl, "owner caption on the felt").not.toBeNull();
      expect(ownerEl.textContent).toBe("Name0 played this");
      await waitFor(() => expect(calls.some((c) => c.el === ownerEl && !c.cancelled)).toBe(true));
      expect(calls.some((c) => c.el.getAttribute("data-motion") === "winner-burst"), "coloured sparkle burst nodes").toBe(true);
      expect(lifts[0]!.options.duration, "500 ms lift").toBe(500);
      expect(lifts[0]!.options.easing).toBe("cubic-bezier(.2,.7,.2,1)");
      expect(lifts[0]!.keyframes.map((k) => k.transform)).toEqual(["translateY(26px) rotate(-3deg) scale(0.92)", "translateY(-2px) rotate(-3deg) scale(1)"]);
      const liveTicks = calls.filter((c) => c.el === score && !c.cancelled);
      expect(liveTicks, "the late result step's tick actually runs").toHaveLength(1);
      expect(liveTicks[0]!.options.delay, "tick starts at the 500 ms mark").toBe(500);
      expect(liveTicks[0]!.options.duration, "tick lasts 250 ms").toBe(250);
      expect(liveTicks[0]!.keyframes.map((k) => k.transform)).toEqual(["scale(1)", "scale(1.2)", "scale(1)"]);
      expect(card.textContent).toBe("Winning 2");
      v.unmount();

      setReduceMotion(true);
      const reducedCalls: Element[] = [];
      const reducedAnimate = (el: Element) => {
        reducedCalls.push(el);
        return { cancel() {}, onfinish: null };
      };
      const r = await renderGame(<MotionDepsContext value={{ animate: reducedAnimate, rect }}><GameBody gameId={G} /></MotionDepsContext>, null);
      await r.push(prev);
      await r.push(nextRose);
      await r.push({ ...nextRose, view: { ...(nextRose.view as object) } } as ViewDocLoose);
      await act(async () => {
        r.f.listener("rounds").next(snap(doc));
        await flush();
      });
      await waitFor(() => expect(r.container.querySelector(`[data-result-card="${won.submissionId}"]`)).not.toBeNull());
      expect(reducedCalls).toHaveLength(0);
      expect(r.container.querySelector(`[data-result-card="${won.submissionId}"]`)!.textContent).toBe("Winning 2");
      expect(r.container.querySelectorAll("[data-result-sparkle]")).toHaveLength(7);
      expect(r.container.querySelector("[data-motion='winner-burst']")).toBeNull();
      r.unmount();
    } finally {
      setReduceMotion(false);
    }
  });

  test("W1.5b skip before the round doc clears the deferred result step, so the doc offer plays no lift or tick", async () => {
    const calls: Array<{ el: Element; options: KeyframeAnimationOptions; cancelled: boolean }> = [];
    const animate = (el: Element, _keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      const rec = { el, options, cancelled: false };
      calls.push(rec);
      return { cancel: () => void (rec.cancelled = true), onfinish: null };
    };
    const rect = () => ({ left: 0, top: 0, width: 100, height: 60 });
    const prev = tableView({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3], viewerIndex: 2 });
    const won = (prev.view as Live).round!.reveal![0]!;
    const doc = roundDoc(2, { winnerCardId: won.submissionId, winnerId: pid(0), plays: [{ playerId: pid(0), cardId: won.submissionId, text: "Winning 2", pitch: null }] });
    const next = tableView({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], scores: { 0: 1 } });
    const nextLive = next.view as Live;
    const nextRose = pushed(next, 10, { resolved: 2, round: { ...nextLive.round!, number: 3 } });
    try {
      setReduceMotion(false);
      const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId={G} /></MotionDepsContext>, null);
      await v.push(prev);
      await v.push(nextRose);
      const root = v.container.querySelector<HTMLElement>("[data-table-scene]")!;
      const skip = new Event("pointerdown", { bubbles: true, cancelable: true });
      await act(async () => {
        root.dispatchEvent(skip);
        await flush();
      });
      expect(calls.every((c) => c.cancelled), "skip finishes the running pre-doc plan").toBe(true);
      const beforeDoc = calls.length;
      await act(async () => {
        v.f.listener("rounds").next(snap(doc));
        await flush();
      });
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${won.submissionId}"]`)).not.toBeNull());
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${won.submissionId}"]`)!;
      expect(calls.length, "no deferred lift or tick after skip").toBe(beforeDoc);
      expect(calls.some((c) => c.el === card), "no lift on the card after skip").toBe(false);
      expect(calls.every((c) => c.cancelled)).toBe(true);
      expect(card.textContent).toBe("Winning 2");
      v.unmount();
    } finally {
      setReduceMotion(false);
    }
  });
});


// #226 (LLD 7 section 7.1a, Scene result, Judge, Transitions, Accessibility): the live round result frame matches the
// mockup on every resolved rise: framed tilted hard-shadowed winning card with paired green, owner caption from the round
// doc's winning play, coloured sparkles (static under reduced motion), hidden standalone felt green, and winner/judge seat
// states for the result lifetime.
describe("round result frame on the felt (#226)", () => {
  const winId = "c_0000000w01";
  const LONG_WINNING = "Supercalifragilisticexpialidocious".repeat(2) + "Antidisestab";
  const layout = () => (resultLayoutModule as unknown as { RESULT_LAYOUT?: Record<"full" | "compact", { card: { w: number; h: number; liftPx: number; tiltDeg: number; framePx: number; shadowPx: number; padPx: number }; green: { w: number; h: number }; sparklePx: number; sparkles: ReadonlyArray<{ leftPct: number; topPct: number }> }> }).RESULT_LAYOUT;
  const docOf = (o: Partial<Parameters<typeof roundDoc>[1]> = {}) => roundDoc(1, { winnerCardId: winId, winnerId: pid(2), judgeId: pid(1), ...o });
  const pushDoc = async (v: Awaited<ReturnType<typeof renderGame>>, doc: unknown) => {
    await act(async () => {
      v.f.listener("rounds").next(snap(doc));
      await flush();
    });
  };
  const pushRound = (v: Awaited<ReturnType<typeof renderGame>>, n: number, played: number[] = [], version = 10) => {
    const next = tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played });
    return v.push({ ...next, version, view: { ...next.view!, version } } as ViewDocLoose);
  };
  const bumped = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;

  test("mid-game resolved rise with the round doc renders the framed tilted card, paired green, owner caption and coloured sparkles; standalone green hides; seat winner/judge states show at both densities", async () => {
    for (const n of [4, 6]) {
      const density = n < 6 ? "full" : "compact";
      const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
      await pushRound(v, n);
      expect(v.container.querySelector("[data-result-card]"), `N=${n} pre-doc card`).toBeNull();
      expect(v.container.querySelector("[data-result-owner]"), `N=${n} pre-doc owner`).toBeNull();
      expect(v.container.querySelector("[data-area='green']"), `N=${n} standalone felt green before result`).not.toBeNull();
      const before = [...v.container.querySelectorAll<HTMLElement>("[data-seat]")].map((li) => ({
        id: li.dataset["seatId"],
        caption: li.querySelector("[data-caption]")!.textContent,
        name: li.querySelector("[data-seat-name]")!.textContent,
        score: li.querySelector("[data-score]")!.textContent,
        title: li.getAttribute("title"),
      }));
      await pushDoc(v, docOf({ green: { id: "c_0000000g01", text: "Sticky" }, plays: [{ playerId: pid(2), cardId: winId, text: "A melted popsicle", pitch: null }] }));
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`), `N=${n} card`).not.toBeNull());
      const L = layout();
      expect(L, `N=${n} layout constants`).toBeDefined();
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${winId}"]`)!;
      const classes = card.className.split(/\s+/);
      expect(classes, `N=${n} gold frame`).toContain("bg-result-gold");
      expect(classes, `N=${n} no hard-coded tilt/lift`).not.toContain("-rotate-3");
      expect(card.className, `N=${n} gold token`).toContain("bg-result-gold");
      expect(card.style.transform, `N=${n} tilt/lift from layout`).toContain(`translateY(-${L![density].card.liftPx}px) rotate(${L![density].card.tiltDeg}deg)`);
      expect(card.style.padding, `N=${n} frame padding from layout`).toBe(`${L![density].card.framePx}px`);
      expect(card.style.boxShadow, `N=${n} hard shadow from layout`).toContain(`0 ${L![density].card.shadowPx}px 0`);
      expect(card.className, `N=${n} wrap`).toContain("[overflow-wrap:anywhere]");
      for (const bad of [["line", "clamp"].join("-"), "truncate", ["overflow", "hidden"].join("-"), ["break", "all"].join("-")]) {
        expect(card.className, `N=${n} card ${bad}`).not.toContain(bad);
        expect(card.innerHTML, `N=${n} markup ${bad}`).not.toContain(bad);
      }
      expect([card.style.width, card.style.height], `N=${n} card size`).toEqual([`${L![density].card.w}px`, `${L![density].card.h}px`]);
      expect(card.textContent, `N=${n} card text`).toBe("A melted popsicle");
      // Paired green mini card beside it, with its text; no duplicate standalone felt green.
      const green = v.container.querySelector<HTMLElement>("[data-result-green]")!;
      expect(green, `N=${n} paired green`).not.toBeNull();
      expect(green.textContent, `N=${n} paired green text`).toBe("Sticky");
      expect([green.style.width, green.style.height], `N=${n} green size`).toEqual([`${L![density].green.w}px`, `${L![density].green.h}px`]);
      expect(v.container.querySelector("[data-area='green']"), `N=${n} standalone felt green hidden`).toBeNull();
      expect(v.container.querySelector("[data-felt]")!.getAttribute("aria-hidden")).toBe("true");
      // Owner caption from the winning play's playerId mapped through players[].name.
      const owner = v.container.querySelector<HTMLElement>("[data-result-owner]")!;
      expect(owner, `N=${n} owner caption`).not.toBeNull();
      expect(owner.textContent, `N=${n} owner text`).toBe("Name2 played this");
      // Static sparkles only under reduced motion; normal motion has no static sparkles in the result DOM.
      expect(v.container.querySelectorAll("[data-result-sparkle]"), `N=${n} normal static sparkles`).toHaveLength(0);
      // No new live region and the toast keeps the accessible copy naming the owner.
      expect(v.container.querySelectorAll("[data-table-scene] [aria-live], [data-table-scene] [role='status'], [data-table-scene] [role='alert'], [data-table-scene] [role='log']")).toHaveLength(0);
      await waitFor(() => expect(v.container.querySelector("[data-result]")?.textContent ?? "").toContain("Name2"));
      // Winner seat: gold-highlighted lifted tile, hard shadow and the one decorative aria-hidden green +1 bubble.
      const winnerSeat = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(2)}']`)!;
      expect(winnerSeat.getAttribute("data-seat-result"), `N=${n} winner hook`).toBe("winner");
      expect(winnerSeat.querySelector("[data-seat-tile]")!.className.split(/\s+/), `N=${n} winner gold`).toContain("bg-result-gold");
      expect(winnerSeat.querySelector("[data-seat-tile]")!.className, `N=${n} winner lift/shadow`).toContain("-translate-y-1");
      expect(winnerSeat.querySelector("[data-seat-tile]")!.className, `N=${n} winner shadow`).toContain("shadow-[0_4px_0_var(--color-tile-frame)]");
      const plus = [...v.container.querySelectorAll<HTMLElement>("[data-seat-bubble='plus']")];
      expect(plus, `N=${n} one +1 bubble`).toHaveLength(1);
      expect(plus[0]!.textContent).toBe("+1");
      expect(plus[0]!.getAttribute("aria-hidden")).toBe("true");
      expect(plus[0]!.closest("[data-seat-id]")!.getAttribute("data-seat-id")).toBe(pid(2));
      expect(v.container.querySelectorAll("[data-motion='score-plus'], [data-motion='score-glow']"), `N=${n} no stage +1`).toHaveLength(0);
      // Judge seat: judged bubble, decorative aria-hidden.
      const judgeSeat = v.container.querySelector<HTMLElement>(`[data-seat-id='${pid(1)}']`)!;
      expect(judgeSeat.getAttribute("data-seat-result"), `N=${n} judged hook`).toBe("judged");
      const judged = judgeSeat.querySelector<HTMLElement>("[data-seat-bubble='judged']")!;
      expect(judged, `N=${n} judged bubble`).not.toBeNull();
      expect(judged.textContent).toBe("judged");
      expect(judged.getAttribute("aria-hidden")).toBe("true");
      // Captions, names, scores and titles are unchanged (decoration only).
      const after = [...v.container.querySelectorAll<HTMLElement>("[data-seat]")].map((li) => ({
        id: li.dataset["seatId"],
        caption: li.querySelector("[data-caption]")!.textContent,
        name: li.querySelector("[data-seat-name]")!.textContent,
        score: li.querySelector("[data-score]")!.textContent,
        title: li.getAttribute("title"),
      }));
      expect(after, `N=${n} accessible texts unchanged`).toEqual(before);
      // The first play replaces the result: seat states and bubbles clear and the standalone green returns.
      await pushRound(v, n, [0], 11);
      await waitFor(() => expect(v.container.querySelector("[data-result-card]"), `N=${n} card cleared`).toBeNull());
      expect(v.container.querySelector("[data-result-owner]")).toBeNull();
      expect(v.container.querySelector("[data-result-green]")).toBeNull();
      expect(v.container.querySelector("[data-area='green']"), `N=${n} green restored`).not.toBeNull();
      expect(v.container.querySelectorAll("[data-seat-result], [data-seat-bubble]"), `N=${n} seat states cleared`).toHaveLength(0);
      v.unmount();
    }
  });

  test("the result frame, paired green, seat result states and bubbles clear on the next live view, restoring round 2's green and hand", async () => {
    for (const n of [4, 6]) {
      const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
      const round2 = (version: number, green: string): ViewDocLoose => {
        const next = tableView({ n, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], green });
        return { ...next, version, view: { ...next.view!, version } } as ViewDocLoose;
      };
      const first = round2(10, "Fresh green");
      await v.push(first);
      await pushDoc(v, docOf({ green: { id: "c_0000000g01", text: "Sticky" }, plays: [{ playerId: pid(2), cardId: winId, text: "A melted popsicle", pitch: null }] }));
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`), `N=${n} result card shown`).not.toBeNull());
      expect(v.container.querySelector("[data-area='green']"), `N=${n} standalone green hidden while result drawn`).toBeNull();
      expect(v.container.querySelector("[data-result-green]")!.textContent, `N=${n} paired green`).toBe("Sticky");
      expect(v.container.querySelectorAll("[data-seat-result]"), `N=${n} seat result states`).toHaveLength(2);
      expect(v.container.querySelectorAll("[data-seat-bubble]"), `N=${n} seat bubbles`).toHaveLength(2);
      expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("true");
      // An equal-pair view object echo (same version/viewsRev) is not a new view and keeps the frame (the doc offer may echo).
      await v.push({ ...first, view: { ...(first.view as object) } } as ViewDocLoose);
      expect(v.container.querySelector(`[data-result-card="${winId}"]`), `N=${n} equal-pair echo keeps frame`).not.toBeNull();
      // The next newer view clears everything immediately, without waiting for expiry or a first play.
      await v.push(round2(11, "Fresh green"));
      await waitFor(() => expect(v.container.querySelector("[data-result-card]"), `N=${n} card cleared on next view`).toBeNull());
      expect(v.container.querySelector("[data-result-owner]")).toBeNull();
      expect(v.container.querySelector("[data-result-green]")).toBeNull();
      expect(v.container.querySelector("[data-layer='result']")!.getAttribute("data-active")).toBe("false");
      expect(v.container.querySelectorAll("[data-seat-result], [data-seat-bubble]"), `N=${n} seat states cleared`).toHaveLength(0);
      const green = v.container.querySelector("[data-area='green'] [data-felt-green]");
      expect(green, `N=${n} round 2 standalone green restored`).not.toBeNull();
      expect(green!.textContent, `N=${n} new green text`).toBe("Fresh green");
      expect(v.container.querySelector("[data-pool-card]"), `N=${n} empty hand pool`).toBeNull();
      v.unmount();
    }
  });

  test("owner is omitted without a matching winning play and the tile falls back to winnerId; redacted winning play shows [card removed] and still names its owner", async () => {
    const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
    await pushRound(v, 4);
    await pushDoc(v, docOf({ plays: [] }));
    await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
    expect(v.container.querySelector("[data-result-card]")!.textContent).toBe("[card removed]");
    expect(v.container.querySelector("[data-result-owner]")).toBeNull();
    expect(v.container.querySelector(`[data-seat-id='${pid(2)}']`)!.getAttribute("data-seat-result")).toBe("winner");
    v.unmount();

    const r = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
    await pushRound(r, 4);
    await pushDoc(r, docOf({ plays: [{ playerId: pid(2), cardId: winId, text: null, pitch: null }] }));
    await waitFor(() => expect(r.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
    expect(r.container.querySelector("[data-result-card]")!.textContent).toBe("[card removed]");
    expect(r.container.querySelector("[data-result-owner]")!.textContent).toBe("Name2 played this");
    r.unmount();
  });

  test("the full 80-codepoint winning text wraps whole on the framed card in both densities", async () => {
    expect(LONG_WINNING.length).toBe(TEXT_LIMITS.card);
    for (const n of [4, 6]) {
      const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
      await pushRound(v, n);
      await pushDoc(v, docOf({ plays: [{ playerId: pid(2), cardId: winId, text: LONG_WINNING, pitch: null }] }));
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${winId}"]`)!;
      expect(card.textContent, `N=${n} full text`).toBe(LONG_WINNING);
      const span = card.querySelector<HTMLElement>("span")!;
      expect(span.className, `N=${n} span wrap`).toContain("[overflow-wrap:anywhere]");
      expect(span.className, `N=${n} span no clamp`).not.toMatch(/line-clamp|truncate|overflow-hidden|break-all/);
      expect(card.className, `N=${n} card no clamp`).not.toMatch(/line-clamp|truncate|overflow-hidden|break-all/);
      v.unmount();
    }
  });

  test("a long 80-code-point green text shrinks to fit the paired green mini card whole without clamp or overflow classes at both densities", async () => {
    const LONG_GREEN = "😀".repeat(TEXT_LIMITS.card);
    const greenFont = (resultLayoutModule as unknown as { resultGreenFontPx?: (text: string, density: "full" | "compact") => number }).resultGreenFontPx!;
    for (const n of [4, 6]) {
      const density = n < 6 ? "full" : "compact";
      const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
      await pushRound(v, n);
      await pushDoc(v, docOf({ green: { id: "c_0000000g01", text: LONG_GREEN }, plays: [{ playerId: pid(2), cardId: winId, text: "Winning 1", pitch: null }] }));
      await waitFor(() => expect(v.container.querySelector("[data-result-green]")).not.toBeNull());
      const green = v.container.querySelector<HTMLElement>("[data-result-green]")!;
      expect(green.textContent, `N=${n} long green text`).toBe(LONG_GREEN);
      expect(green.querySelector("span")!.textContent).toBe(LONG_GREEN);
      expect(green.style.fontSize, `N=${n} green fitted font`).toBe(`${greenFont(LONG_GREEN, density)}px`);
      expect(green.className, `N=${n} green wrap`).toContain("[overflow-wrap:anywhere]");
      expect(green.className, `N=${n} green no clamp`).not.toMatch(/line-clamp|truncate|overflow-hidden|break-all/);
      expect(green.innerHTML, `N=${n} green markup`).not.toMatch(/line-clamp|truncate|overflow-hidden|break-all/);
      v.unmount();
    }
  });

  test("reduced motion renders the static final frame (tilted card, caption, 7 static sparkles) with zero animate calls and the same seat end state", async () => {
    setReduceMotion(true);
    let animateCalls = 0;
    const animate = () => {
      animateCalls += 1;
      return { cancel() {}, onfinish: null };
    };
    const rect = () => ({ left: 0, top: 0, width: 100, height: 60 });
    try {
      const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null, { fake: fakeSeen(0) });
      await pushRound(v, 4);
      await pushDoc(v, docOf({ plays: [{ playerId: pid(2), cardId: winId, text: "Winning 2", pitch: null }] }));
      await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
      expect(animateCalls).toBe(0);
      const sparkles = [...v.container.querySelectorAll<HTMLElement>("[data-result-sparkle]")];
      const L = layout()!.full;
      expect(L.sparklePx, "result layout sparklePx").toBe(6);
      expect(sparkles).toHaveLength(7);
      const COLOURS = ["bg-result-gold", "bg-card-red", "bg-card-green", "bg-sparkle-blue"];
      const seen = new Set<string>();
      for (const [i, s] of sparkles.entries()) {
        expect(s.getAttribute("aria-hidden")).toBe("true");
        const classes = s.className.split(/\s+/);
        const colour = COLOURS.filter((c) => classes.includes(c));
        expect(colour).toHaveLength(1);
        seen.add(colour[0]!);
        expect(s.style.width).toBe(`${L.sparklePx}px`);
        expect(s.style.height).toBe(`${L.sparklePx}px`);
        expect([s.style.left, s.style.top]).toEqual([`${L.sparkles[i]!.leftPct}%`, `${L.sparkles[i]!.topPct}%`]);
      }
      const sparkleBox = sparkles[0]!.parentElement!;
      const rotW = L.card.w * Math.cos((3 * Math.PI) / 180) + L.card.h * Math.sin((3 * Math.PI) / 180);
      const rotH = L.card.h * Math.cos((3 * Math.PI) / 180) + L.card.w * Math.sin((3 * Math.PI) / 180);
      expect(parseFloat(sparkleBox.style.width)).toBeCloseTo(rotW, 3);
      expect(parseFloat(sparkleBox.style.height)).toBeCloseTo(rotH, 3);
      expect(sparkleBox.style.left).not.toBe("0px");
      for (const c of COLOURS) expect(seen.has(c), c).toBe(true);
      expect(v.container.querySelectorAll("[data-motion='winner-burst'], [data-flight]")).toHaveLength(0);
      expect(v.container.querySelector("[data-motion-layer]")!.children).toHaveLength(0);
      const card = v.container.querySelector<HTMLElement>(`[data-result-card="${winId}"]`)!;
      expect(card.style.transform).toContain("rotate(-3deg)");
      expect(v.container.querySelector("[data-result-owner]")!.textContent).toBe("Name2 played this");
      expect(v.container.querySelector(`[data-seat-id='${pid(2)}']`)!.getAttribute("data-seat-result")).toBe("winner");
      expect(v.container.querySelector(`[data-seat-id='${pid(1)}']`)!.getAttribute("data-seat-result")).toBe("judged");
      v.unmount();
    } finally {
      setReduceMotion(false);
    }
  });

  test("#241 expiry clears the result card, the owner caption, the static sparkles, the seat winner/judge states and restores the standalone green", async () => {
    for (const reduced of [false, true]) {
      setReduceMotion(reduced);
      const clock = fakeClock();
      try {
        const v = await renderGame(<GameBody gameId="g" />, null, { fake: fakeSeen(0) });
        await pushRound(v, 4);
        await pushDoc(v, docOf({ plays: [{ playerId: pid(2), cardId: winId, text: "Winning 1", pitch: null }] }));
        await waitFor(() => expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull());
        expect(v.container.querySelector(`[data-seat-id='${pid(2)}']`)!.getAttribute("data-seat-result")).toBe("winner");
        expect(v.container.querySelector(`[data-seat-id='${pid(1)}']`)!.getAttribute("data-seat-result")).toBe("judged");
        await act(async () => clock.advance(RESULT_TOAST_MS - 1));
        expect(v.container.querySelector(`[data-result-card="${winId}"]`)).not.toBeNull();
        expect(v.container.querySelector(`[data-seat-id='${pid(2)}']`)!.getAttribute("data-seat-result")).toBe("winner");
        await act(async () => clock.advance(1));
        expect(v.container.querySelector("[data-result-card]")).toBeNull();
        expect(v.container.querySelector("[data-result-owner]")).toBeNull();
        expect(v.container.querySelector("[data-result-green]")).toBeNull();
        expect(v.container.querySelectorAll("[data-result-sparkle]")).toHaveLength(0);
        expect(v.container.querySelectorAll("[data-seat-result], [data-seat-bubble]")).toHaveLength(0);
        expect(v.container.querySelector("[data-area='green']")).not.toBeNull();
        v.unmount();
      } finally {
        clock.restore();
        setReduceMotion(false);
      }
    }
  });
});
