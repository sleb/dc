import { beforeEach, describe, expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { useState } from "react";
import { renderGame } from "../../test/game";
import { HAND_MARKER, pid, tableView, type TableViewOptions } from "../../test/tableFixtures";
import { resetSessions } from "../session/sessionStore";
import { Screen } from "../ui/kit";
import { parsed } from "../../test/fixtures";
import { GameBody } from "../screens/Game";
import { Seat } from "./Seat";
import { TableScene } from "./TableScene";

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
    test(`${label} at N=${n}: every seat shows name, score and status text; the viewer is marked; no private text`, async () => {
      const v = await scene({ n, ...base });
      const list = seats(v.container);
      expect(list.length).toBe(n);
      list.forEach((li, i) => {
        expect(li.querySelector("[data-seat-name]")!.textContent).toContain(`Name${i}`);
        expect(li.querySelector("[data-score]")!.textContent).toMatch(/\d/);
        expect(li.querySelector("[data-caption]")).not.toBeNull();
        expect(li.dataset["slot"]).toBe(String(i));
      });
      expect(list.filter((li) => li.querySelector("[data-badge='host']")).length).toBe(1);
      expect(list.filter((li) => li.hasAttribute("data-viewer")).length).toBe(1);
      const judges = list.filter((li) => li.querySelector("[data-badge='judge']"));
      expect(judges.length).toBe(label === "submitting" || label === "judging" ? 1 : 0);
      if (judges[0]) expect(judges[0].querySelector("[data-badge='judge']")!.textContent).toBe("Judge");
      expect(v.container.textContent).not.toContain(HAND_MARKER);
      expect(v.container.querySelector("[data-banner='spectating']")).toBeNull();
    });
  }

  test("reading and DOM order: header, felt, screen, banner, then the seats last", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", audience: "spectator" });
    const header = v.getByTestId("header");
    const felt = v.container.querySelector("[data-felt]")!;
    const main = v.container.querySelector("main")!;
    const banner = v.container.querySelector("[data-banner='spectating']")!;
    const list = v.container.querySelector("ol[aria-label='Seats at the table']")!;
    expect(banner.textContent).toBe("Spectating");
    expect(before(header, felt) && before(felt, main) && before(main, banner) && before(banner, list)).toBe(true);
  });

  test("the felt and every sprite are aria-hidden, with empty green and pool areas", async () => {
    const v = await scene({ n: 7, phase: "PLAYING" });
    const felt = v.container.querySelector("[data-felt]")!;
    expect(felt.getAttribute("aria-hidden")).toBe("true");
    for (const area of ["green", "pool"]) {
      const el = felt.querySelector(`[data-area='${area}']`)!;
      expect(el).not.toBeNull();
      expect(el.children.length).toBe(0);
      expect(el.textContent).toBe("");
    }
    const sprites = [...v.container.querySelectorAll("ol[aria-label='Seats at the table'] svg")];
    expect(sprites.length).toBe(7);
    for (const svg of sprites) expect(svg.closest("[aria-hidden='true']")).not.toBeNull();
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

  test("the viewer sits at the bottom of the layout in both orientations", async () => {
    for (const viewerIndex of [0, 2, 3]) {
      const v = await scene({ n: 4, phase: "PLAYING", viewerIndex });
      const list = seats(v.container);
      const get = (li: HTMLElement, prop: string) => parseFloat(li.style.getPropertyValue(prop));
      const mine = list.find((li) => li.hasAttribute("data-viewer"))!;
      for (const prop of ["--ly", "--py"]) for (const li of list) expect(get(mine, prop)).toBeGreaterThanOrEqual(get(li, prop));
      expect(mine.dataset["slot"]).toBe(String(viewerIndex));
      v.unmount();
    }
  });

  test("a spectator's layout puts slot 0 at the bottom", async () => {
    const v = await scene({ n: 5, phase: "PLAYING", audience: "spectator" });
    const list = seats(v.container);
    expect(list[0]!.style.getPropertyValue("--ly")).toBe("86%");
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

  test("a seat with judge, leader and host shows all three badges stacked, and a long caption is clamped, not truncated", () => {
    const model = { id: pid(1), name: "Quinn", score: 3, status: "removed", joinOrder: 1, isHost: true, isJudge: true, isViewer: false, leader: true, departure: { round: 2, withdrawn: true }, progress: null, slot: 1, played: false };
    const { container } = render(<ol><Seat seat={model} base="judging" landscape={{ x: 50, y: 84 }} portrait={{ x: 14, y: 88 }} /></ol>);
    const column = container.querySelector("[data-badges]")!;
    expect(column.className).toContain("flex-col");
    expect([...column.children].map((b) => b.textContent)).toEqual(["Judge", "Leader", "Host"]);
    const caption = container.querySelector("[data-caption]")!;
    expect(caption.textContent).toBe("Removed, card withdrawn");
    expect(caption.className).toContain("line-clamp-3");
    expect(caption.className).not.toContain("truncate");
  });

  // The e2e `expectPlayers` reads `getByRole("list", { name: "Players" })` then `[data-name]`: a table-mounted lobby must keep
  // exactly one list of that name (the roster), and no two named lists may share a name (CI found it, unit tests did not).
  test("a table-mounted lobby has one list named Players, and no two lists named alike", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__player");
    const named = [...v.container.querySelectorAll("ul[aria-label], ol[aria-label], [role='list'][aria-label]")].map((l) => l.getAttribute("aria-label"));
    expect(new Set(named).size).toBe(named.length);
    const roster = v.getAllByRole("list", { name: "Players" });
    expect(roster.length).toBe(1);
    expect(roster[0]!.closest("ol[aria-label='Seats at the table']")).toBeNull();
    const people = parsed("lobby__player").view!;
    expect(roster[0]!.querySelectorAll("[data-name]").length).toBe((people as { players: unknown[] }).players.length);
    expect(v.container.querySelectorAll("ol[aria-label='Seats at the table'] [data-name]").length).toBe(0);
  });

  test("no view yet or a departed view draws the children alone", async () => {
    const v = await renderGame(<TableScene><Screen id="probe"><h1>Probe</h1></Screen></TableScene>, null);
    expect(v.container.querySelector("[data-table-scene]")).toBeNull();
    expect(v.getByRole("heading", { name: "Probe" })).toBeDefined();
  });
});
