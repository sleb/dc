// The live standings block (#142, LLD 7 sections 7.2, 7.3 and 9.2): the compact strip, the closed "Scores"
// disclosure and the open list on the Board and Over. Fixture-driven through `GameBody`, so it renders the
// screens as a player sees them; the source-read guard pins the field list the block may use.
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
const leaders = (v: { container: HTMLElement }) => [...(block(v)?.querySelectorAll<HTMLElement>("[data-leader]") ?? [])].map((e) => e.textContent);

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
    test(`${key} shows one strip and one closed Scores disclosure`, async () => {
      const v = await render(name);
      const view = live(name);
      expect(screen(v)).toBe(key);
      expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
      const mine = own(view);
      expect(mine).not.toBeNull();
      const round = view.round === null ? "" : ` · Round ${view.round.number}`;
      expect(strip(v)).toBe(`You ${mine!.score} of ${view.target}${round}`);
      expect(block(v)!.querySelector("details")).not.toBeNull();
    });
  }

  test("writing and ready show zeroes and no round segment", async () => {
    for (const name of ["writing__player-writer", "writing__player-finished"]) {
      const v = await render(name);
      expect([name, strip(v)]).toEqual([name, "You 0 of 3"]);
      expect([name, strip(v).includes("Round")]).toEqual([name, false]);
      const view = live(name);
      expect([...block(v)!.querySelectorAll("[data-points]")].map((e) => e.textContent)).toEqual(view.players.map(() => "0"));
      expect(leaders(v)).toEqual([]);
      v.unmount();
    }
  });
});

// S2: the Board and Over keep the one list open, with no summary and the resolved count.
describe("the open list on the Board and Over (S2)", () => {
  test("a spectator Board shows the strip, the list open, no summary and the rounds played", async () => {
    const v = await render("submitting__spectator");
    const view = live("submitting__spectator");
    expect(screen(v)).toBe("board");
    expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
    expect(strip(v)).toBe(`First to ${view.target} points · Round ${view.round!.number}`);
    expect(block(v)!.querySelector("summary")).toBeNull();
    expect(block(v)!.querySelector("[data-scores]")!.closest("details")).toBeNull();
    expect(rows(v)).toEqual([...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder).map((p) => p.name));
    expect(block(v)!.textContent).toContain("1 round played");
  });

  test("Over shows the list open and the rounds played, and the existing scores assertions still hold", async () => {
    const v = await render("finished__player");
    const view = live("finished__player");
    expect(screen(v)).toBe("over");
    expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(1);
    expect(strip(v)).toBe(`You ${own(view)!.score} of ${view.target}`);
    expect(block(v)!.querySelector("summary")).toBeNull();
    expect(v.getByRole("list", { name: "Scores" })).toBeDefined();
    expect(block(v)!.textContent).toContain("3 rounds played");
  });

  test("a Board with no round omits the round segment; an unseated host reads the same strip", async () => {
    const lobby = await render("lobby__spectator");
    expect(strip(lobby)).toBe("First to 8 points");
    lobby.unmount();
    const host = await render("submitting__unseatedHost");
    expect(strip(host)).toBe("First to 8 points · Round 2");
  });
});

// S3: rows sorted by score then joinOrder, every top score marked "Leader" with text as well as style.
describe("the sorted rows and the leaders (S3, N2)", () => {
  test("a constructed tie at the top keeps joinOrder and marks both leaders", async () => {
    const v = await render("submitting__player-unsubmitted");
    const view = live("submitting__player-unsubmitted");
    // Score 2 for the last two seats, but in reverse array order; joinOrder 1 must still come first.
    const tied = view.players.map((p) => (p.id === "p_aaaaaaac" ? { ...p, score: 2, joinOrder: 5 } : p.id === "p_aaaaaaad" ? { ...p, score: 2, joinOrder: 1 } : { ...p, score: 0 }));
    const shuffled = [...tied].reverse();
    await act(async () => {
      v.f.listener().next(snap(bump("submitting__player-unsubmitted", (s) => ({ ...s, players: shuffled }))));
      await flush();
    });
    expect(rows(v)).toEqual(["Name3", "Name2", "Name0", "Name1", "Name4"]);
    expect(leaders(v)).toEqual(["Leader", "Leader"]);
    expect([...block(v)!.querySelectorAll("[data-leader]")].map((badge) => badge.closest("li")?.querySelector("[data-name]")?.textContent)).toEqual(["Name3", "Name2"]);
  });

  test("every row at the top score is marked by attribute and by the word Leader", async () => {
    const v = await render("submitting__player-unsubmitted");
    const view = live("submitting__player-unsubmitted");
    expect(rows(v)).toEqual([...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder).map((p) => p.name));
    expect(rows(v)).toEqual(["Name2", "Name0", "Name1", "Name3", "Name4"]);
    expect(block(v)!.querySelectorAll("[data-leader]")).toHaveLength(1);
    expect(leaders(v)).toEqual(["Leader"]);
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

  test("the block source reads only players, target, resolved, round.number and the viewer's own id", async () => {
    const src = readFileSync(new URL("./standings.tsx", import.meta.url), "utf8");
    expect(src).toContain("playerId");
    expect(src).toContain("joinOrder");
    expect(src).toContain("resolved");
    for (const word of ["green", "reveal", "pitch", "draft", "submission", "judge", "hand", "cardsLeft", "progress", "waitingOn", "writeTarget", "pause", "yourSubmission"]) {
      expect([word, src.includes(word)]).toEqual([word, false]);
    }
  });
});

// S6/N5: the block is not a second live region and a pushed score change leaves the route announcement unchanged.
describe("the block is not a live region (S6, N5)", () => {
  test("no aria-live, status or alert inside the block, and a score change does not announce", async () => {
    const v = await renderGame(<Game gameId={G} />, "submitting__player-unsubmitted", { fake: fakeServices() });
    const el = block(v)!;
    expect(el.hasAttribute("aria-live")).toBe(false);
    expect(el.getAttribute("role")).not.toBe("status");
    expect(el.getAttribute("role")).not.toBe("alert");
    expect(el.closest("[aria-live], [role='status'], [role='alert']")).toBeNull();
    expect(el.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")).toHaveLength(0);

    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only');
    expect(region()).not.toBeNull();
    const before = region()?.textContent;
    await act(async () => {
      v.f.listener().next(snap(bump("submitting__player-unsubmitted", (s) => ({ ...s, players: s.players.map((p) => (s.audience === "player" && p.id === s.you.playerId ? { ...p, score: 4 } : p)) }))));
      await flush();
    });
    expect(strip(v)).toBe("You 4 of 8 · Round 2");
    expect(region()?.textContent).toBe(before ?? "");
  });
});

// S7: a native disclosure, closed by default, its content only inside it, and focus stays on the summary.
describe("the closed Scores disclosure (S7)", () => {
  test("closed by default, 44 px native summary, opens and closes with focus staying", async () => {
    const v = await render("submitting__player-unsubmitted");
    const details = block(v)!.querySelector("details")!;
    const summary = details.querySelector("summary")!;
    expect(details.open).toBe(false);
    expect(summary.tagName).toBe("SUMMARY");
    expect(summary.className).toContain("min-h-11");
    const scores = block(v)!.querySelector("[data-scores]")!;
    expect(scores.closest("details")).toBe(details);
    expect(v.container.querySelectorAll("[data-scores]")).toHaveLength(1);

    summary.focus();
    await act(async () => summary.click());
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(summary);
    expect(scores.closest("details")).toBe(details);

    await act(async () => summary.click());
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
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
