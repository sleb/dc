import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { TEXT_LIMITS } from "@dc/contracts";
import { act, fireEvent, render as renderUi } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { FIXTURE_NAMES, parsed, roundDoc } from "../../test/fixtures";
import { tableViewOf } from "../../test/tableFixtures";
import { screenFor } from "../game/screenFor";
import { keys } from "../lib/storage";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";
import { PauseReason } from "./roundUi";
import { GameSheets } from "../ui/Sheets";

beforeEach(resetSessions);

const screen = (v: { container: HTMLElement }) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");
const live = (name: string) => parsed(name).view as Extract<GameViewLoose, { kind: "live" }>;
const chips = (v: { container: HTMLElement }) => [...(v.container.querySelector("[data-chips]")?.children ?? [])].map((el) => el.textContent);

function fakeSeen(resolved = 99) {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: resolved, lastWaitingOnMe: false, lastSeenAt: 1 });
  return fake;
}

async function render(name: string, resolved = 99) {
  const fake = fakeSeen(resolved);
  const v = await renderGame(<GameBody gameId={G} />, name, { fake });
  await v.settle();
  return v;
}

async function pushRound(v: Awaited<ReturnType<typeof render>>, doc: unknown) {
  await act(async () => {
    v.f.listener("rounds").next(snap(doc));
    await flush();
  });
}

async function pushAllRounds(v: Awaited<ReturnType<typeof render>>, docs: unknown[]) {
  await act(async () => {
    v.f.allRoundsListener().next({ docs: docs.map((d) => snap(d)), fromCache: false });
    await flush();
  });
}

const cards = (v: { container: HTMLElement }) => [...v.container.querySelectorAll<HTMLElement>("[data-card]")];
const revealCards = (v: { container: HTMLElement }) => [...v.container.querySelectorAll<HTMLElement>("[data-card][data-submission-id]")];
const QUOTE_WRAP = "[overflow-wrap:anywhere]";
const revealIds = (v: { container: HTMLElement }) => revealCards(v).map((c) => c.getAttribute("data-submission-id"));

describe("every committed fixture (R1, LLD 7 sections 7.1, 7.2, 11.1)", () => {
  test("renders its screenFor screen with no error and no console output", async () => {
    const calls: unknown[][] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m).mockImplementation((...args: unknown[]) => void calls.push([m, ...args])));
    try {
      for (const name of FIXTURE_NAMES) {
        const v = await render(name);
        expect([name, screen(v)]).toEqual([name, screenFor(live(name))]);
        expect([name, v.container.querySelectorAll("main").length]).toEqual([name, 1]);
        v.unmount();
      }
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(calls).toEqual([]);
  });

  test("an unknown turn still asks for an update", async () => {
    const v = await render("lobby__player");
    const doc = parsed("lobby__player");
    const view = doc.view as Extract<GameViewLoose, { audience: "player" }>;
    await v.push({ ...doc, view: { ...view, you: { ...view.you, turn: "new_turn" } } } as ViewDocLoose);
    expect(screen(v)).toBe("unknown");
    expect(v.getByRole("alert").textContent).toContain("Update needed");
  });
});

describe("shaped round skeletons (S1, LLD 7 section 10.3)", () => {
  const withoutRound = (name: string) => {
    const doc = parsed(name);
    const view = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    // A live view whose round document has not arrived yet.
    const next = { ...view, round: null, version: view.version + 1 };
    return { ...doc, version: doc.version + 1, view: next } as ViewDocLoose;
  };

  test("a hand with no round doc is seven slots and an escape card, never blank", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null);
    await v.push(withoutRound("submitting__player-unsubmitted"));
    expect(screen(v)).toBe("hand");
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    expect(v.container.querySelectorAll("[data-skeleton-row]")).toHaveLength(7);
    expect(v.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  test("a reveal with no round doc is bars, and a submitted screen keeps a progress skeleton", async () => {
    const reveal = await renderGame(<GameBody gameId={G} />, null);
    await reveal.push(withoutRound("judging__judge"));
    expect(screen(reveal)).toBe("judgeReveal");
    expect(reveal.container.querySelectorAll("[data-skeleton-row]").length).toBeGreaterThan(0);
    reveal.unmount();

    const submitted = await renderGame(<GameBody gameId={G} />, null);
    await submitted.push(withoutRound("submitting__player-submitted"));
    expect(screen(submitted)).toBe("submitted");
    expect(submitted.container.querySelectorAll("[data-skeleton-row]").length).toBeGreaterThan(0);
  });
});

describe("Hand (R2, LLD 7 sections 7.2, 7.4, 9.2)", () => {
  test("round, judge, green card, progress and the hand as one radiogroup with no owners", async () => {
    const v = await render("submitting__player-unsubmitted");
    expect(screen(v)).toBe("hand");
    expect(v.getByRole("heading", { name: /Round 2/ })).toBeDefined();
    expect(v.container.textContent).toContain("Name1"); // the judge
    expect(v.container.textContent).toContain("the green card");
    expect(v.getByRole("radiogroup", { name: "Your hand (7)" })).toBeDefined();
    expect(v.getAllByRole("radio")).toHaveLength(7);
    for (const c of cards(v)) for (const p of live("submitting__player-unsubmitted").players) expect(c.textContent).not.toContain(p.name);
    expect(v.queryByRole("button", { name: /^Play "/ })).toBeNull();
    expect(v.queryByRole("button", { name: /redraw/i })).toBeNull();
    expect(v.getByLabelText(/^pitch/i)).toBeDefined(); // the contract fixtures have every variant on; the off case is in "Hand pitch field" (#151 H1)
  });

  test("confirm reads Play \"X\" only once a card is selected and sends exactly one confirmSubmission", async () => {
    const v = await render("submitting__player-unsubmitted");
    await act(async () => v.getAllByRole("radio")[2]!.click());
    const button = v.getByRole("button", { name: 'Play "card c_00000000b6"' });
    await act(async () => button.click());
    expect(v.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6" }]]);
    expect(v.getAllByRole("radio")[2]!.getAttribute("aria-checked")).toBe("true");
  });

  // #115 cross-step review: the sticky bar keeps its slot status, so "Sending..." cannot scroll away from the action.
  // The result toast measures the bar's real height instead of assuming one (see resultPanel.test.tsx).
  test("the sticky confirm bar contains its slot status", async () => {
    const v = await render("submitting__player-unsubmitted");
    await act(async () => v.getAllByRole("radio")[2]!.click());
    await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
    const bar = v.container.querySelector("[data-confirm-bar]")!;
    // #237: the whole confirm region is the one sticky bottom bar (dock above Play); the inner bar is not sticky itself.
    const region = bar.closest("[data-confirm-region]")!;
    expect(region.className).toContain("sticky");
    expect(region.className).toContain("bottom-0");
    expect(bar.className).not.toContain("sticky");
    expect(region.querySelector("[data-pitch-dock]")).not.toBeNull();
    expect(bar.querySelector("[role='status']")).not.toBeNull();
    expect(bar.textContent).toContain("Sending");
    expect(bar.querySelectorAll("button")).toHaveLength(1);
  });

  test("STALE keeps a still-present selection, clears a gone one, toasts and sends nothing more", async () => {
    const v = await render("submitting__player-unsubmitted");
    await act(async () => v.getAllByRole("radio")[0]!.click());
    await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
    await act(async () => {
      v.f.calls.at(-1)!.reply({ ok: false, reason: "STALE", version: 10, sv: 1 });
      await flush();
    });
    expect(v.getAllByRole("status").map((el) => el.textContent).join(" ")).toContain("The round changed while you were choosing");
    expect(v.getAllByRole("radio")[0]!.getAttribute("aria-checked")).toBe("true");
    expect(v.f.calls).toHaveLength(1);
    v.unmount();

    // A STALE reply after the selected id has left the hand clears it (no resurrection, no resend).
    const gone = await render("submitting__player-unsubmitted");
    await act(async () => gone.getAllByRole("radio")[0]!.click());
    await act(async () => gone.getByRole("button", { name: /^Play "/ }).click());
    const next = live("submitting__player-unsubmitted") as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await gone.push({ ...parsed("submitting__player-unsubmitted"), view: { ...next, version: 10, you: { ...next.you, hand: next.you.hand.slice(1) } } } as ViewDocLoose);
    await act(async () => {
      gone.f.calls.at(-1)!.reply({ ok: false, reason: "STALE", version: 10, sv: 1 });
      await flush();
    });
    expect(gone.getAllByRole("status").map((el) => el.textContent).join(" ")).toContain("The round changed while you were choosing");
    expect(gone.queryByRole("radio", { checked: true })).toBeNull();
    expect(gone.fake.tab.get(keys.selection(G, 2))).toBeNull();
    expect(gone.f.calls).toHaveLength(1);
  });
});

// #151: the optional pitch field, shown only when the pitch variant is on (it is on by default for new games).
describe("Hand pitch field (#151 H1 to H7, LLD 7 sections 7.2, 7.3)", () => {
  const FIXTURE = "submitting__player-unsubmitted";
  const withPitch = (on: boolean, round?: number) => {
    const doc = parsed(FIXTURE);
    const view = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    return { ...doc, view: { ...view, version: view.version + 1, round: round === undefined ? view.round : { ...view.round!, number: round }, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: on } } } } as ViewDocLoose;
  };
  async function open(on = true) {
    const v = await render(FIXTURE);
    await v.push(withPitch(on));
    return v;
  }
  const field = (v: { getByLabelText: (n: RegExp) => HTMLElement }) => v.getByLabelText(/^pitch/i) as HTMLInputElement;
  const type = (v: Awaited<ReturnType<typeof open>>, value: string) => act(async () => void fireEvent.change(field(v), { target: { value } }));
  const pick = (v: Awaited<ReturnType<typeof open>>) => act(async () => v.getAllByRole("radio")[2]!.click());
  const play = (v: Awaited<ReturnType<typeof open>>) => act(async () => v.getByRole("button", { name: /^Play "/ }).click());

  test("H1 variant on: a labelled field, the hint and a live code point counter; variant off: none of it", async () => {
    const off = await open(false);
    expect(off.queryByLabelText(/pitch/i)).toBeNull();
    expect(off.container.textContent).not.toContain("whose card it is");
    off.unmount();
    const v = await open();
    expect(field(v)).toBeDefined();
    expect(v.container.textContent).toContain("Don't say whose card it is");
    expect(v.container.textContent).toContain(`0 of ${TEXT_LIMITS.pitch}`);
    await type(v, "so smooth");
    expect(v.container.textContent).toContain(`9 of ${TEXT_LIMITS.pitch}`);
  });

  test("H2 a blank or whitespace-only pitch sends no pitch key", async () => {
    for (const value of ["", "   "]) {
      const v = await open();
      await type(v, value);
      await pick(v);
      await play(v);
      expect(v.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6" }]]);
      expect("pitch" in (v.f.calls[0]!.request.payload as object)).toBe(false);
      v.unmount();
    }
  });

  test("H3 a pitch is sent trimmed; it can be edited and cleared before confirming", async () => {
    const v = await open();
    await pick(v);
    await type(v, "first try");
    await type(v, "  the real one  ");
    await play(v);
    expect(v.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6", pitch: "the real one" }]]);
    v.unmount();
    const cleared = await open();
    await pick(cleared);
    await type(cleared, "oops");
    await type(cleared, "");
    await play(cleared);
    expect(cleared.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6" }]]);
  });

  test("H4 over 140 code points blocks the send with an error-state counter; 140 astral characters are allowed; a server TOO_LONG shows the standard line", async () => {
    const v = await open();
    await pick(v);
    await type(v, "x".repeat(TEXT_LIMITS.pitch + 1));
    expect(field(v).getAttribute("aria-invalid")).toBe("true");
    expect(v.container.querySelector("[data-pitch-count]")!.className).toContain("text-danger");
    expect((v.getByRole("button", { name: /^Play "/ }) as HTMLButtonElement).disabled).toBe(true);
    await play(v);
    expect(v.sent()).toEqual([]);
    const astral = "\u{1F600}".repeat(TEXT_LIMITS.pitch);
    await type(v, astral);
    expect(field(v).getAttribute("aria-invalid")).not.toBe("true");
    expect(v.container.textContent).toContain(`${TEXT_LIMITS.pitch} of ${TEXT_LIMITS.pitch}`);
    await play(v);
    expect(v.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6", pitch: astral }]]);
    await v.reply(rejection("CONTENT_REJECTED", "TOO_LONG"));
    expect(v.container.textContent).toContain("That's too long");
    await type(v, "x".repeat(TEXT_LIMITS.pitch + 1));
    expect(field(v).getAttribute("aria-invalid")).toBe("true");
  });

  test("H8 the length is counted as the server cleans it (NFC, collapsed whitespace); astral 141 stays blocked", async () => {
    const spaced = "x  ".repeat(70).trim(); // 208 raw code points, 139 cleaned
    const decomposed = "e\u0301".repeat(100); // 200 raw code points, 100 cleaned
    for (const text of [spaced, decomposed]) {
      expect([...text].length).toBeGreaterThan(TEXT_LIMITS.pitch);
      const v = await open();
      await pick(v);
      await type(v, text);
      expect(field(v).getAttribute("aria-invalid")).not.toBe("true");
      await play(v);
      expect(v.sent()).toEqual([["confirmSubmission", { cardId: "c_00000000b6", pitch: text }]]);
      v.unmount();
    }
    const v = await open();
    await pick(v);
    await type(v, "\u{1F600}".repeat(TEXT_LIMITS.pitch + 1));
    expect(field(v).getAttribute("aria-invalid")).toBe("true");
    await play(v);
    expect(v.sent()).toEqual([]);
  });

  test("H5 labelled, reachable by keyboard, a 44 px target, not a live region, disabled while a send is in flight", async () => {
    const v = await open();
    const input = field(v);
    expect(input.tabIndex).toBeGreaterThanOrEqual(0);
    expect(input.className).toContain("min-h-11");
    expect(input.closest("[aria-live], [role='status'], [role='alert']")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    await pick(v);
    await type(v, "hello");
    await play(v);
    expect(field(v).disabled).toBe(true);
  });

  test("H6 the draft is not carried into a new round", async () => {
    const v = await open();
    await type(v, "round two pitch");
    await v.push(withPitch(true, 3));
    expect(field(v).value).toBe("");
  });

  test("H7 the counter limit is the contract's TEXT_LIMITS.pitch", async () => {
    expect(TEXT_LIMITS.pitch).toBe(140);
    const v = await open();
    expect(v.container.querySelector("[data-pitch-count]")!.textContent).toContain(`of ${TEXT_LIMITS.pitch}`);
  });
});

describe("waiting screens (R3, R4, R7)", () => {
  test("Submitted shows only your own play and the wait as one note callout with the You played: prefix", async () => {
    const v = await render("submitting__player-submitted");
    expect(screen(v)).toBe("submitted");
    const note = v.container.querySelectorAll("[data-submitted-note]");
    expect(note).toHaveLength(1);
    expect(note[0]!.tagName).toBe("P");
    expect(note[0]!.textContent).toBe("You played: \u201ccard c_000000005q\u201d with a pitch. The judge sees plays in a shuffled order, with no names.");
    expect(v.container.textContent!.split("You played:")).toHaveLength(2);
    expect(v.container.textContent).not.toContain("You played: card c_000000005q");
    expect(note[0]!.closest("[aria-hidden='true']")).toBeNull();
    expect(v.container.querySelector("[data-felt]")!.getAttribute("aria-hidden")).toBe("true");
    expect(v.container.querySelector("[data-felt]")!.textContent).not.toContain("card c_000000005q");
    expect(v.queryAllByRole("radio")).toHaveLength(0);
    expect(cards(v).filter((c) => c.getAttribute("data-kind") === "red")).toHaveLength(0);
    expect(v.queryByText(/notifications/i)).toBeNull();
    expect(v.queryByRole("button", { name: /Turn on/i })).toBeNull();
  });

  // #238 M3: the Submitted callout carries the pitched or unpitched sentence, keeps the literal You played: prefix
  // (#245's offline e2e matches it), and the untouched offline spec still carries those assertions.
  test("Submitted callout omits the pitch clause when the play has a null pitch and keeps the prefix for #245", async () => {
    const v = await render("submitting__player-submitted");
    const doc = parsed("submitting__player-submitted");
    const view = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const next = { ...view, version: view.version + 1, you: { ...view.you, yourSubmission: { ...view.you.yourSubmission!, pitch: null } } };
    await v.push({ ...doc, version: doc.version + 1, view: next } as ViewDocLoose);
    const note = v.container.querySelectorAll("[data-submitted-note]");
    expect(note).toHaveLength(1);
    expect(note[0]!.textContent).toBe("You played: \u201ccard c_000000005q\u201d. The judge sees plays in a shuffled order, with no names.");
    expect(v.container.textContent).not.toContain("with a pitch");
    expect(v.container.textContent!.split("You played:")).toHaveLength(2);
    const offline = await Bun.file(new URL("../../../../e2e/offline.spec.ts", import.meta.url)).text();
    expect(offline).toContain("getByText(/You played:/)");
    expect(offline).toContain('toContainText("You played:")');
  });

  test("Judge waiting shows the green card and no early reveal (#114)", async () => {
    const v = await render("submitting__judge");
    expect(screen(v)).toBe("judgeWait");
    expect(v.container.textContent).toContain("the green card");
    expect(v.queryByRole("button", { name: "Reveal what's in" })).toBeNull();
  });

  test("Sit out names the judge; Paused offers share and Me, never End game, and omits a null judge", async () => {
    const sit = await render("submitting__player-sitting-out");
    expect(screen(sit)).toBe("sitOut");
    expect(sit.container.textContent).toContain("You're sitting this round out and will be dealt in next round");
    expect(sit.container.textContent).toContain("Judge: Name1");
    sit.unmount();

    const paused = await render("paused__judge");
    expect(screen(paused)).toBe("paused");
    expect(paused.container.textContent).toContain("Game paused");
    expect(paused.getByRole("button", { name: "Share invite" })).toBeDefined();
    expect(paused.getByRole("link", { name: "My seat" })).toBeDefined();
    expect(paused.queryByRole("button", { name: /end game/i })).toBeNull();
    paused.unmount();

    const noJudge = await render("paused__no-judge-player");
    expect(noJudge.container.textContent).toContain("Waiting for 1 more player"); // the pause reason (#129), not a progress hint
    expect(noJudge.container.textContent).not.toContain("Judge:");
  });
});

describe("Judging (R5, R6, E10, WC5, LLD 7 section 7.4)", () => {
  test("the judge's reveal is in reveal order, keyed by submissionId, with no owner inside a card", async () => {
    const name = "judging__judge";
    const v = await render(name);
    expect(screen(v)).toBe("judgeReveal");
    const view = live(name);
    expect(revealIds(v)).toEqual(view.round!.reveal!.map((c) => c.submissionId));
    for (const c of cards(v)) for (const p of view.players) expect(c.textContent).not.toContain(p.name);
    expect(v.container.textContent).toContain("PITCH-P3"); // variant on
    expect(v.queryByRole("button", { name: /pass judging/i })).toBeNull();

    await act(async () => {
      const next = { ...view, version: 10, players: [...view.players].reverse() };
      await v.push({ ...parsed(name), version: 10, view: next } as ViewDocLoose);
    });
    expect(revealIds(v)).toEqual(view.round!.reveal!.map((c) => c.submissionId));
  });

  // C2 (#201, #239, LLD 7 sections 7.4 and 9.1): both judging screens draw compact rows in reveal order, and each pitch
  // renders outside its card as a sibling <q><em> quote wired into the card's accessible description; Pitch off or a
  // null pitch draws no quote and leaves no dangling description.
  test("C2 judgeReveal and judgingWait draw compact rows in reveal order with each pitch as a described quote outside its card", async () => {
    for (const name of ["judging__judge", "judging__player-submitter"]) {
      const widthProblems = (classes: string, pitched: boolean): string[] => {
        const tokens = classes.split(/\s+/).filter(Boolean);
        const widthTokens = tokens.filter((t) => /^!?w-/.test(t));
        const problems: string[] = [];
        if (widthTokens.some((t) => t !== "w-full" && t !== "!w-36")) problems.push("arbitrary width utility");
        if (pitched) {
          if (!widthTokens.includes("!w-36")) problems.push("pitched card is not 144 px");
          if (!tokens.includes("shrink-0")) problems.push("pitched card can shrink");
        } else {
          if (widthTokens.includes("!w-36") || tokens.includes("shrink-0")) problems.push("unpitched card keeps fixed width");
          if (!widthTokens.includes("w-full")) problems.push("unpitched card is not full width");
        }
        return problems;
      };
      expect(widthProblems("flex w-full !w-36 shrink-0", false)).toContain("unpitched card keeps fixed width");
      expect(widthProblems("flex w-full shrink-0", false)).toContain("unpitched card keeps fixed width");
      expect(widthProblems("flex", false)).toContain("unpitched card is not full width");
      expect(widthProblems("flex w-full", true)).toContain("pitched card is not 144 px");
      expect(widthProblems("flex w-full !w-36", true)).toContain("pitched card can shrink");
      expect(widthProblems("flex w-full !w-[144px] shrink-0", true)).toContain("arbitrary width utility");
      expect(widthProblems("flex w-full !w-36 shrink-0", true)).toEqual([]);
      expect(widthProblems("flex w-full", false)).toEqual([]);
      const v = await render(name);
      const view = live(name) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
      const reveal = view.round!.reveal!;
      expect([name, revealIds(v)]).toEqual([name, reveal.map((c) => c.submissionId)]);
      const rows = revealCards(v);
      expect([name, rows.every((r) => r.className.split(" ").includes("min-h-11"))]).toEqual([name, true]);
      expect([name, reveal.some((c) => c.pitch !== null)]).toEqual([name, true]);
      expect([name, v.container.querySelectorAll("[data-pitch]").length]).toEqual([name, reveal.filter((c) => c.pitch !== null).length]);
      for (const [i, card] of rows.entries()) {
        const pitch = reveal[i]!.pitch;
        const row = card.parentElement!;
        expect([name, i, widthProblems(card.className, pitch !== null)]).toEqual([name, i, []]);
        expect([name, i, row.className.split(" ").includes("flex"), row.className.split(" ").includes("flex-wrap")]).toEqual([name, i, true, true]);
        expect([name, i, row.getAttribute("style")]).toEqual([name, i, null]);
        expect([name, i, card.querySelector("[data-pitch]")]).toEqual([name, i, null]);
        const quote = row.querySelector<HTMLElement>("[data-pitch]");
        if (pitch === null) {
          expect([name, i, quote]).toEqual([name, i, null]);
          expect([name, i, card.getAttribute("aria-describedby")]).toEqual([name, i, null]);
          continue;
        }
        expect([name, i, quote?.tagName]).toEqual([name, i, "Q"]);
        expect([name, i, quote!.textContent]).toEqual([name, i, pitch]);
        expect([name, i, quote!.children.length, quote!.children[0]?.tagName]).toEqual([name, i, 1, "EM"]);
        expect([name, i, quote!.closest("[data-card]")]).toEqual([name, i, null]);
        expect([name, i, quote!.parentElement === row]).toEqual([name, i, true]);
        expect([name, i, quote!.getAttribute("style")]).toEqual([name, i, null]);
        expect([name, i, quote!.className.split(/\s+/).filter((c) => /[[\]]/.test(c))]).toEqual([name, i, [QUOTE_WRAP]]);
        expect([name, i, !card.textContent!.includes(pitch!)]).toEqual([name, i, true]);
        const described = card.getAttribute("aria-describedby");
        expect([name, i, described !== null && quote!.id.length > 0]).toEqual([name, i, true]);
        expect([name, i, document.getElementById(described!) === quote!]).toEqual([name, i, true]);
        for (const el of [row, quote!]) {
          expect([name, i, el.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))]).toEqual([name, i, []]);
        }
      }
      if (name === "judging__judge") {
        expect(rows.every((r) => r.getAttribute("role") === "radio")).toBe(true);
        const first = reveal.find((c) => c.pitch !== null)!;
        const radio = rows.find((r) => r.getAttribute("data-submission-id") === first.submissionId)!;
        expect(v.getByRole("radio", { name: radio.textContent!.trim() })).toBe(radio);
        expect(v.queryByRole("radio", { name: new RegExp(first.pitch!) })).toBeNull();
      } else {
        expect(rows.every((r) => r.getAttribute("role") === null)).toBe(true);
      }

      const off = { ...view, version: 10, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: false } } };
      await v.push({ ...parsed(name), version: 10, view: off } as ViewDocLoose);
      expect([name, v.container.querySelectorAll("[data-pitch]").length]).toEqual([name, 0]);
      expect([name, revealCards(v).every((r) => r.getAttribute("aria-describedby") === null)]).toEqual([name, true]);
      for (const [i, card] of revealCards(v).entries()) expect([name, "off", i, widthProblems(card.className, false)]).toEqual([name, "off", i, []]);
      for (const c of reveal) if (c.pitch !== null) expect([name, v.container.textContent!.includes(c.pitch)]).toEqual([name, false]);

      const nulls = { ...view, version: 11, round: { ...view.round!, reveal: reveal.map((c) => ({ ...c, pitch: null })) } };
      await v.push({ ...parsed(name), version: 11, view: nulls } as ViewDocLoose);
      expect([name, v.container.querySelectorAll("[data-pitch]").length]).toEqual([name, 0]);
      expect([name, revealCards(v).every((r) => r.getAttribute("aria-describedby") === null)]).toEqual([name, true]);
      for (const [i, card] of revealCards(v).entries()) expect([name, "null", i, widthProblems(card.className, false)]).toEqual([name, "null", i, []]);
      expect([name, v.container.textContent!.includes("PITCH-P3")]).toEqual([name, false]);
      v.unmount();
    }
  });

  // M2 (#239): the row wrapper lays card and quote out with existing flex utilities (flex-wrap so a narrow viewport moves
  // the quote under the card); the quote reuses the already-emitted [overflow-wrap:anywhere] utility so an unbroken pitch
  // wraps in its column, not overflows sideways. No other arbitrary [property:value] utility, inline style or stylesheet
  // rule; the quote renders raw card.pitch, never through t()/an i18n key. Planted controls prove each guard fails.
  test("M2 reveal rows use existing flex utilities with flex-wrap, wrap the quote anywhere and render raw pitch copy (planted controls fail)", async () => {
    const rowProblems = (classes: string): string[] => {
      const tokens = classes.split(/\s+/).filter(Boolean);
      const problems: string[] = [];
      if (!tokens.includes("flex") || !tokens.includes("flex-wrap")) problems.push("missing flex/flex-wrap");
      if (tokens.some((t) => /[[\]]/.test(t))) problems.push("arbitrary utility");
      return problems;
    };
    const quoteProblems = (classes: string): string[] => {
      const tokens = classes.split(/\s+/).filter(Boolean);
      const problems: string[] = [];
      if (!tokens.includes(QUOTE_WRAP)) problems.push("missing wrap utility");
      if (tokens.some((t) => /[[\]]/.test(t) && t !== QUOTE_WRAP)) problems.push("arbitrary utility");
      return problems;
    };
    const v = await render("judging__judge");
    for (const card of revealCards(v)) {
      const row = card.parentElement!;
      expect([row.className, rowProblems(row.className)]).toEqual([row.className, []]);
      expect(row.getAttribute("style")).toBeNull();
      const quote = row.querySelector<HTMLElement>("[data-pitch]");
      if (quote !== null) expect([quote.className, quoteProblems(quote.className)]).toEqual([quote.className, []]);
    }
    expect(rowProblems("flex flex-col")).toContain("missing flex/flex-wrap");
    expect(rowProblems("flex flex-wrap w-[137px]")).toContain("arbitrary utility");
    expect(quoteProblems("w-36 grow text-sm text-muted")).toContain("missing wrap utility");
    expect(quoteProblems("w-36 grow [overflow-wrap:anywhere] w-[137px]")).toContain("arbitrary utility");
    const quoteStyleProblems = (css: string): string[] => {
      const problems: string[] = [];
      if (/\[data-pitch\]|(?:^|[\s,}])q(?:::?[a-z-]+)?\s*[,{]|(?:^|[\s,}])em(?:::?[a-z-]+)?\s*[,{]/.test(css)) problems.push("quote appears in a stylesheet rule");
      if ([...css.matchAll(/content:\s*([^;]+);/g)].some((m) => m[1]!.trim() !== '""')) problems.push("non-empty content rule");
      return problems;
    };
    expect(quoteStyleProblems(readFileSync(new URL("../styles/index.css", import.meta.url), "utf8"))).toEqual([]);
    expect(quoteStyleProblems('[data-pitch]::before { content: "“"; }')).toContain("quote appears in a stylesheet rule");
    expect(quoteStyleProblems('q em::after { content: "”"; }')).toContain("non-empty content rule");
    const quoteSourceProblems = (source: string): string[] => {
      const problems: string[] = [];
      const quotes = [...source.matchAll(/<q\b[^>]*>[\s\S]*?<\/q>/g)].map((m) => m[0]);
      if (quotes.length !== 1) problems.push("expected one pitch quote");
      for (const quote of quotes) {
        if (!quote.includes(QUOTE_WRAP)) problems.push("quote lacks wrap utility");
        if (!/<em>\{pitch\}<\/em>/.test(quote)) problems.push("quote does not render raw pitch");
        if (/\bt\(/.test(quote)) problems.push("quote uses i18n t()");
      }
      return problems;
    };
    expect(quoteSourceProblems('<q className="w-36 grow text-sm text-muted [overflow-wrap:anywhere]"><em>{pitch}</em></q>')).toEqual([]);
    expect(quoteSourceProblems('<q className="w-36 grow text-sm text-muted"><em>{pitch}</em></q>')).toContain("quote lacks wrap utility");
    expect(quoteSourceProblems('<q className="w-36 grow text-sm text-muted [overflow-wrap:anywhere]"><em>{t("round.pitchQuote", { pitch })}</em></q>')).toContain("quote uses i18n t()");
    const files = ["JudgeReveal.tsx", "JudgingWait.tsx"];
    for (const file of files) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect([file, /<style\b|style=\{/.test(source)]).toEqual([file, false]);
      expect([file, source.includes("flex-wrap")]).toEqual([file, true]);
      expect([file, quoteSourceProblems(source)]).toEqual([file, []]);
    }
  });

  test("V9 the reveal is a roving radio group: one tab stop; an arrow moves focus only; the pick survives a remote view", async () => {
    const v = await render("judging__judge");
    const radios = () => v.getAllByRole("radio") as HTMLButtonElement[];
    const stops = () => radios().filter((r) => r.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    expect(radios()[0]!.tabIndex).toBe(0);
    radios()[0]!.focus();
    await act(async () => void fireEvent.keyDown(radios()[0]!, { key: "ArrowDown" }));
    expect(document.activeElement).toBe(radios()[1]!);
    // Focus moved; the tab stop and the selection did not, and no command was sent.
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toBe(radios()[0]);
    expect(v.sent()).toEqual([]);
    await act(async () => radios()[1]!.click());
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toBe(radios()[1]);
    // A remote view (seats reordered) keeps the selection, one tab stop and reveal order.
    const view = live("judging__judge");
    await v.push({ ...parsed("judging__judge"), version: 10, view: { ...view, version: 10, players: [...view.players].reverse() } } as ViewDocLoose);
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toBe(radios()[1]);
    expect(revealIds(v)).toEqual(view.round!.reveal!.map((c) => c.submissionId));
  });

  test("V8 no judging fixture puts an author on a card: judge, non-judge, host and spectator", async () => {
    for (const name of ["judging__judge", "judging__player-submitter", "judging__host", "judging__spectator"]) {
      const v = await render(name);
      const view = live(name);
      const people = view.players.flatMap((p) => [p.name, p.id]);
      const shown = [...v.container.querySelectorAll<HTMLElement>("[data-card], [data-pool-card]")];
      expect([name, shown.length > 0]).toEqual([name, true]);
      for (const card of shown) for (const who of people) expect([name, who, card.outerHTML.includes(who)]).toEqual([name, who, false]);
      v.unmount();
    }
  });

  test("the judge confirms one pick; the bar prompts and then names the selected card", async () => {
    const v = await render("judging__judge");
    const prompt = v.getByRole("button", { name: "Pick a winner" });
    expect((prompt as HTMLButtonElement).disabled).toBe(true);
    await act(async () => v.getAllByRole("radio")[1]!.click());
    const button = v.getByRole("button", { name: 'Pick "card c_000000005q" as the winner' });
    // #198 slice-gate fix: the confirm label wraps a long single-word card name inside the sticky bar on mobile.
    expect(button.className).toContain("[overflow-wrap:anywhere]");
    await act(async () => button.click());
    expect(v.sent()).toEqual([["pickWinner", { submissionId: "c_000000005q" }]]);
    // #115 cross-step review: the sticky bar keeps its sending status.
    const bar = v.container.querySelector("[data-confirm-bar]")!;
    expect(bar.querySelector("[role='status']")).not.toBeNull();
    expect(bar.querySelectorAll("button")).toHaveLength(1);
  });

  test("a withdrawn selected card is cleared with the neutral toast, the prompt returns and nothing is resent", async () => {
    const name = "judging__judge";
    const v = await render(name);
    await act(async () => v.getAllByRole("radio")[1]!.click());
    expect(v.getByRole("button", { name: 'Pick "card c_000000005q" as the winner' })).toBeDefined();
    const view = live(name) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const shrunk = { ...view, version: 10, round: { ...view.round!, reveal: view.round!.reveal!.filter((c) => c.submissionId !== "c_000000005q") } };
    await v.push({ ...parsed(name), version: 10, view: shrunk } as ViewDocLoose);
    expect(v.getAllByRole("status").map((el) => el.textContent).join(" ")).toContain("A card was withdrawn");
    expect(v.container.textContent).not.toContain("The round changed while you were choosing");
    expect(v.queryByRole("radio", { checked: true })).toBeNull();
    expect(v.getByRole("button", { name: "Pick a winner" })).toBeDefined();
    expect(v.sent()).toEqual([]);
  });

  test("a non-judge sees the same order read-only; Yours is only their own card and only when they played", async () => {
    const submitter = await render("judging__player-submitter");
    expect(screen(submitter)).toBe("judgingWait");
    expect(revealIds(submitter)).toEqual(live("judging__player-submitter").round!.reveal!.map((c) => c.submissionId));
    expect(submitter.queryAllByRole("radio")).toHaveLength(0);
    // #236 C3: read-only cards carry no checkbox-like mark and no selection state.
    expect(submitter.container.querySelectorAll("[data-card] button, [data-card][aria-checked], [data-card] [aria-checked], [data-card] [data-glyph]")).toHaveLength(0);
    expect(cards(submitter).some((c) => /[■●✓]/.test(c.textContent ?? ""))).toBe(false);
    expect(submitter.getByRole("group", { name: "3 cards in. Pick your favorite." })).toBeDefined();
    const own = cards(submitter).filter((c) => c.textContent?.includes("Yours"));
    expect(own.map((c) => c.getAttribute("data-submission-id"))).toEqual(["c_000000008i"]);
    expect(submitter.container.textContent).not.toContain("Judge:");
    submitter.unmount();

    const spectator = await render("judging__player-non-submitter");
    expect(cards(spectator).filter((c) => c.textContent?.includes("Yours"))).toHaveLength(0);
    expect(spectator.container.textContent).not.toContain("Judge:");
    spectator.unmount();

    // A judge id missing from `players[]` still renders the screen, with no "Waiting on (blank)" line.
    const missing = await render("judging__player-submitter");
    const view = live("judging__player-submitter") as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const orphan = { ...view, version: 10, round: { ...view.round!, judgeId: "p_aaaaaaaz" } };
    await missing.push({ ...parsed("judging__player-submitter"), version: 10, view: orphan } as ViewDocLoose);
    expect(screen(missing)).toBe("judgingWait");
    expect(missing.container.textContent).not.toContain("Waiting on");
  });
});

describe("the read-only Board (R8, LLD 7 sections 7.1, 7.2)", () => {
  const boardFixtures = ["lobby__spectator", "writing__spectator", "submitting__spectator", "submitting__unseatedHost", "judging__spectator", "judging__unseatedHost", "paused__spectator", "paused__unseatedHost", "finished__spectator"];

  for (const name of boardFixtures) {
    test(`${name} is read-only, with the scores on the plates and no list`, async () => {
      const v = await render(name, name.startsWith("finished") ? 0 : 99);
      expect(screen(v)).toBe("board");
      expect(v.getByRole("heading", { name: "Spectating" })).toBeDefined();
      expect(v.queryAllByRole("radio")).toHaveLength(0);
      expect(v.container.querySelector("[data-submission-id]")).toBeNull();
      expect(v.queryByRole("button", { name: /vote/i })).toBeNull();
      // H1: an unseated host is still the host and keeps the console link; a spectator never sees it.
      if (name.endsWith("unseatedHost")) expect(v.getByRole("link", { name: "Host console" })).toBeDefined();
      else expect(v.queryByRole("link", { name: "Host console" })).toBeNull();
      expect(v.queryByRole("link", { name: "My seat" })).toBeNull();

      const view = live(name);
      // #209: only the lobby spectator Board shows the read-only chip row; later Board phases show neither chips nor a pack line.
      expect(v.container.querySelectorAll("[data-chips]")).toHaveLength(name === "lobby__spectator" ? 1 : 0);
      // #233 V1: the lobby spectator Board has no standings band; every later Board keeps it.
      expect(v.container.querySelectorAll("[data-standings]")).toHaveLength(name === "lobby__spectator" ? 0 : 1);
      expect(v.container.textContent).not.toContain("Content pack:");
      // #171/#192: the Board header is the strip alone; live plates carry each score, the over result scene its ranked list.
      expect(v.queryByRole("list", { name: "Scores" })).toBeNull();
      if (name.startsWith("finished")) {
        expect(v.container.querySelector("[data-felt]")).toBeNull();
        expect(v.container.querySelector("ol[aria-label='Seats at the table']")).toBeNull();
        const result = v.container.querySelector("[data-result-scene]")!;
        expect(result.getAttribute("data-phase")).toBe("finished");
        expect(result.textContent).toContain("Winner: Name2");
        for (const p of view.players) expect(v.getByRole("list", { name: "Final standings" }).textContent).toContain(p.name);
        expect(v.container.querySelector('main[data-screen="board"]')!.textContent).not.toContain("Winner:");
      } else {
        const seats = v.container.querySelector("ol[aria-label='Seats at the table']")!.textContent!;
        for (const p of view.players) expect(seats).toContain(`Score ${p.score}`);
      }
      if (view.round === null) expect(cards(v)).toHaveLength(0);
      else expect(v.container.textContent).toContain(view.round.green.text);
    });
  }

  test("a lobby spectator sees the read-only chip row instead of a pack line; later phases do not repeat it", async () => {
    const lobby = await render("lobby__spectator");
    expect(screen(lobby)).toBe("board");
    expect(chips(lobby)).toEqual(["Target 8", "Filter on", "Pitch off", "Family pack"]);
    const row = lobby.container.querySelector<HTMLElement>("[data-chips]")!;
    expect(lobby.container.querySelector("[data-pack-chip]")).toBeNull();
    expect(row.querySelectorAll("[data-pack-chip]")).toHaveLength(0);
    expect(row.className).toContain("flex-wrap");
    expect(row.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
    for (const chip of [...row.children] as HTMLElement[]) {
      expect(chip.tagName).toBe("SPAN");
      expect(chip.tabIndex).toBeLessThan(0);
      expect(chip.className).toContain("rounded-full");
      expect(chip.className).toContain("bg-tile");
      expect(chip.className).toContain("text-fg");
    }
    expect(lobby.queryByRole("radio")).toBeNull();
    expect(lobby.queryByRole("checkbox")).toBeNull();
    expect(lobby.queryByText(/Content pack/)).toBeNull();
    expect(lobby.getByRole("heading", { name: "Spectating" })).toBeDefined();
    lobby.unmount();
    const playing = await render("submitting__spectator");
    expect(playing.container.querySelector("[data-chips]")).toBeNull();
    expect(playing.queryByText(/Content pack|Family pack/)).toBeNull();
  });

  test("LC1 a lobby spectator Board pins the exact chip text for every filter, pitch and pack state, from the resolved target, with no control or tab stop", async () => {
    const v = await render("lobby__spectator");
    type LiveV = Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    const packText = (pack: string): string => (pack === "family" ? "Family pack" : pack === "adult" ? "Adult pack" : "Unknown pack");
    let version = 100;
    let n = 0;
    for (const filter of ["on", "off"] as const) {
      for (const pitch of [false, true]) {
        for (const pack of ["family", "adult", "mystery"]) {
          const target = 5 + (n % 6);
          const doc = parsed("lobby__spectator");
          const view = doc.view as LiveV;
          await v.push({
            ...doc,
            version: version++,
            view: {
              ...view,
              version: version - 1,
              target,
              settings: { ...view.settings, targetOverride: target === 10 ? 9 : target + 1, profanity: filter, pack, variants: { ...view.settings.variants, pitch } },
            },
          } as ViewDocLoose);
          expect(screen(v)).toBe("board");
          expect(chips(v)).toEqual([`Target ${target}`, filter === "on" ? "Filter on" : "Filter off", pitch ? "Pitch on" : "Pitch off", packText(pack)]);
          const row = v.container.querySelector<HTMLElement>("[data-chips]")!;
          expect(v.container.querySelector("[data-pack-chip]")).toBeNull();
          expect(row.querySelectorAll("[data-pack-chip]")).toHaveLength(0);
          expect(row.className).toContain("flex-wrap");
          expect(row.className).toContain("gap-2");
          expect(row.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
          for (const chip of [...row.children] as HTMLElement[]) {
            expect(chip.tagName).toBe("SPAN");
            expect(chip.hasAttribute("tabindex")).toBe(false);
            expect(chip.tabIndex).toBeLessThan(0);
            expect(chip.className).toContain("rounded-full");
            expect(chip.className).toContain("bg-tile");
            expect(chip.className).toContain("text-fg");
          }
          expect(v.queryByRole("radio")).toBeNull();
          expect(v.queryByRole("checkbox")).toBeNull();
          expect(v.queryByRole("combobox")).toBeNull();
          expect(v.queryByText(/Content pack/)).toBeNull();
          expect(v.getByRole("heading", { name: "Spectating" })).toBeDefined();
          n++;
        }
      }
    }
  });

  test("a disabled spectator doc shows the unavailable copy, not a skeleton for ever", async () => {
    const fak = fakeSeen();
    const v = await renderGame(<GameBody gameId={G} />, null, { fake: fak });
    await v.push({ ...parsed("lobby__spectator"), view: null } as ViewDocLoose);
    expect(screen(v)).toBe("board");
    expect(v.container.textContent).toContain("Spectating isn't available");
  });
});

describe("Over (R12, LLD 7 sections 4.1, 7.2)", () => {
  test("finished: winner, scores, People's Choice and podium texts from the all-rounds docs; a missing doc omits only that text", async () => {
    const v = await render("finished__player");
    expect(screen(v)).toBe("over");
    const view = live("finished__player");
    expect(v.container.textContent).toContain("Name2");
    expect(v.container.textContent).toContain("3"); // the winner's score
    expect(v.container.textContent).toContain("People's Choice");
    expect(v.container.textContent).toContain("Finished");
    expect(v.queryByRole("link", { name: "History" })).toBeDefined();
    expect(v.getByRole("link", { name: "History" }).getAttribute("href")).toBe(`/g/${G}/history`);
    expect(v.queryByRole("button", { name: /end game|delete/i })).toBeNull();
    expect(v.queryByRole("button", { name: /vote/i })).toBeNull();

    await pushAllRounds(v, [
      roundDoc(1, { plays: [{ playerId: "p_aaaaaaac", cardId: "c_000000005q", text: "Podium one", pitch: null }] }),
      roundDoc(2, { plays: [{ playerId: "p_aaaaaaac", cardId: "c_000000005r", text: "Podium two", pitch: null }] }),
      // round 3 is deliberately absent: its podium row keeps its rank and omits only the text.
    ]);
    expect(v.container.textContent).toContain("Podium one");
    expect(v.container.textContent).toContain("Podium two");
    expect(v.container.querySelectorAll("[data-podium] li")).toHaveLength(view.awards!.podium.length);
    // #192: the result presentation lives in the table scene inside the table box, not inline in Over's main.
    const main = v.container.querySelector('main[data-screen="over"]')!;
    expect(main.querySelector("[data-result-scene]")).toBeNull();
    expect(main.textContent).not.toContain("Winner:");
    const result = v.container.querySelector("[data-result-scene]")!;
    expect(result.textContent).toContain("Winner: Name2");
    expect(v.container.textContent).toContain("3 rounds played");
    // #227: the styled result panels (podium, winning-card label, standings with rounds and bars) sit inside ResultScene.
    expect(result.querySelector("[data-result-podium]")!.getAttribute("aria-hidden")).toBe("true");
    expect(result.querySelector("[data-result-winning]")!.textContent).toContain("Winning card · round 3");
    const standingsPanel = result.querySelector("[data-result-standings]")!;
    expect(standingsPanel.textContent).toContain("3 rounds played");
    expect(standingsPanel.querySelectorAll("[data-result-row] [data-result-bar]")).toHaveLength(view.players.length);
  });

  test("ended says the host ended it and shows ENDED copy in Over and the scene", async () => {
    const v = await render("ended__player");
    expect(screen(v)).toBe("over");
    expect(v.container.querySelector('main[data-screen="over"]')!.textContent).toContain("The host ended this game");
    expect(v.container.textContent).toContain("Ended");
    const result = v.container.querySelector("[data-result-scene]")!;
    expect(result.getAttribute("data-phase")).toBe("ended");
    expect(result.textContent).toContain("The host ended this game");
    expect(result.textContent).not.toContain("Winner:");
    expect(result.querySelector("[data-card], [data-result-card], [data-winner-owner]")).toBeNull();
    expect(result.querySelector("[data-result-winning]")).toBeNull();
    expect([...result.querySelectorAll("[data-result-podium] > [data-result-step]")].map((e) => e.getAttribute("data-result-step"))).toEqual(["silver", "gold", "bronze"]);
    expect(result.querySelectorAll("[data-result-row] [data-result-bar]")).toHaveLength(4);
    expect(v.container.querySelector('main[data-screen="over"]')!.textContent).not.toContain("Winner:");
  });

  // #254 (LLD 7 sections 7.1a, 7.2, 9.2): both terminal Over screens keep a 44 px Home icon link beside History; its
  // accessible name is the aria-label, its svg is decorative, and activating it returns to `/` in the SPA router.
  test("finished and ended Over keep a 44 px Home icon link to / beside History", async () => {
    for (const name of ["finished__player", "ended__player"] as const) {
      const v = await render(name);
      expect(screen(v)).toBe("over");
      const main = v.container.querySelector('main[data-screen="over"]')!;
      const links = v.getAllByRole("link", { name: "Home" });
      expect([name, links.length]).toEqual([name, 1]);
      const home = links[0]!;
      expect([name, home.getAttribute("href")]).toEqual([name, "/"]);
      expect([name, home.hasAttribute("data-over-home"), main.contains(home), home.textContent]).toEqual([name, true, true, ""]);
      expect(home.getAttribute("class")?.split(/\s+/), name).toContain("size-11");
      const svg = home.querySelector("svg")!;
      expect([name, svg.getAttribute("aria-hidden"), svg.querySelector("path") !== null]).toEqual([name, "true", true]);
      expect([name, v.container.querySelector("[data-result-scene]")!.contains(home)]).toEqual([name, false]);
      const history = v.getByRole("link", { name: "History" });
      expect([name, history.getAttribute("href"), main.contains(history)]).toEqual([name, `/g/${G}/history`, true]);
      // Planted missing accessible name: the same role query must fail, then restoring the label turns it green.
      home.removeAttribute("aria-label");
      expect([name, v.queryByRole("link", { name: "Home" })]).toEqual([name, null]);
      home.setAttribute("aria-label", "Home");
      expect(v.getAllByRole("link", { name: "Home" })).toHaveLength(1);
      await act(async () => void fireEvent.click(home));
      expect([name, v.at()]).toEqual([name, "/"]);
      v.unmount();
    }
  });

  // #192: Over keeps h1/h2 and the ended body, links and awards, with no inline ResultPanel or Dismiss button; the last
  // round's bar card pair and owner come from rounds/{resolved} inside the result scene.
  test("the result for the last resolved round is in the scene (cards and owner), with no Over inline result or Dismiss", async () => {
    const v = await render("finished__player", 0);
    await pushRound(v, roundDoc(3));
    const main = v.container.querySelector('main[data-screen="over"]')!;
    expect(main.querySelector("[data-result]")).toBeNull();
    expect(v.container.querySelector("[data-result]")).toBeNull();
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(v.container.querySelector("details")).toBeNull();
    expect(v.container.textContent).not.toContain("Also played");
    const result = v.container.querySelector("[data-result-scene]")!;
    const winning = result.querySelector<HTMLElement>("[data-result-winning]")!;
    expect(winning.textContent).toContain("Winning card · round 3");
    const card = result.querySelector<HTMLElement>("[data-result-card='c_0000000w03']")!;
    expect(card.textContent).toContain("Winning 3");
    const greenCard = result.querySelector<HTMLElement>("[data-card][data-kind='green']")!;
    expect(greenCard.textContent).toContain("Green 3");
    for (const el of [card, greenCard]) {
      expect(el.className).toMatch(/bg-card-(red|green)/);
      expect(el.className).toContain("[overflow-wrap:anywhere]");
      expect(el.className).not.toContain("min-h-[88px]");
    }
    expect(result.querySelector("[data-winner-owner]")!.textContent).toContain("Name2");
    expect(v.container.textContent).toContain("History");
    expect(v.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe(`/g/${G}/me`);
  });
});

// #129 W1, W2, W4, W5 (LLD 7 section 7.2): the paused screens say why, what happens next and, for the host, where to end it.
// #172: the aggregate "N of M have played" block and the three wait hints are gone; the seats carry who has played, who is
// waiting and who is judging (LLD 7 sections 7.1a and 9.2). The pause reasons (#129) are not progress and stay.
describe("no aggregate progress, seats carry the status (#172)", () => {
  const FIXTURES: [string, string][] = [
    ["submitting__player-unsubmitted", "hand"], ["submitting__player-submitted", "submitted"], ["submitting__judge", "judgeWait"],
    ["judging__judge", "judgeReveal"], ["judging__player-submitter", "judgingWait"], ["submitting__player-sitting-out", "sitOut"],
    ["paused__judge", "paused"], ["submitting__spectator", "board"],
  ];
  const GONE = [/\d+ of \d+ have played/, /Played:/, /Waiting:/, /Waiting for \d+ more(?! players?)/, /Waiting on .* to pick a winner/, /Waiting on the judge/, /You're judging/];

  for (const [name, expected] of FIXTURES) {
    test(`${name} renders no progress block or wait hint, no empty region, one h1`, async () => {
      const v = await render(name);
      expect([name, screen(v)]).toEqual([name, expected]);
      const text = v.container.textContent!;
      for (const gone of GONE) expect([name, String(gone), gone.test(text)]).toEqual([name, String(gone), false]);
      for (const el of v.container.querySelectorAll("section, [role]:not([role='radio'])")) expect([name, el.tagName, (el.textContent ?? "").trim() !== "" || el.querySelector("[data-card],svg,img") !== null]).toEqual([name, el.tagName, true]);
      for (const h of v.container.querySelectorAll("h1, h2, h3")) expect((h.textContent ?? "").trim()).not.toBe("");
      expect(v.container.querySelectorAll("h1")).toHaveLength(1);
    });

    test(`${name}: the seat list still says who played, who is waiting and who judges`, async () => {
      const v = await render(name);
      const view = live(name);
      const list = v.container.querySelector("ol[aria-label='Seats at the table']")!;
      const judging = view.round!.phase === "JUDGING";
      for (const p of view.players.filter((q) => q.status === "active")) {
        const seat = list.querySelector(`[data-seat-id='${p.id}']`)!.textContent!;
        if (p.id === view.round!.judgeId) expect([name, p.id, seat]).toEqual([name, p.id, expect.stringContaining("Judge")]);
        // A sitting-out viewer's own seat reads "Dealt in next round" (#165); a seat with live talk shows it (#168);
        // every other seat keeps the #172 status.
        const you = view.audience === "player" ? view.you : null;
        const sittingOut = you?.turn === "sit_out" && p.id === you.playerId;
        const status = p.talk ?? (sittingOut ? "Dealt in next round" : p.id === view.round!.judgeId ? "Judging" : judging ? "Waiting" : view.round!.submittedBy.includes(p.id) ? "Played" : "Choosing");
        expect([name, p.id, seat]).toEqual([name, p.id, expect.stringContaining(status)]);
      }
    });
  }

  test("both densities are covered: five seats full, six compact", async () => {
    for (const [name, density] of [["submitting__player-unsubmitted", "full"], ["judging__judge", "compact"]] as const) {
      const v = await render(name);
      const seats = [...v.container.querySelectorAll("ol[aria-label='Seats at the table'] [data-seat]")];
      expect([name, seats.length > 0, seats.every((s) => (s.getAttribute("data-density") ?? "full") === density)]).toEqual([name, true, true]);
      v.unmount();
    }
  });
});

// #205 ruling B (LLD 7 section 7.1a): on the table screens the accessible green copy is one compact line, "Green: {text}", in
// the screen's reading order (after the judge line, before the hand or the plays), in full contrast, never clamped. The felt's
// mini card stays decorative; ResultScene keeps its green Card (C5: "the result for the last resolved round is in the scene" in Over).
describe("the green line (#205 C1, C2)", () => {
  const FIXTURES: [string, string][] = [
    ["submitting__player-unsubmitted", "hand"], ["submitting__player-submitted", "submitted"], ["submitting__judge", "judgeWait"],
    ["judging__judge", "judgeReveal"], ["judging__player-submitter", "judgingWait"], ["submitting__player-sitting-out", "sitOut"],
    ["paused__judge", "paused"], ["submitting__spectator", "board"],
  ];
  const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

  for (const [name, expected] of FIXTURES) {
    test(`C1 ${name}: one <p data-green-line> reading "Green: {text}", whole, full contrast, with no card banner`, async () => {
      const v = await render(name);
      expect([name, screen(v)]).toEqual([name, expected]);
      const main = v.container.querySelector("[data-screen]")!;
      const lines = [...main.querySelectorAll<HTMLElement>("[data-green-line]")];
      expect([name, lines.length]).toEqual([name, 1]);
      const line = lines[0]!;
      expect(line.tagName).toBe("P");
      expect(line.textContent).toBe(`Green: ${live(name).round!.green.text}`);
      expect(line.querySelector("[data-card]")).toBeNull();
      const classes = [line, ...line.querySelectorAll("*")].map((el) => el.getAttribute("class") ?? "").join(" ");
      for (const banned of ["truncate", "line-clamp", "text-ellipsis", "text-muted", "whitespace-nowrap"]) expect([name, banned, classes.includes(banned)]).toEqual([name, banned, false]);
      expect([name, main.querySelectorAll("section[aria-label='Green card']").length]).toEqual([name, 0]);
      expect([name, main.querySelectorAll("[data-card][data-kind='green']").length]).toEqual([name, 0]);
      expect([name, v.container.querySelectorAll("[data-screen] [data-card] [data-green-line], [data-green-line] [data-card]").length]).toEqual([name, 0]);
    });

    test(`C2 ${name}: the line follows the judge line and precedes the hand or the plays`, async () => {
      const v = await render(name);
      const main = v.container.querySelector("[data-screen]")!;
      const line = main.querySelector("[data-green-line]");
      expect([name, line !== null]).toEqual([name, true]);
      const judge = main.querySelector("[data-judge]");
      if (judge !== null) expect([name, "after judge", Boolean(judge.compareDocumentPosition(line!) & FOLLOWING)]).toEqual([name, "after judge", true]);
      const next = main.querySelector("[role='radiogroup'], [data-submission-id]");
      if (expected === "hand" || expected === "judgeReveal" || expected === "judgingWait") expect([name, "has plays or hand", next !== null]).toEqual([name, "has plays or hand", true]);
      if (next !== null) expect([name, "before plays", Boolean(line!.compareDocumentPosition(next) & FOLLOWING)]).toEqual([name, "before plays", true]);
    });
  }

  test("C1 the line renders nothing without a round", async () => {
    const v = await render("lobby__spectator");
    expect(v.container.querySelector("[data-green-line]")).toBeNull();
  });
});

describe("why the game is paused (#129)", () => {
  type LivePlayerView = Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
  const bump = (name: string, edit: (v: LivePlayerView) => LivePlayerView): ViewDocLoose => {
    const doc = parsed(name);
    return { ...doc, version: doc.version + 1, view: { ...edit(doc.view as LivePlayerView), version: doc.version + 1 } } as ViewDocLoose;
  };

  test("W1 Paused gives the reason, what happens next, Share and Me", async () => {
    expect(live("paused__judge").pause).toEqual({ cause: "too_few_active", needed: 1 });
    const v = await render("paused__judge");
    expect(screen(v)).toBe("paused");
    expect(v.getByText("Waiting for 1 more player")).toBeDefined();
    expect(v.getByText("The game picks up again once enough players have joined and finished writing. The host can also end it.")).toBeDefined();
    expect(v.getByRole("button", { name: "Share invite" })).toBeDefined();
    expect(v.queryByRole("button", { name: /^Share$/ })).toBeNull();
    expect(v.getByRole("link", { name: "My seat" })).toBeDefined();
    await v.push(bump("paused__judge", (view) => ({ ...view, pause: { cause: "too_few_active", needed: 2 } })));
    expect(v.getByText("Waiting for 2 more players")).toBeDefined();
    expect(v.queryByText("Waiting for 1 more player")).toBeNull();
  });

  const writer = (view: LivePlayerView, name: string, n: number) => ({ ...view.players[0]!, id: `p_aaaaaaa${n}`, name, joinOrder: 9 + n, status: "writing", isHost: false, score: 0, cardsLeft: { red: 3, green: 0 }, departure: null });

  test("W1 Paused names a late joiner who is still writing, from players[].status", async () => {
    const v = await render("paused__judge");
    expect(v.container.textContent).not.toContain("is still writing");
    expect(v.container.textContent).not.toContain("to finish writing");
    // Two more needed, one writer: the count stays and the writer is named.
    await v.push(bump("paused__judge", (view) => ({ ...view, pause: { cause: "too_few_active", needed: 2 }, players: [...view.players, writer(view, "Sam", 2)] })));
    expect(v.getByText("Waiting for 2 more players")).toBeDefined();
    expect(v.getByText("Sam is still writing")).toBeDefined();
  });

  // Review 4867772748: when the seats still writing cover `needed`, the table waits for them, not for someone new.
  test("W1 when the writers cover needed, Paused waits for them by name instead of a count", async () => {
    const v = await render("paused__judge");
    await v.push(bump("paused__judge", (view) => ({ ...view, players: [...view.players, writer(view, "Sam", 2)] })));
    expect(v.getByText("Waiting for Sam to finish writing")).toBeDefined();
    expect(v.queryByText("Waiting for 1 more player")).toBeNull();
    expect(v.queryByText("Sam is still writing")).toBeNull();
    await v.push({ ...bump("paused__judge", (view) => ({ ...view, pause: { cause: "too_few_active", needed: 2 }, players: [...view.players, writer(view, "Sam", 2), writer(view, "Kim", 3)] })), version: 99 } as ViewDocLoose);
    expect(v.getByText("Waiting for Sam and Kim to finish writing")).toBeDefined();
    expect(v.queryByText(/more player/)).toBeNull();
  });

  test("W2 the host's Paused screen links to the host console to end the game, with no End game button; a non-host has no link", async () => {
    const host = await render("paused__host");
    const link = host.getByRole("link", { name: "End the game from the host console" });
    expect(link.getAttribute("href")).toBe(`/g/${G}/host`);
    expect(host.queryByRole("button", { name: /end game/i })).toBeNull();
    host.unmount();
    const player = await render("paused__judge");
    expect(player.queryByRole("link", { name: "End the game from the host console" })).toBeNull();
  });

  test("W4 the spectator Board gives the reason; an unpaused Board does not", async () => {
    // The unseated host's seat has left too (unseatHost), so one active player remains and two more are needed.
    for (const [name, line] of [["paused__spectator", "Waiting for 1 more player"], ["paused__unseatedHost", "Waiting for 2 more players"], ["paused__no-judge-spectator", "Waiting for 1 more player"]] as const) {
      const v = await render(name);
      expect([name, screen(v)]).toEqual([name, "board"]);
      expect([name, v.queryByText(line) !== null]).toEqual([name, true]);
      v.unmount();
    }
    const playing = await render("submitting__spectator");
    expect(playing.queryByText(/more player/)).toBeNull();
    playing.unmount();
    // Review 4867772643: a WRITING pause on the Board never tells a spectator or the unseated host to keep writing.
    for (const name of ["writing__spectator", "writing__unseatedHost"]) {
      const w = await render(name);
      const doc = parsed(name);
      const view = doc.view as Extract<GameViewLoose, { kind: "live" }>;
      await w.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, paused: true, pause: { cause: "too_few_seated", needed: 1 } } } as ViewDocLoose);
      expect([name, screen(w)]).toEqual([name, "board"]);
      expect(w.getByText("Waiting for 1 more player")).toBeDefined();
      expect(w.getByText("Play starts once enough players have joined and everyone has finished writing. The host can also end it.")).toBeDefined();
      expect(w.container.textContent).not.toContain("keep writing");
      w.unmount();
    }
    const again = await render("submitting__spectator");
    expect(again.queryByText(/more player/)).toBeNull();
    expect(again.queryByText("Game paused")).toBeNull();
  });

  test("W5 no catalogue string says a third player; the paused copy carries no player id", async () => {
    const { en } = await import("../i18n/en");
    const { LAZY_COPY } = await import("../i18n/lazyCopy");
    expect(Object.entries({ ...en, ...LAZY_COPY }).filter(([, text]) => /third player/i.test(text))).toEqual([]);
    expect(LAZY_COPY["round.paused"]).toBe("Game paused");
    expect(en["reject.paused"]).toBe("The game is paused until more players join.");
    const v = await render("paused__host");
    for (const p of live("paused__host").players) expect(v.container.querySelector("main")!.textContent).not.toContain(p.id);
  });
});

// PA1 (#208): the pause reason is a tinted banner on Paused, Write, Ready and Board: a decorative aria-hidden pause glyph,
// the #129 reason lines in order with the first bold, no live region, and on Paused only a "Share invite" action inside
// the banner when the count line is rendered (not onlyYou/covered), opening the existing lazy ShareSheet.
describe("the pause banner (#208 PA1)", () => {
  type LivePlayerView = Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
  const bump = (name: string, edit: (v: LivePlayerView) => LivePlayerView): ViewDocLoose => {
    const doc = parsed(name);
    return { ...doc, version: doc.version + 1, view: { ...edit(doc.view as LivePlayerView), version: doc.version + 1 } } as ViewDocLoose;
  };
  const writer = (view: LivePlayerView, name: string, n: number) => ({
    ...view.players[0]!, id: `p_aaaaaaa${n}`, name, joinOrder: 9 + n, status: "writing", isHost: false, score: 0,
    cardsLeft: { red: 3, green: 0 }, departure: null,
  });
  const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING
  const click = (el: Element) => act(async () => {
    fireEvent.click(el);
    await flush();
  });

  test("PA1-V1/V2 Paused: tinted banner below Game paused, bold first line, aria-hidden glyph, reading order, only Share invite opening ShareSheet", async () => {
    // Paused opens the game route's existing lazy GameSheets share sheet (Game.tsx mounts it beside the body).
    const v = await renderGame(<><GameBody gameId={G} /><GameSheets gameId={G} /></>, "paused__judge", { fake: fakeSeen() });
    await v.settle();
    expect(screen(v)).toBe("paused");
    const main = v.container.querySelector('[data-screen="paused"]')!;
    // #228: "Game paused" is the header bar's subtitle, above the banner; the screen repeats nothing.
    const pausedLine = v.container.querySelector<HTMLElement>("[data-scene-bar] [data-scene-subtitle]")!;
    expect(pausedLine.textContent).toBe("Game paused");
    expect([...main.querySelectorAll("p")].some((p) => p.textContent === "Game paused")).toBe(false);
    expect(pausedLine.closest("[data-pause-banner]")).toBeNull();
    const banner = main.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(banner).not.toBeNull();
    expect(Boolean(pausedLine.compareDocumentPosition(banner) & FOLLOWING)).toBe(true);
    expect(banner.className).toContain("bg-tile");
    expect(banner.className).toContain("border-muted");
    const glyph = banner.querySelector<SVGElement>("[data-pause-glyph]")!;
    expect(glyph.tagName.toLowerCase()).toBe("svg");
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    expect(glyph.getAttribute("focusable")).toBe("false");
    expect(glyph.getAttribute("tabindex")).toBeNull();
    expect(glyph.textContent).toBe("");
    expect(glyph.getAttribute("class")).toContain("text-danger");
    expect(banner.matches("[aria-live], [role='status'], [role='alert'], [role='log']")).toBe(false);
    expect(banner.querySelector("[aria-live], [role='status'], [role='alert'], [role='log']")).toBeNull();
    const lines = [...banner.querySelectorAll("p")];
    expect(lines.map((p) => p.textContent)).toEqual([
      "Waiting for 1 more player",
      "The game picks up again once enough players have joined and finished writing. The host can also end it.",
    ]);
    expect(lines[0]!.firstElementChild?.tagName).toBe("STRONG");
    expect(lines[0]!.querySelector("strong")!.textContent).toBe("Waiting for 1 more player");
    expect(lines[0]!.textContent).toBe("Waiting for 1 more player");
    const shares = v.queryAllByRole("button", { name: /share/i });
    expect(shares).toHaveLength(1);
    const share = shares[0]!;
    expect(share.textContent).toBe("Share invite");
    expect(share.closest("[data-pause-banner]")).toBe(banner);
    expect(lines[1]!.compareDocumentPosition(share) & FOLLOWING).toBeTruthy();
    // The header Share is gone: the banner action is the only share control on Paused.
    expect(v.container.querySelector("[data-scene-bar]")!.querySelectorAll("button")).toHaveLength(0);
    expect([...main.querySelectorAll<HTMLElement>("button")].filter((b) => /share/i.test(b.textContent ?? ""))).toEqual([share]);
    await click(share);
    await v.settle();
    const dialog = v.getByRole("dialog", { name: "Your game is ready" });
    expect(dialog.textContent).toContain("BCDF");
    expect(dialog.textContent).toContain(`https://dc.test/g/${G}`);
    const close = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Open the lobby")!;
    expect(close).toBeDefined();
    await click(close);
    expect(v.queryByRole("dialog")).toBeNull();
  });

  test("PA1-V2 Share invite only with the count line: present beside a listed writer, absent for covered and onlyYou", async () => {
    const listed = await render("paused__judge");
    await listed.push(bump("paused__judge", (view) => ({ ...view, pause: { cause: "too_few_active", needed: 2 }, players: [...view.players, writer(view, "Sam", 2)] })));
    expect(listed.getByText("Waiting for 2 more players")).toBeDefined();
    expect(listed.getByText("Sam is still writing")).toBeDefined();
    expect(listed.getByRole("button", { name: "Share invite" })).toBeDefined();
    listed.unmount();

    const covered = await render("paused__judge");
    await covered.push(bump("paused__judge", (view) => ({ ...view, pause: { cause: "too_few_active", needed: 1 }, players: [...view.players, writer(view, "Sam", 2)] })));
    const coveredBanner = covered.container.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(coveredBanner.textContent).toContain("Waiting for Sam to finish writing");
    expect(coveredBanner.querySelector("strong")!.textContent).toBe("Waiting for Sam to finish writing");
    expect(coveredBanner.textContent).not.toContain("more player");
    expect(covered.queryByRole("button", { name: /share/i })).toBeNull();
    expect(covered.container.textContent).not.toContain("Share invite");
    covered.unmount();

    const only = await render("paused__judge");
    await only.push(bump("paused__judge", (view) => ({
      ...view, pause: { cause: "too_few_active", needed: 1 },
      players: view.players.map((p) => (p.id === view.you.playerId ? { ...p, status: "writing" as const } : p)),
    })));
    const onlyBanner = only.container.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(onlyBanner.textContent).toContain("Waiting for you to finish writing");
    expect(onlyBanner.querySelector("strong")!.textContent).toBe("Waiting for you to finish writing");
    expect(only.queryByRole("button", { name: /share/i })).toBeNull();
    only.unmount();
  });

  test("PA1-V1/V2 banner on Write, Ready and Board has no Share invite and no live region; null pause renders nothing", async () => {
    const write = await render("writing__player-writer");
    await write.push(bump("writing__player-writer", (view) => ({
      ...view, paused: true, pause: { cause: "too_few_seated", needed: 1 },
      you: { ...view.you, writeTarget: { red: 10, green: 0 }, cardsLeft: { red: 10, green: 0 } },
    })));
    expect(screen(write)).toBe("write");
    const wb = write.container.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(wb).not.toBeNull();
    expect(wb.className).toContain("bg-tile");
    expect(wb.className).toContain("border-muted");
    expect(wb.querySelector("strong")!.textContent).toBe("Waiting for 1 more player");
    expect(wb.querySelector("[data-pause-glyph]")!.getAttribute("aria-hidden")).toBe("true");
    expect(wb.matches("[aria-live], [role='status'], [role='alert'], [role='log']")).toBe(false);
    expect(write.queryByRole("button", { name: /share/i })).toBeNull();
    write.unmount();

    const ready = await render("writing__player-finished");
    await ready.push(bump("writing__player-finished", (view) => ({ ...view, paused: true, pause: { cause: "too_few_seated", needed: 2 } })));
    expect(screen(ready)).toBe("ready");
    const rb = ready.container.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(rb).not.toBeNull();
    expect(rb.querySelector("strong")!.textContent).toBe("Waiting for 2 more players");
    expect(rb.textContent).not.toContain("keep writing");
    expect(ready.queryByRole("button", { name: /share/i })).toBeNull();
    ready.unmount();

    const board = await render("submitting__spectator");
    await board.push(bump("submitting__spectator", (view) => ({ ...view, paused: true, pause: { cause: "too_few_active", needed: 1 } })));
    expect(screen(board)).toBe("board");
    const bb = board.container.querySelector<HTMLElement>("[data-pause-banner]")!;
    expect(bb).not.toBeNull();
    expect(bb.querySelector("strong")!.textContent).toBe("Waiting for 1 more player");
    expect(bb.matches("[aria-live], [role='status'], [role='alert'], [role='log']")).toBe(false);
    expect(board.queryByRole("button", { name: /share/i })).toBeNull();
    board.unmount();

    const none = renderUi(<PauseReason view={tableViewOf({ n: 3, phase: "PLAYING", roundPhase: "SUBMITTING" }) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>} writer={false} />);
    expect(none.container.querySelector("[data-pause-banner]")).toBeNull();
    expect(none.container.innerHTML).toBe("");
    none.unmount();
  });
});

// V2 (#165; LLD 7 section 7.2, #129): every pause reason variant, from `pause` and players' public status alone.
describe("the pause reason line at every variant (V2)", () => {
  const paused = (o: Parameters<typeof tableViewOf>[0], writer = false) => {
    const { container } = renderUi(<PauseReason view={tableViewOf({ ...o, paused: true }) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>} writer={writer} />);
    return container.textContent!;
  };
  const ACTIVE = "The game picks up again once enough players have joined and finished writing. The host can also end it.";
  const SEATED = "You can keep writing. Play starts once enough players have joined and everyone has finished. The host can also end it.";
  const WATCH = "Play starts once enough players have joined and everyone has finished writing. The host can also end it.";

  test("too_few_active: one and n more players, each with the active resume line", () => {
    const one = paused({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" });
    expect(one).toContain("Waiting for 1 more player");
    expect(one).toContain(ACTIVE);
    const many = paused({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", pause: { cause: "too_few_active", needed: 3 } });
    expect(many).toContain("Waiting for 3 more players");
    expect(many).toContain(ACTIVE);
  });

  test("too_few_seated: the writer keeps writing, the watcher gets the seat-neutral line", () => {
    const o = { n: 4, phase: "WRITING", pause: { cause: "too_few_seated", needed: 1 } } as const;
    expect(paused(o, true)).toContain(SEATED);
    expect(paused(o, false)).toContain(WATCH);
    expect(paused(o, false)).not.toContain("keep writing");
  });

  test("only you writing is named as you; covered writers are named; otherwise each is listed after the count", () => {
    const onlyYou = paused({ n: 3, phase: "PLAYING", lateJoiner: true, viewerIndex: 2, pause: { cause: "too_few_active", needed: 1 } });
    expect(onlyYou).toContain("Waiting for you to finish writing");
    const covered = paused({ n: 5, phase: "PLAYING", writers: [1, 3], viewerIndex: 2, pause: { cause: "too_few_active", needed: 2 } });
    expect(covered).toContain("Waiting for Name1 and Name3 to finish writing");
    expect(covered).not.toContain("more player");
    const listed = paused({ n: 5, phase: "PLAYING", writers: [1], viewerIndex: 2, pause: { cause: "too_few_active", needed: 3 } });
    expect(listed).toContain("Waiting for 3 more players");
    expect(listed).toContain("Name1 is still writing");
  });

  test("PA1-V1 every pause variant is the same tinted banner with a bold first reason line and aria-hidden glyph", () => {
    const cases: [Parameters<typeof tableViewOf>[0], boolean][] = [
      [{ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" }, false],
      [{ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", pause: { cause: "too_few_active", needed: 3 } }, false],
      [{ n: 4, phase: "WRITING", pause: { cause: "too_few_seated", needed: 1 } }, true],
      [{ n: 4, phase: "WRITING", pause: { cause: "too_few_seated", needed: 1 } }, false],
      [{ n: 3, phase: "PLAYING", lateJoiner: true, viewerIndex: 2, pause: { cause: "too_few_active", needed: 1 } }, false],
      [{ n: 5, phase: "PLAYING", writers: [1, 3], viewerIndex: 2, pause: { cause: "too_few_active", needed: 2 } }, false],
      [{ n: 5, phase: "PLAYING", writers: [1], viewerIndex: 2, pause: { cause: "too_few_active", needed: 3 } }, false],
    ];
    for (const [o, writer] of cases) {
      const { container, unmount } = renderUi(<PauseReason view={tableViewOf({ ...o, paused: true }) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>} writer={writer} />);
      const banner = container.querySelector<HTMLElement>("[data-pause-banner]")!;
      expect(banner).not.toBeNull();
      expect(banner.className).toContain("bg-tile");
      expect(banner.className).toContain("border-muted");
      expect(banner.querySelector("[data-pause-glyph]")!.getAttribute("aria-hidden")).toBe("true");
      expect(banner.querySelector("p")!.firstElementChild?.tagName).toBe("STRONG");
      unmount();
    }
  });
});

describe("Over without awards (V7)", () => {
  test("awards null renders the final results with no People's Choice and no podium", async () => {
    const v = await render("finished__player");
    const doc = parsed("finished__player");
    await v.push({ ...doc, version: 60, view: { ...live("finished__player"), awards: null } } as ViewDocLoose);
    expect(v.container.textContent).toContain("Finished");
    expect(v.container.textContent).not.toContain("People's Choice");
    expect(v.container.querySelector("[data-podium]")).toBeNull();
  });
});
