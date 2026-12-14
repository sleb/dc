// The standings in the table header (#159, LLD 7 sections 7.1a, 7.2, 7.3 and 9.2): one mount in `GameBody`'s header for every
// live scene, the leader mark on seat plates, the privacy render test and the DOM and keyboard order. Driven through
// `GameBody`, so a screen that renders its own block, or none, shows up here.
import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { renderGame } from "../../test/game";
import { parsed } from "../../test/fixtures";
import { HAND_MARKER, tableView, type TableViewOptions } from "../../test/tableFixtures";
import { Game, GameBody } from "../screens/Game";
import { MeLive } from "../screens/Me";
import { resetSessions } from "../session/sessionStore";

beforeEach(resetSessions);

type Live = Extract<GameViewLoose, { kind: "live" }>;

async function render(name: string | null, doc?: ViewDocLoose) {
  const fake = fakeServices();
  // A remembered seat keeps the result toast from covering a screen under test (#115).
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: 99, lastWaitingOnMe: false, lastSeenAt: 1 });
  const v = await renderGame(<GameBody gameId={G} />, name, { fake });
  if (doc !== undefined) await v.push(doc);
  await v.settle();
  return v;
}
const renderTable = (o: TableViewOptions) => render(null, tableView(o));
const blocks = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-standings]")];
const strip = (c: HTMLElement) => c.querySelector("[data-standings-strip]")?.textContent ?? "";
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

const SCENES: Array<[string, string, "closed" | "open"]> = [
  ["lobby", "lobby__player", "closed"],
  ["writing", "writing__player-writer", "closed"],
  ["submitting", "submitting__player-unsubmitted", "closed"],
  ["judging", "judging__judge", "closed"],
  ["pause", "paused__judge", "closed"],
  ["spectator", "submitting__spectator", "open"],
  ["over", "finished__player", "open"],
];

// H1: one mount, in the header, on every live scene.
describe("one standings mount in the header (H1)", () => {
  for (const [label, name, list] of SCENES) {
    test(`${label}: exactly one block, in the header, before the felt and outside the screen`, async () => {
      const v = await render(name);
      const found = blocks(v.container);
      expect(found).toHaveLength(1);
      expect(found[0]!.closest("[data-screen]")).toBeNull();
      expect(found[0]!.closest("[data-table-scene]")).not.toBeNull();
      expect(before(found[0]!, v.container.querySelector("[data-felt]")!)).toBe(true);
      expect(found[0]!.querySelector("details") !== null).toBe(list === "closed");
      expect(found[0]!.querySelector("[data-scores]") !== null).toBe(true);
    });
  }

  test("the strip and the played line come from the view", async () => {
    const v = await render("submitting__player-unsubmitted");
    const view = parsed("submitting__player-unsubmitted").view as Extract<Live, { audience: "player" }>;
    const mine = view.players.find((p) => p.id === view.you.playerId)!;
    expect(strip(v.container)).toBe(`You ${mine.score} of 8 · Round 2`);
    expect(blocks(v.container)[0]!.querySelector("[data-standings-played]")!.textContent).toBe("1 round played");
  });

  test("Standings is mounted only in Game.tsx and Me.tsx", () => {
    const dir = new URL("../screens/", import.meta.url).pathname;
    const files = readdirSync(dir).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) && f !== "standings.tsx");
    const mounts = files.filter((f) => /<Standings\b/.test(readFileSync(join(dir, f), "utf8")));
    expect(mounts.sort()).toEqual(["Game.tsx", "Me.tsx"]);
  });

  test("Me keeps its strip and no list", async () => {
    const v = await renderGame(<MeLive gameId={G} />, "lobby__player", { fake: fakeServices(), path: `/g/${G}/me` });
    expect(blocks(v.container)).toHaveLength(1);
    expect(strip(v.container)).toBe("You 0 of 8");
    expect(v.container.querySelector("[data-scores]")).toBeNull();
  });

  test("a spectator Board with spectatorUnavailable and no view renders no standings", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeServices() });
    await v.push({ ...parsed("lobby__spectator"), view: null } as ViewDocLoose);
    expect(v.game.store.get().spectatorUnavailable).toBe(true);
    expect(v.container.querySelector('[data-screen="board"]')).not.toBeNull();
    expect(blocks(v.container)).toHaveLength(0);
  });

  test("no live view means no standings: loading and a departed viewer", async () => {
    const loading = await renderGame(<GameBody gameId={G} />, null, { fake: fakeServices() });
    expect(blocks(loading.container)).toHaveLength(0);
    loading.unmount();
    const departed = await render("departed__left");
    expect(blocks(departed.container)).toHaveLength(0);
  });
});

// H2: what the header shows per scene.
describe("the header per scene (H2)", () => {
  test("the lobby shows the strip with no round segment, and the list closed", async () => {
    const v = await render("lobby__player");
    expect(strip(v.container)).toBe("You 0 of 8");
    expect(v.container.querySelector("details")!.open).toBe(false);
  });

  test("the round segment appears exactly when round is not null", async () => {
    for (const [, name] of SCENES) {
      const v = await render(name);
      const view = parsed(name).view as Live;
      expect([name, strip(v.container).includes("Round")]).toEqual([name, view.round !== null]);
      v.unmount();
    }
  });

  test("the open list on the spectator and over scenes is a non-heading label, so no heading precedes the screen h1", async () => {
    for (const name of ["submitting__spectator", "finished__player"]) {
      const v = await render(name);
      const block = blocks(v.container)[0]!;
      expect(block.querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
      expect(block.querySelector("[data-scores]")!.getAttribute("aria-label")).toBe("Scores");
      expect(block.textContent).toContain("Scores");
      const firstHeading = v.container.querySelector("h1, h2, h3, h4, h5, h6")!;
      expect(firstHeading.tagName).toBe("H1");
      v.unmount();
    }
  });

  test("rows sort by score then joinOrder, and a constructed tie keeps joinOrder", async () => {
    const v = await render("submitting__player-unsubmitted");
    const doc = parsed("submitting__player-unsubmitted");
    const view = doc.view as Live;
    const tied = view.players.map((p) => (p.id === "p_aaaaaaac" ? { ...p, score: 2, joinOrder: 5 } : p.id === "p_aaaaaaad" ? { ...p, score: 2, joinOrder: 1 } : { ...p, score: 0 }));
    await act(async () => {
      v.f.listener().next(snap({ ...doc, version: doc.version + 1, view: { ...view, version: doc.version + 1, players: [...tied].reverse() } } as ViewDocLoose));
      await flush();
    });
    const names = [...v.container.querySelectorAll("[data-standings] [data-scores] [data-name]")].map((e) => e.textContent);
    expect(names).toEqual(["Name3", "Name2", "Name0", "Name1", "Name4"]);
    expect([...v.container.querySelectorAll("[data-standings] [data-leader]")]).toHaveLength(2);
  });
});

// H3: the leader marker on the seat plates, by the same rule as the block.
describe("the leader on the seat plates (H3)", () => {
  const plates = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li")];
  const marked = (c: HTMLElement) => plates(c).filter((li) => li.querySelector("[data-badge='leader']")).map((li) => li.querySelector("[data-seat-name]")!.textContent);

  test("the plate shows the text Leader for the top score, and the block marks the same names", async () => {
    const v = await renderTable({ n: 7, phase: "PLAYING" });
    expect(marked(v.container)).toEqual(["Name3"]);
    const li = plates(v.container).find((p) => p.querySelector("[data-badge='leader']"))!;
    expect(li.querySelector("[data-badge='leader']")!.textContent).toBe("Leader");
    const inBlock = [...v.container.querySelectorAll("[data-standings] [data-leader]")].map((e) => e.closest("li")!.querySelector("[data-name]")!.textContent);
    expect(inBlock).toEqual(marked(v.container));
  });

  test("no plate is marked at 0, in the lobby", async () => {
    const v = await render("lobby__player");
    expect(marked(v.container)).toEqual([]);
    expect(v.container.querySelectorAll("ol[aria-label='Seats at the table'] > li").length).toBeGreaterThan(0);
  });

  test("N=10 with a long name keeps the leader as text on the compact plate (sr-only, in the title), inside the clipped plate", async () => {
    const v = await renderTable({ n: 10, phase: "PLAYING", viewerIndex: 3, names: { 3: "Bartholomew-Maximilian-Featherstonehaugh" } });
    const li = plates(v.container).find((p) => p.querySelector("[data-badge='leader']"))!;
    expect(li).toBeDefined();
    expect(li.className).toContain("overflow-hidden");
    expect(li.querySelector("[data-badge='leader']")!.className).toContain("sr-only");
    expect(li.getAttribute("title")).toContain("Leader");
    expect(li.querySelector("[data-seat-name]")!.className).toContain("truncate");
  });
});

// H4: nothing private in the header or on the plates (the source guard in guard.test.ts is the other half).
describe("nothing private in the header or the plates (H4)", () => {
  const leaks = (html: string, secrets: string[]) => secrets.filter((x) => html.includes(x));

  test("the fixture's real private strings reach the screen but never the header or a plate", async () => {
    // Submitting: the viewer's hand and the green card are on the screen. Judging: the green card is on the judge's screen (the fixture turn never reveals played cards).
    const cases: Array<[TableViewOptions, string[]]> = [
      [{ n: 5, phase: "PLAYING" }, [`${HAND_MARKER}-0`, `${HAND_MARKER}-6`, "the green card"]],
      [{ n: 5, phase: "PLAYING", roundPhase: "JUDGING", viewerIndex: 1 }, ["the green card"]],
    ];
    for (const [o, secrets] of cases) {
      const v = await renderTable(o);
      const header = blocks(v.container)[0]!.outerHTML;
      const plates = v.container.querySelector("ol[aria-label='Seats at the table']")!.outerHTML;
      // Positive control: each string really is rendered somewhere, so its absence below means something.
      const screenHtml = v.container.querySelector("main")!.outerHTML;
      for (const text of secrets) expect([text, screenHtml.includes(text)]).toEqual([text, true]);
      expect(leaks(header, secrets)).toEqual([]);
      expect(leaks(plates, secrets)).toEqual([]);
      v.unmount();
    }
  });

  test("negative control: a planted private string in the header is caught", () => {
    expect(leaks(`<section data-standings>${HAND_MARKER}-0</section>`, [`${HAND_MARKER}-0`])).toEqual([`${HAND_MARKER}-0`]);
  });
});

// H5: order, keyboard and no live region.
describe("order and the non-live block (H5)", () => {
  test("DOM order is header, felt, main, banner, seats", async () => {
    const v = await renderTable({ n: 5, phase: "PLAYING", audience: "spectator" });
    const c = v.container;
    const seq = [blocks(c)[0]!, c.querySelector("[data-felt]")!, c.querySelector("main")!, c.querySelector("[data-banner='spectating']")!, c.querySelector("ol[aria-label='Seats at the table']")!];
    for (let i = 0; i + 1 < seq.length; i++) expect([i, before(seq[i]!, seq[i + 1]!)]).toEqual([i, true]);
  });

  test("the summary toggles by keyboard activation and keeps focus", async () => {
    const v = await render("submitting__player-unsubmitted");
    const details = v.container.querySelector<HTMLDetailsElement>("[data-standings] details")!;
    const summary = details.querySelector("summary")!;
    summary.focus();
    await act(async () => summary.click()); // Enter and Space on a native summary dispatch click
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(summary);
    await act(async () => summary.click());
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  test("no live-region roles in the header, and a score push leaves the route's region text alone", async () => {
    const v = await renderGame(<Game gameId={G} />, "submitting__player-unsubmitted", { fake: fakeServices() });
    const block = blocks(v.container)[0]!;
    expect(block.closest("[aria-live], [role='status'], [role='alert'], [role='log']")).toBeNull();
    expect(block.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")).toHaveLength(0);
    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only')?.textContent;
    const doc = parsed("submitting__player-unsubmitted");
    const view = doc.view as Extract<Live, { audience: "player" }>;
    await v.push({ ...doc, version: 40, view: { ...view, version: 40, players: view.players.map((p) => (p.id === view.you.playerId ? { ...p, score: 5 } : p)) } } as ViewDocLoose);
    expect(strip(v.container)).toBe("You 5 of 8 · Round 2");
    expect(region()).toBe("");
  });
});
