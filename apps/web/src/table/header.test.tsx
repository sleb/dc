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
import { Hand } from "../screens/Hand";
import { judgeSubtitle } from "../screens/roundUi";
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
const hud = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-standings-hud]");
const slot = (c: HTMLElement, key: "round" | "target" | "you") => hud(c)?.querySelector(`[data-standings-slot="${key}"]`)?.textContent ?? null;
const tokens = (el: Element | null) => el?.className.split(/\s+/).filter(Boolean) ?? [];
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

const SCENES: Array<[string, string]> = [
  ["writing", "writing__player-writer"],
  ["submitting", "submitting__player-unsubmitted"],
  ["judging", "judging__judge"],
  ["pause", "paused__judge"],
  ["spectator", "submitting__spectator"],
  ["over", "finished__player"],
];

// H1: one mount, in the header, on every non-lobby live scene, strip only (#192: the over result scene owns the ranked list;
// #233: phase LOBBY has no band or header slot).
describe("one standings mount in the header (H1)", () => {
  test("lobby screens have no standings band or header slot (#233 V1)", async () => {
    for (const name of ["lobby__host", "lobby__player", "lobby__spectator", "lobby__unseatedHost"]) {
      const v = await render(name);
      expect([name, blocks(v.container).length]).toEqual([name, 0]);
      expect([name, v.container.querySelector("[data-scene-header-slot]") !== null]).toEqual([name, false]);
      v.unmount();
    }
  });

  for (const [label, name] of SCENES) {
    test(`${label}: exactly one block, in the header, before the felt/result scene and outside the screen`, async () => {
      const v = await render(name);
      const found = blocks(v.container);
      expect(found).toHaveLength(1);
      expect(found[0]!.closest("[data-screen]")).toBeNull();
      expect(found[0]!.closest("[data-table-scene]")).not.toBeNull();
      const anchor = v.container.querySelector(label === "over" ? "[data-result-scene]" : "[data-felt]")!;
      expect(anchor).not.toBeNull();
      expect(before(found[0]!, anchor)).toBe(true);
      expect(found[0]!.querySelector("details, summary")).toBeNull();
      expect(found[0]!.querySelector("[data-scores]")).toBeNull();
      expect(found[0]!.querySelector("[data-standings-strip]")).not.toBeNull();
      expect(found[0]!.querySelectorAll("a[href], button, input, [tabindex]")).toHaveLength(0);
    });
  }

  test("the strip comes from the view and a live scene has no played line", async () => {
    const v = await render("submitting__player-unsubmitted");
    const view = parsed("submitting__player-unsubmitted").view as Extract<Live, { audience: "player" }>;
    const mine = view.players.find((p) => p.id === view.you.playerId)!;
    expect(strip(v.container)).toBe(`You ${mine.score} of 8 · Round 2`);
    expect(blocks(v.container)[0]!.querySelector("[data-standings-played]")).toBeNull();
  });

  test("Standings is mounted only in Game.tsx and Me.tsx", () => {
    const dir = new URL("../screens/", import.meta.url).pathname;
    const files = readdirSync(dir).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) && f !== "standings.tsx");
    const mounts = files.filter((f) => /<Standings\b/.test(readFileSync(join(dir, f), "utf8")));
    expect(mounts.sort()).toEqual(["Game.tsx", "Me.tsx"]);
  });

  test("Over keeps the rounds-played line in the result scene, not the header", async () => {
    const v = await render("finished__player");
    expect(blocks(v.container)[0]!.querySelector("[data-standings-played]")).toBeNull();
    expect(blocks(v.container)[0]!.querySelector("[data-scores]")).toBeNull();
    expect(v.container.querySelector("[data-result-scene]")!.textContent).toContain("3 rounds played");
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

// V2 (#207): the HUD band sits inside the px-4 header slot, grows in Game's header row beside the talk trigger, and stays
// a plain block on Me (no vertical stretch in Me's flex-col).
describe("the HUD band extent in the header (#207, V2)", () => {
  test("the band is inside the px-4 header slot with an aria-hidden three-slot HUD beside the accessible strip", async () => {
    const v = await render("submitting__player-unsubmitted");
    const c = v.container;
    const block = blocks(c)[0]!;
    const slotEl = block.closest<HTMLElement>("[data-scene-header-slot]");
    expect(slotEl).not.toBeNull();
    expect(tokens(slotEl)).toContain("px-4");
    expect(block.closest("[data-scene-header]")).not.toBeNull();
    expect(block.querySelector("p[data-standings-strip]")!.className.split(/\s+/)).toContain("sr-only");
    expect(hud(c)!.getAttribute("aria-hidden")).toBe("true");
    expect([slot(c, "round"), slot(c, "target"), slot(c, "you")]).toEqual(["Round 2", "First to 8", "You 0 of 8"]);
  });

  test("on Game the band grows (flex-1 min-w-0) in the flex header row before the talk trigger", async () => {
    const v = await render("submitting__player-unsubmitted");
    const c = v.container;
    const block = blocks(c)[0]!;
    const talk = c.querySelector("[data-talk-trigger]")!;
    const row = block.parentElement!;
    expect(row.contains(talk)).toBe(true);
    expect(tokens(row)).toContain("flex");
    expect(tokens(row)).toContain("items-center");
    expect(tokens(block)).toContain("flex-1");
    expect(tokens(block)).toContain("min-w-0");
    expect(before(block, talk)).toBe(true);
    expect(block.closest("[data-talk-picker]")).toBeNull();
  });

  test("on Me the band is a plain block: no flex-growing class", async () => {
    const v = await renderGame(<MeLive gameId={G} />, "lobby__player", { fake: fakeServices(), path: `/g/${G}/me` });
    const block = blocks(v.container)[0]!;
    expect(tokens(block)).not.toContain("flex-1");
    expect(tokens(block)).not.toContain("grow");
    expect(tokens(block)).not.toContain("min-w-0");
    expect([slot(v.container, "round"), slot(v.container, "target"), slot(v.container, "you")]).toEqual(["", "First to 8", "You 0 of 8"]);
  });
});

// H2: what the header shows per scene.
describe("the header per scene (H2)", () => {
  test("the lobby shows no strip, no list and no header slot (#233 V1)", async () => {
    const v = await render("lobby__player");
    expect(blocks(v.container)).toHaveLength(0);
    expect(v.container.querySelector("details, [data-scores], [data-scene-header-slot]")).toBeNull();
  });

  test("the round segment appears exactly when round is not null", async () => {
    for (const [, name] of SCENES) {
      const v = await render(name);
      const view = parsed(name).view as Live;
      expect([name, strip(v.container).includes("Round")]).toEqual([name, view.round !== null]);
      v.unmount();
    }
  });

  test("the over header is the strip alone, so no list or heading precedes the screen h1", async () => {
    for (const name of ["finished__player"]) {
      const v = await render(name);
      const block = blocks(v.container)[0]!;
      expect(block.querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
      expect(block.querySelector("[data-scores]")).toBeNull();
      expect(block.textContent).not.toContain("Scores");
      expect(strip(v.container)).toBe("You 1 of 3");
      expect(v.container.querySelectorAll("[data-result-scene] [data-result-row]")).toHaveLength(4);
      const firstHeading = v.container.querySelector("h1, h2, h3, h4, h5, h6")!;
      expect(firstHeading.tagName).toBe("H1");
      v.unmount();
    }
  });

  test("the over result scene rows sort by score then joinOrder, and a constructed tie keeps joinOrder", async () => {
    const v = await render("finished__player");
    const doc = parsed("finished__player");
    const view = doc.view as Live;
    const tied = view.players.map((p) => (p.id === "p_aaaaaaac" ? { ...p, score: 3, joinOrder: 5 } : p.id === "p_aaaaaaab" ? { ...p, score: 3, joinOrder: 1 } : { ...p, score: 0 }));
    await act(async () => {
      v.f.listener().next(snap({ ...doc, version: doc.version + 1, view: { ...view, version: doc.version + 1, players: [...tied].reverse() } } as ViewDocLoose));
      await flush();
    });
    const rowsNow = [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row]")];
    ["Name1", "Name2", "Name0", "Name3"].forEach((name, i) => expect(rowsNow[i]!.textContent).toContain(name));
    expect(v.container.querySelectorAll("[data-standings] [data-leader]")).toHaveLength(0);
  });
});

// H3: the leader marker on the seat plates, by the same rule as the block.
describe("the leader on the seat plates (H3)", () => {
  const plates = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li")];
  const marked = (c: HTMLElement) => plates(c).filter((li) => li.querySelector("[data-badge='leader']")).map((li) => li.querySelector("[data-seat-name]")!.textContent);

  test("the plate shows the text Leader for the top score, and the header repeats none of it", async () => {
    const v = await renderTable({ n: 7, phase: "PLAYING" });
    expect(marked(v.container)).toEqual(["Name3"]);
    const li = plates(v.container).find((p) => p.querySelector("[data-badge='leader']"))!;
    expect(li.querySelector("[data-badge='leader']")!.textContent).toBe("Leader");
    expect(v.container.querySelectorAll("[data-standings] [data-leader]")).toHaveLength(0); // the plates are the live score display (#171)
  });

  test("no plate is marked at 0, in the lobby", async () => {
    const v = await render("lobby__player");
    expect(marked(v.container)).toEqual([]);
    expect(v.container.querySelectorAll("ol[aria-label='Seats at the table'] > li").length).toBeGreaterThan(0);
  });

  test("N=10 with a long name keeps the leader as text on the compact plate (sr-only, in the title) and a visible chip, with the name truncated to the plate (#219)", async () => {
    const v = await renderTable({ n: 10, phase: "PLAYING", viewerIndex: 3, names: { 3: "Bartholomew-Maximilian-Featherstonehaugh" } });
    const li = plates(v.container).find((p) => p.querySelector("[data-badge='leader']"))!;
    expect(li).toBeDefined();
    expect(li.className).not.toContain("overflow-hidden");
    expect(li.querySelector("[data-badge='leader']")!.className).toContain("sr-only");
    expect(li.querySelector("[data-marks] [data-glyph='leader']")!.getAttribute("aria-hidden")).toBe("true");
    expect(li.getAttribute("title")).toContain("Leader");
    expect(li.querySelector("[data-seat-name]")!.className).toContain("truncate");
    expect(li.querySelector("[data-seat-name]")!.className).toContain("w-full");
    expect(li.style.width).toBe("3.5rem");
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

  test("the header holds no focusable control on a live scene", async () => {
    const v = await render("submitting__player-unsubmitted");
    expect(blocks(v.container)[0]!.querySelectorAll("a[href], button, input, summary, details, [tabindex]")).toHaveLength(0);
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

// The header bar (#228, LLD 7 sections 7.1a, 7.2 and 9.2): the screen's title and subtitle, the Host console and My seat icon
// links. Driven through `GameBody`, so a screen that renders its own heading or link shows up here.
const bar = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-scene-bar]");
const nameOf = (view: Live, id: string | null) => view.players.find((p) => p.id === id)!.name;
const judgeOf = (name: string) => {
  const view = parsed(name).view as Live;
  return nameOf(view, view.round!.judgeId);
};
const roundOf = (name: string) => (parsed(name).view as Live).round!.number;

describe("the header bar (SH1, SH3)", () => {
  test("SH1 the header cell holds the chrome, then the bar, then the standings slot, and the bar holds the page's only h1", async () => {
    const v = await render("submitting__player-unsubmitted");
    const cell = v.container.querySelector("[data-scene-header]")!;
    const parts = [cell.querySelector("[data-game-status]"), bar(v.container), cell.querySelector("[data-scene-header-slot]")];
    expect(parts.every((p) => p !== null)).toBe(true);
    expect(before(parts[0]!, parts[1]!) && before(parts[1]!, parts[2]!)).toBe(true);
    expect(bar(v.container)!.tagName).toBe("HEADER");
    expect(bar(v.container)!.closest("main, [data-screen]")).toBeNull();
    expect(v.container.querySelectorAll("h1")).toHaveLength(1);
    expect(bar(v.container)!.querySelector("[data-scene-heading-slot] h1")).not.toBeNull();
  });

  test("SH3 no table screen repeats a heading or a My seat or Host console link inside [data-screen]", async () => {
    for (const name of ["lobby__host", "writing__player-writer", "writing__player-finished", "submitting__player-unsubmitted", "submitting__player-submitted", "submitting__judge", "judging__judge", "judging__player-submitter", "submitting__player-sitting-out", "finished__player", "submitting__spectator", "submitting__unseatedHost"]) {
      const v = await render(name);
      const screen = v.container.querySelector("[data-screen]")!;
      expect({ name, h1: screen.querySelectorAll("h1").length }).toEqual({ name, h1: 0 });
      expect({ name, links: [...screen.querySelectorAll("a")].map((a) => a.textContent).filter((text) => text === "My seat" || text === "Host console") }).toEqual({ name, links: [] });
      expect({ name, seat: screen.querySelector('a[href$="/me"], a[href$="/host"]') !== null }).toEqual({ name, seat: false });
      v.unmount();
    }
  });
});

describe("the header bar's icon links (SH4 to SH6)", () => {
  const seat = (c: HTMLElement) => bar(c)?.querySelector<HTMLAnchorElement>("a[data-scene-seat]") ?? null;
  const host = (c: HTMLElement) => bar(c)?.querySelector<HTMLAnchorElement>("a[data-scene-host]") ?? null;

  test("SH4 My seat links to /me for a seated player on every seated screen, and is absent for a spectator and a seatless host", async () => {
    for (const name of ["lobby__player", "writing__player-writer", "writing__player-finished", "submitting__player-unsubmitted", "submitting__player-submitted", "submitting__judge", "judging__judge", "judging__player-submitter", "submitting__player-sitting-out", "paused__judge", "finished__player"]) {
      const v = await render(name);
      expect({ name, href: seat(v.container)?.getAttribute("href"), label: seat(v.container)?.getAttribute("aria-label") }).toEqual({ name, href: `/g/${G}/me`, label: "My seat" });
      v.unmount();
    }
    for (const name of ["submitting__spectator", "lobby__spectator", "submitting__unseatedHost", "lobby__unseatedHost"]) {
      const v = await render(name);
      expect({ name, bar: bar(v.container) !== null, seat: seat(v.container) !== null }).toEqual({ name, bar: true, seat: false });
      v.unmount();
    }
  });

  test("SH5 Host console is in the bar for the host only, seated or not, and never in the status row", async () => {
    for (const [name, seated] of [["lobby__host", true], ["submitting__host", true], ["paused__host", true], ["finished__host", true], ["submitting__unseatedHost", false], ["lobby__unseatedHost", false], ["paused__unseatedHost", false]] as const) {
      const v = await render(name);
      expect({ name, href: host(v.container)?.getAttribute("href"), label: host(v.container)?.getAttribute("aria-label"), seat: seat(v.container) !== null }).toEqual({ name, href: `/g/${G}/host`, label: "Host console", seat: seated });
      v.unmount();
    }
    for (const name of ["lobby__player", "submitting__player-unsubmitted", "submitting__spectator", "judging__judge"]) {
      const v = await render(name);
      expect({ name, host: host(v.container) !== null }).toEqual({ name, host: false });
      expect({ name, anywhere: v.queryByRole("link", { name: "Host console" }) !== null }).toEqual({ name, anywhere: false });
      v.unmount();
    }
    for (const name of ["submitting__host", "lobby__host", "submitting__unseatedHost"]) {
      const v = await render(name);
      expect({ name, status: v.container.querySelector("[data-game-status] a") !== null }).toEqual({ name, status: false });
      v.unmount();
    }
  });

  test("SH6 each icon link is a 44 px target with an aria-hidden svg, and the Tab order is the icons then the talk trigger, never the h1", async () => {
    const v = await render("submitting__host");
    const links = [host(v.container)!, seat(v.container)!];
    for (const link of links) {
      expect(tokens(link)).toContain("size-11");
      const svg = link.querySelector("svg")!;
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(link.textContent).toBe("");
    }
    const h1 = v.container.querySelector("h1")!;
    expect(h1.getAttribute("tabindex")).toBe("-1");
    const tabbable = [...v.container.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")].filter((el) => el.getAttribute("tabindex") !== "-1" && !el.hasAttribute("disabled") && el.closest("[hidden]") === null);
    const order = tabbable.slice(0, 3);
    expect(order[0]).toBe(links[0]!);
    expect(order[1]).toBe(links[1]!);
    expect(order[2]!.hasAttribute("data-talk-trigger")).toBe(true);
    expect(tabbable.includes(h1)).toBe(false);
  });
});

describe("the header bar's title and subtitle (SH2)", () => {
  const read = (c: HTMLElement) => [bar(c)?.querySelector("h1")?.textContent ?? null, bar(c)?.querySelector("[data-scene-subtitle]")?.textContent ?? null];
  const CASES: Array<[string, () => Array<string | null>]> = [
    ["lobby__player", () => ["Lobby", `Room ${((parsed("lobby__player").view as Live & { audience: "player" }).you.roomCode)} · works 72 h`]],
    ["writing__player-writer", () => ["Write your cards", null]], // a pre-pack game: the title only
    ["writing__player-finished", () => ["You're ready", null]],
    ["submitting__player-unsubmitted", () => [`Round ${roundOf("submitting__player-unsubmitted")}`, `${judgeOf("submitting__player-unsubmitted")} is judging`]],
    ["submitting__player-submitted", () => [`Round ${roundOf("submitting__player-submitted")}`, `${judgeOf("submitting__player-submitted")} is judging`]],
    ["submitting__player-sitting-out", () => [`Round ${roundOf("submitting__player-sitting-out")}`, `${judgeOf("submitting__player-sitting-out")} is judging`]],
    ["submitting__judge", () => [`Round ${roundOf("submitting__judge")}`, "You are judging"]],
    ["judging__judge", () => [`Round ${roundOf("judging__judge")}`, "You are judging"]],
    ["judging__player-submitter", () => [`Round ${roundOf("judging__player-submitter")}`, `${judgeOf("judging__player-submitter")} is picking`]],
    ["paused__judge", () => [`Round ${roundOf("paused__judge")}`, "Game paused"]],
    ["finished__player", () => ["Final results", "Finished"]],
    ["ended__player", () => ["Final results", "Ended"]],
    ["submitting__spectator", () => ["Spectating", `${judgeOf("submitting__spectator")} is judging`]],
    ["paused__spectator", () => ["Spectating", "Game paused"]],
    ["lobby__spectator", () => ["Spectating", null]],
  ];
  for (const [name, expected] of CASES) {
    test(`${name}: ${expected().join(" / ")}`, async () => {
      const v = await render(name);
      expect(read(v.container)).toEqual(expected());
    });
  }

  test("a pack game's writer shows Still to go in the subtitle", async () => {
    const doc = parsed("writing__player-writer");
    const view = doc.view as Live & { audience: "player" };
    const you = view.you;
    const pack = { ...doc, view: { ...view, you: { ...you, writeTarget: { ...you.writeTarget!, green: 0 }, cardsLeft: { ...you.cardsLeft!, green: 0 } } } } as ViewDocLoose;
    const v = await render(null, pack);
    expect(read(v.container)).toEqual(["Write your cards", "Still to go: 10 red"]);
  });

  test("the subtitle is plain text, not a live region", async () => {
    const v = await render("submitting__player-unsubmitted");
    expect(v.container.querySelector("[data-scene-subtitle]")!.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  });
});

describe("the judging screens name the judge in the bar (#240)", () => {
  test("J1 the judge's reveal reads Round n over You are judging, and the judge's name is on the Judge line", async () => {
    const v = await render("judging__judge");
    expect(bar(v.container)!.querySelector("h1")!.textContent).toBe(`Round ${roundOf("judging__judge")}`);
    expect(bar(v.container)!.querySelector("[data-scene-subtitle]")!.textContent).toBe("You are judging");
    expect(v.container.textContent).toContain(`Judge: ${judgeOf("judging__judge")}`);
  });

  test("J2 a submitter's wait reads Round n over the judge's name picking", async () => {
    const v = await render("judging__player-submitter");
    const sub = bar(v.container)!.querySelector("[data-scene-subtitle]")!.textContent!;
    expect(bar(v.container)!.querySelector("h1")!.textContent).toBe(`Round ${roundOf("judging__player-submitter")}`);
    expect(sub).toBe(`${judgeOf("judging__player-submitter")} is picking`);
  });

  test("J3 no scene heading contains an ASCII ' - '", async () => {
    for (const name of ["lobby__player", "writing__player-writer", "submitting__player-unsubmitted", "submitting__judge", "judging__judge", "judging__player-submitter", "paused__judge", "finished__player", "ended__player", "submitting__spectator"]) {
      const v = await render(name);
      expect(bar(v.container)!.querySelector("h1")!.textContent).not.toContain(" - ");
      v.unmount?.();
    }
  });
});

describe("a screen with no scene renders its heading in place (SH8)", () => {
  test("Hand, mounted alone, keeps its h1 and subtitle inside its own screen", async () => {
    const v = await renderGame(<Hand />, "submitting__player-unsubmitted");
    const screen = v.container.querySelector('[data-screen="hand"]')!;
    expect(screen.querySelector('h1[data-heading-for="hand"]')!.textContent).toBe(`Round ${roundOf("submitting__player-unsubmitted")}`);
    expect(screen.querySelector("[data-scene-subtitle]")!.textContent).toBe(`${judgeOf("submitting__player-unsubmitted")} is judging`);
    expect(v.container.querySelector("[data-scene-bar]")).toBeNull();
  });
});

describe("the header bar is mounted only by Game.tsx (SH10)", () => {
  test("SceneHeader is imported by Game.tsx alone", () => {
    const root = new URL("../", import.meta.url).pathname;
    const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const users = files(".").filter((f) => /<SceneHeader\b/.test(readFileSync(join(root, f), "utf8")));
    expect(users).toEqual(["screens/Game.tsx"]);
  });
});
