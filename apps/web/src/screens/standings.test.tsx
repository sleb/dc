// The live standings block (#142, #171, #192, LLD 7 sections 7.2, 7.3 and 9.2): the compact strip alone on every live scene,
// the Board and Over (the seat plates carry each live score and the over result scene its ranked standings). Fixture-driven
// through `GameBody`, so it renders the screens as a player sees them; the source-read guard pins the field list the block may use.
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { parsed } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { Game, GameBody } from "./Game";
import { MeLive } from "./Me";

beforeEach(resetSessions);

type Live = Extract<GameViewLoose, { kind: "live" }>;
type PlayerLive = Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
type Rendered = Awaited<ReturnType<typeof renderGame>>;

const live = (name: string) => parsed(name).view as Live;
const screen = (v: { container: HTMLElement }) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");
const block = (v: { container: HTMLElement }) => v.container.querySelector<HTMLElement>("[data-standings]");
const strip = (v: { container: HTMLElement }) => block(v)?.querySelector("[data-standings-strip]")?.textContent ?? "";
const rows = (v: { container: HTMLElement }) => [...(block(v)?.querySelectorAll<HTMLElement>("[data-scores] [data-name]") ?? [])].map((e) => e.textContent);
const noList = (v: { container: HTMLElement }) => {
  const b = block(v)!;
  expect(b.querySelector("details, summary, [data-scores], [data-scores-title], [data-standings-played], [data-leader], [data-points]")).toBeNull();
  expect(b.textContent).not.toContain("Scores");
  expect(b.textContent).not.toContain("rounds played");
  expect(b.textContent).not.toContain("round played");
  expect(b.querySelectorAll("a[href], button, input, summary, [tabindex]")).toHaveLength(0);
};
const leaders = (v: { container: HTMLElement }) => [...(block(v)?.querySelectorAll<HTMLElement>("[data-leader]") ?? [])].map((e) => e.textContent);
const hud = (v: { container: HTMLElement }) => block(v)?.querySelector<HTMLElement>("[data-standings-hud]");
const slot = (v: { container: HTMLElement }, key: "round" | "target" | "you") => hud(v)?.querySelector(`[data-standings-slot="${key}"]`)?.textContent ?? null;

/** The property names the block reads off a view or player record, with comments ignored and method calls skipped. */
function readFields(source: string): string[] {
  const src = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const chain = /\b(?:view|player|p|a|b|mine)((?:\??\.(?!\s*\()[A-Za-z_$][\w$]*\b(?!\s*\())+)/g;
  const fields = new Set<string>();
  for (const match of src.matchAll(chain)) {
    for (const part of match[1]!.split(".")) {
      const field = part.replace(/^\?/, "");
      if (field !== "") fields.add(field);
    }
  }
  return [...fields].sort();
}

async function render(name: string): Promise<Rendered> {
  const fake = fakeServices();
  // A remembered seat keeps the result toast from covering a screen under test (#115); resolved 0 on Over.
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: 99, lastWaitingOnMe: false, lastSeenAt: 1 });
  const v = await renderGame(<GameBody gameId={G} />, name, { fake });
  await v.settle();
  return v;
}

const bump = (name: string, edit: (v: Live) => Live): ViewDocLoose => {
  const doc = parsed(name);
  return { ...doc, version: doc.version + 1, view: { ...edit(doc.view as Live), version: doc.version + 1 } } as ViewDocLoose;
};

const own = (view: Live) => {
  const id = view.audience === "player" ? view.you.playerId : null;
  return view.players.find((p) => p.id === id) ?? null;
};

const nine = [
  ["hand", "submitting__player-unsubmitted"],
  ["submitted", "submitting__player-submitted"],
  ["judgeWait", "submitting__judge"],
  ["judgeReveal", "judging__judge"],
  ["judgingWait", "judging__player-submitter"],
  ["sitOut", "submitting__player-sitting-out"],
  ["paused", "paused__judge"],
  ["write", "writing__player-writer"],
  ["ready", "writing__player-finished"],
] as const;

// S1/S4/N4: one block on each of the nine player live screens, the strip from players[] and target, and the round
// segment exactly when `round !== null` (ruling 3: always "· Round {n}" whenever there is a round).
describe("the strip on the nine player live screens (S1, S4, N4)", () => {
  for (const [key, name] of nine) {
    test(`${key} shows the strip alone: no disclosure, list, rounds line or tab stop`, async () => {
      const v = await render(name);
      const view = live(name);
      expect(screen(v)).toBe(key);
      expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
      const mine = own(view);
      expect(mine).not.toBeNull();
      const round = view.round === null ? "" : ` · Round ${view.round.number}`;
      expect(strip(v)).toBe(`You ${mine!.score} of ${view.target}${round}`);
      noList(v);
    });
  }

  test("writing and ready show zeroes and no round segment when the view has no round", async () => {
    for (const name of ["writing__player-writer", "writing__player-finished"]) {
      const v = await render(name);
      expect([name, strip(v)]).toEqual([name, "You 0 of 3"]);
      expect([name, strip(v).includes("Round")]).toEqual([name, false]);
      noList(v);
      expect(leaders(v)).toEqual([]);
      v.unmount();
    }
  });

  // Ruling 4 (review 4868520120): Ready is also the late-joiner screen in PLAYING, where `round` is live and the strip names it.
  test("a Ready view in PLAYING with a live round shows the round segment", async () => {
    const v = await render("submitting__player-late-joiner-writing");
    await v.push(bump("submitting__player-late-joiner-writing", (s) =>
      s.audience === "player" ? { ...s, you: { ...s.you, status: "ready", turn: "ready", cardsLeft: null, writeTarget: null } } : s,
    ));
    expect(screen(v)).toBe("ready");
    expect(strip(v)).toBe("You 0 of 8 · Round 1");
  });
});

// S2: the Board and Over show the strip alone in the header; the over result scene owns the ranked standings.
describe("the Board and Over are strip-only (S2)", () => {
  test("a spectator Board shows the strip alone, and the plates still show every score", async () => {
    const v = await render("submitting__spectator");
    const view = live("submitting__spectator");
    expect(screen(v)).toBe("board");
    expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
    expect(strip(v)).toBe(`First to ${view.target} points · Round ${view.round!.number}`);
    noList(v);
    const seats = v.container.querySelector("ol[aria-label='Seats at the table']")!.textContent!;
    for (const p of view.players) expect(seats).toContain(`Score ${p.score}`);
  });

  test("Over shows the strip alone in the header, the ranked standings only in the result scene", async () => {
    const v = await render("finished__player");
    const view = live("finished__player");
    expect(screen(v)).toBe("over");
    expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
    expect(strip(v)).toBe(`You ${own(view)!.score} of ${view.target}`);
    noList(v);
    expect(v.queryByRole("heading", { name: "Scores" })).toBeNull();
    expect(v.getByRole("list", { name: "Final standings" })).toBeDefined();
    expect(v.queryByRole("list", { name: "Scores" })).toBeNull();
    expect(rows(v)).toEqual([]);
    const resultRows = [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row]")];
    ["Name2", "Name3", "Name0", "Name1"].forEach((name, i) => expect(resultRows[i]!.textContent).toContain(name));
    expect(v.container.querySelector("[data-result-scene]")!.textContent).toContain("3 rounds played");
  });

  test("a non-lobby Board with no round omits the round segment; an unseated host reads the same strip", async () => {
    const writing = await render("writing__spectator");
    expect(screen(writing)).toBe("board");
    expect(strip(writing)).toBe("First to 3 points");
    noList(writing);
    writing.unmount();
    const host = await render("submitting__unseatedHost");
    expect(strip(host)).toBe("First to 8 points · Round 2");
    noList(host);
  });
});

// V1 (#233): no standings band or empty header slot on any phase === "LOBBY" view; live non-lobby screens keep theirs.
describe("the lobby has no standings band or header slot (#233, V1)", () => {
  test("lobby host, seated player, unseated host and spectator Board render no standings, header slot or talk trigger", async () => {
    for (const [name, expectedScreen] of [["lobby__host", "lobby"], ["lobby__player", "lobby"], ["lobby__unseatedHost", "lobby"], ["lobby__spectator", "board"]] as const) {
      const v = await render(name);
      expect([name, screen(v)]).toEqual([name, expectedScreen]);
      expect([name, v.container.querySelectorAll("[data-standings]").length]).toEqual([name, 0]);
      expect([name, v.container.querySelectorAll("[data-standings-hud]").length]).toEqual([name, 0]);
      expect([name, v.container.querySelectorAll("[data-standings-strip]").length]).toEqual([name, 0]);
      expect([name, v.container.querySelector("[data-scene-header-slot]") !== null]).toEqual([name, false]);
      expect([name, v.container.querySelector("[data-talk-picker]") !== null]).toEqual([name, false]);
      v.unmount();
    }
  });

  test("non-lobby live screens, including the playing Board and Over, keep the standings band", async () => {
    for (const [name, expectedScreen, expectedStrip] of [
      ["writing__spectator", "board", "First to 3 points"],
      ["submitting__spectator", "board", "First to 8 points · Round 2"],
      ["finished__player", "over", "You 1 of 3"],
    ] as const) {
      const v = await render(name);
      expect([name, screen(v)]).toEqual([name, expectedScreen]);
      expect([name, v.container.querySelectorAll("[data-standings]").length]).toEqual([name, 1]);
      expect([name, strip(v)]).toEqual([name, expectedStrip]);
      expect([name, v.container.querySelector("[data-scene-header-slot]") !== null]).toEqual([name, true]);
      v.unmount();
    }
  });
});

// S3: the over result scene ranks rows by score then joinOrder with rank text; the header leader marker stays on live plates.
describe("the ranked rows on Over and live leaders (S3, N2)", () => {
  const FINAL = "finished__player";

  test("the over result scene ranks by score descending then joinOrder ascending", async () => {
    const v = await render(FINAL);
    const view = live(FINAL);
    const expected = [...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);
    const rowsNow = [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row]")];
    rowsNow.forEach((r, i) => {
      expect(r.textContent).toContain(`#${i + 1}`);
      expect(r.textContent).toContain(expected[i]!.name);
    });
    expect(rowsNow.map((r) => r.querySelector("[data-score]")!.textContent)).toEqual(expected.map((p) => `Score ${p.score}`));
    // #227: styled rows with decorative score bars width = score / topScore (top row full), wrapped names and rounds in the panel.
    const top = Math.max(...expected.map((p) => p.score));
    const bars = rowsNow.map((r) => r.querySelector<HTMLElement>("[data-result-bar]")!);
    expect(bars.map((b) => b.closest("[aria-hidden='true']") !== null)).toEqual([true, true, true, true]);
    bars.forEach((bar, i) => expect(parseFloat(bar.style.width), `bar ${i}`).toBeCloseTo(top > 0 ? (expected[i]!.score / top) * 100 : 0, 5));
    expect(bars[0]!.style.width).toBe("100%");
    for (const row of rowsNow) expect(row.querySelector<HTMLElement>("[data-result-name]")!.className).toContain("[overflow-wrap:anywhere]");
    const panel = v.container.querySelector("[data-result-standings]")!;
    expect(panel.querySelector("ol[aria-label='Final standings']")).not.toBeNull();
    expect(panel.textContent).toContain("3 rounds played");
    expect(leaders(v)).toEqual([]);
    expect(block(v)!.querySelectorAll("[data-leader]")).toHaveLength(0);
  });

  test("the over result scene bars are 0 wide when every score is 0", async () => {
    const v = await render("ended__player");
    const bars = [...v.container.querySelectorAll<HTMLElement>("[data-result-scene] [data-result-row] [data-result-bar]")];
    expect(bars).toHaveLength(4);
    for (const bar of bars) expect(bar.style.width).toBe("0%");
  });
});

// S5/N3: nothing private reaches the block, and the source reads only the fields LLD 2 section 4.2 already publishes.
describe("nothing private in the block (S5, N3)", () => {
  const forbidden = (view: Live): string[] => {
    const round = view.round;
    const out = [
      ...(round === null ? [] : [round.green.text, ...(round.judgeId === null ? [] : [round.judgeId]), ...(round.reveal ?? []).flatMap((c) => [c.text, c.submissionId, ...(c.pitch === null ? [] : [c.pitch])])]),
      ...view.players.map((p) => p.id),
      ...(view.audience === "player" ? view.you.hand.flatMap((c) => [c.id, c.text]) : []),
      ...(view.audience === "player" && view.you.yourSubmission !== null ? [view.you.yourSubmission.text] : []),
    ];
    return out;
  };

  for (const [, name] of nine) {
    test(`${name} renders no card, pitch, draft, submission or judge text or id`, async () => {
      const v = await render(name);
      const html = block(v)!.outerHTML;
      for (const text of forbidden(live(name))) expect([text, html.includes(text)]).toEqual([text, false]);
    });
  }

  test("the block source reads only the strip's permitted view and player fields, with no open-list or title path", async () => {
    const src = readFileSync(new URL("./standings.tsx", import.meta.url), "utf8");
    expect(readFields(src)).toEqual([
      "audience", "id", "number", "playerId", "players", "round", "score", "target", "you",
    ]);
    // Dead paths removed (#192): strip only, no list/title props or row markup.
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(clean).not.toMatch(/data-scores|data-standings-played|ScoreRows|list\s*=|title\s*=/);
    // Test the test: the extractor catches a new read, so the allowlist cannot pass on the title alone.
    expect(readFields(`${src}\nconst extra = view.phase;`)).toContain("phase");
    expect(readFields("const leaked = player.settings;")).toEqual(["settings"]);
  });
});

// S6/N5: the block is not a second live region, and a pushed score change adds no announcement to the route's region.
describe("the block is not a live region (S6, N5)", () => {
  test("no aria-live, status, alert or log on the block, and a score change adds no announcement", async () => {
    const v = await renderGame(<Game gameId={G} />, "lobby__player", { fake: fakeServices() });
    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only');
    expect(region()).not.toBeNull();
    expect(region()?.textContent).toBe("");

    // Drive a real announcement from the lobby into the viewer's waited-on Hand view, so a broken region cannot pass below.
    const turn = parsed("submitting__player-unsubmitted");
    await v.push({ ...turn, version: 30, view: { ...(turn.view as Live), version: 30 } } as ViewDocLoose);
    expect(region()?.textContent).toContain("It's your turn. Pick a red card.");
    expect(region()?.textContent).toContain("Round 1 is in.");

    const el = block(v)!;
    expect(el.hasAttribute("aria-live")).toBe(false);
    expect(el.getAttribute("role")).not.toBe("status");
    expect(el.getAttribute("role")).not.toBe("alert");
    expect(el.getAttribute("role")).not.toBe("log");
    expect(el.closest("[aria-live], [role='status'], [role='alert'], [role='log']")).toBeNull();
    expect(el.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")).toHaveLength(0);

    const score = (version: number, value: number): ViewDocLoose => {
      const doc = parsed("submitting__player-unsubmitted");
      const view = doc.view as PlayerLive;
      return {
        ...doc, version,
        view: { ...view, version, players: view.players.map((p) => (p.id === view.you.playerId ? { ...p, score: value } : p)) },
      } as ViewDocLoose;
    };
    await v.push(score(31, 4));
    expect(strip(v)).toBe("You 4 of 8 · Round 2");
    // A silent snapshot clears the route's region rather than keeping stale text; it never announces the score.
    expect(region()?.textContent).toBe("");
    const afterFirst = region()?.textContent;
    await v.push(score(32, 6));
    expect(strip(v)).toBe("You 6 of 8 · Round 2");
    expect(region()?.textContent).toBe(afterFirst ?? "");
  });
});

// S7 (#171): the disclosure is gone, so a live scene's header holds no focusable control and a score push adds none.
describe("no disclosure, no tab stop in the live header (S7)", () => {
  test("a live header has no focusable control, before and after a score push", async () => {
    const v = await render("submitting__player-unsubmitted");
    noList(v);
    await v.push(bump("submitting__player-unsubmitted", (s) => ({ ...s, players: s.players.map((p) => ({ ...p, score: 2 })) })));
    noList(v);
    expect(v.container.querySelectorAll("[data-standings] details")).toHaveLength(0);
  });
});

// V1 (#207): the accessible line stays the exact sr-only <p data-standings-strip>; the visible band is an aria-hidden
// sibling HUD with three slots (round only when there is a round, target, and own score or Watching).
describe("the accessible strip and visible HUD band (#207, V1)", () => {
  test("the nine player screens keep today's sr-only line and show the three aria-hidden HUD slots", async () => {
    for (const [, name] of nine) {
      const v = await render(name);
      const view = live(name);
      const mine = own(view)!;
      const b = block(v)!;
      const p = b.querySelectorAll<HTMLElement>("p[data-standings-strip]");
      expect([name, p.length]).toEqual([name, 1]);
      expect([name, p[0]!.className.split(/\s+/).includes("sr-only")]).toEqual([name, true]);
      const tail = view.round === null ? "" : ` · Round ${view.round.number}`;
      expect([name, p[0]!.textContent, p[0]!.getAttribute("aria-hidden")]).toEqual([name, `You ${mine.score} of ${view.target}${tail}`, null]);
      const h = hud(v);
      expect([name, h !== null, h!.getAttribute("aria-hidden")]).toEqual([name, true, "true"]);
      expect([name, h!.closest("[data-standings-strip]") !== null, p[0]!.closest("[data-standings-hud]") !== null]).toEqual([name, false, false]);
      expect([name, slot(v, "round"), slot(v, "target"), slot(v, "you")]).toEqual([name, view.round === null ? "" : `Round ${view.round.number}`, `First to ${view.target}`, `You ${mine.score} of ${view.target}`]);
      expect([name, [...h!.querySelectorAll("[data-standings-slot]")].map((e) => e.getAttribute("data-standings-slot"))]).toEqual([name, ["round", "target", "you"]]);
      v.unmount();
    }
  });

  test("a view without a round has an empty round slot and still shows target and own score", async () => {
    const v = await render("writing__player-writer");
    expect(strip(v)).toBe("You 0 of 3");
    expect([slot(v, "round"), slot(v, "target"), slot(v, "you")]).toEqual(["", "First to 3", "You 0 of 3"]);
  });

  test("a late joiner's Ready view in PLAYING shows the live round slot and the same accessible line", async () => {
    const v = await render("submitting__player-late-joiner-writing");
    await v.push(bump("submitting__player-late-joiner-writing", (s) =>
      s.audience === "player" ? { ...s, you: { ...s.you, status: "ready", turn: "ready", cardsLeft: null, writeTarget: null } } : s,
    ));
    expect(strip(v)).toBe("You 0 of 8 · Round 1");
    expect([slot(v, "round"), slot(v, "target"), slot(v, "you")]).toEqual(["Round 1", "First to 8", "You 0 of 8"]);
  });

  test("spectators and unseated hosts show Watching while the accessible line keeps the exact spectator copy", async () => {
    for (const name of ["submitting__spectator", "submitting__unseatedHost", "writing__spectator"] as const) {
      const v = await render(name);
      const view = live(name);
      const tail = view.round === null ? "" : ` · Round ${view.round.number}`;
      expect([name, strip(v), slot(v, "round"), slot(v, "target"), slot(v, "you")]).toEqual([name, `First to ${view.target} points${tail}`, view.round === null ? "" : `Round ${view.round.number}`, `First to ${view.target}`, "Watching"]);
      expect([name, hud(v)!.getAttribute("aria-hidden")]).toEqual([name, "true"]);
      v.unmount();
    }
  });

  test("a score push updates both the accessible line and the visible HUD", async () => {
    const v = await renderGame(<Game gameId={G} />, "submitting__player-unsubmitted", { fake: fakeServices() });
    const doc = parsed("submitting__player-unsubmitted");
    const view = doc.view as PlayerLive;
    const push = (version: number, score: number): ViewDocLoose => ({
      ...doc, version,
      view: { ...view, version, players: view.players.map((p) => (p.id === view.you.playerId ? { ...p, score } : p)) },
    } as ViewDocLoose);
    expect([strip(v), slot(v, "you")]).toEqual(["You 0 of 8 · Round 2", "You 0 of 8"]);
    await v.push(push(31, 4));
    expect([strip(v), slot(v, "you")]).toEqual(["You 4 of 8 · Round 2", "You 4 of 8"]);
    await v.push(push(32, 6));
    expect([strip(v), slot(v, "you")]).toEqual(["You 6 of 8 · Round 2", "You 6 of 8"]);
  });
});

// S8: Me (seated) shows the player's points and the target, with no list; the host Me is unchanged.
describe("Me (S8)", () => {
  test("a seated player gets the strip only; a host gets no block", async () => {
    const seated = await renderGame(<MeLive gameId={G} />, "lobby__player", { fake: fakeServices(), path: `/g/${G}/me` });
    expect(screen(seated)).toBe("me");
    expect(strip(seated)).toBe("You 0 of 8");
    expect(block(seated)!.querySelector("details, [data-scores]")).toBeNull();
    seated.unmount();

    const host = await renderGame(<MeLive gameId={G} />, "lobby__unseatedHost", { kind: "host", fake: fakeServices(), path: `/g/${G}/me` });
    expect(block(host)).toBeNull();
  });
});
