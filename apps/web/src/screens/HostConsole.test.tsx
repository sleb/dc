import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TEXT_LIMITS, type CommandResponseLoose, type ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { Route, Switch } from "wouter";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { Game } from "./Game";
import { HostConsole } from "./HostConsole";
import { JudgeWait } from "./JudgeWait";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const click = (el: Element) => act(async () => void fireEvent.click(el));
const press = (v: View, name: string | RegExp) => click(v.getByRole("button", { name }));
const pressIn = (v: View, dialogName: string | RegExp, name: string | RegExp) => {
  const dialog = v.getByRole("dialog", { name: dialogName });
  return click(within(dialog).getByRole("button", { name }));
};
const shown = (button: HTMLElement) => [...button.querySelectorAll("span")].find((label) => !label.className.includes("invisible"))?.textContent;
const dialogRegion = (dialog: HTMLElement) => dialog.querySelector('[aria-live="polite"].sr-only')?.textContent;
const host = (fixture = "submitting__host", opts: Parameters<typeof renderGame>[2] = {}) =>
  renderGame(<HostConsole gameId={G} />, fixture, { ...opts, path: `/g/${G}/host` });

/** A view with one field changed, at a newer version so the reducer applies it. */
const withView = (name: string, change: (view: Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>) => unknown, version = 50): ViewDocLoose => {
  const doc = parsed(name);
  const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
  return { ...doc, version, viewsRev: version, view: { ...(change(view) as object), version } } as ViewDocLoose;
};

// H1, H2 (LLD 7 sections 7.1, 7.2, 7.4): a host session, a seated host and a redirect for everyone else.
describe("HostConsole access and contents", () => {
  test("H1 a seated host reaches the console; a non-host is sent back to the game", async () => {
    const seated = await host("submitting__host");
    expect(seated.container.querySelector("[data-screen]")?.getAttribute("data-screen")).toBe("host-console");
    seated.unmount();
    const other = await host("submitting__player-submitted");
    expect(other.at()).toBe(`/g/${G}`);
    expect(other.container.querySelector('[data-screen="host-console"]')).toBeNull();
  });

  test("H1 an unseated host session reaches the console", async () => {
    const v = await host("lobby__unseatedHost", { kind: "host" });
    expect(v.getByRole("heading", { name: "Host console" })).toBeDefined();
  });

  test("H2 room code and share, players, waitingOn and playability; no hands or owners, and outside the lobby no settings controls, write-in, redraw, vote or spectator toggles", async () => {
    const v = await host("judging__host");
    expect(v.container.textContent).toContain("BCDF");
    expect(v.getByRole("button", { name: "Share" })).toBeDefined();
    expect(within(v.getByRole("list", { name: "Players" })).getAllByRole("listitem").map((li) => li.querySelector("[data-name]")?.textContent)).toEqual(["Name0", "Name1", "Name2", "Name3", "Name4", "Name5"]);
    expect(v.container.textContent).toContain("Waiting on: Name1");
    expect(v.getByText("6 players. 62 red cards in play. 48 green cards from the pack. Target 8.")).toBeDefined();
    expect(v.container.textContent).not.toContain("green cards written");
    expect(v.container.textContent).not.toContain("card c_0000000000"); // never a hand
    expect(v.queryByRole("checkbox")).toBeNull();
    expect(v.container.textContent).not.toMatch(/variant|spectator/i);
    expect(v.container.textContent).not.toContain("Waiting for the host to start.");
    // Owners never appear on the reveal: the console shows the cards, not who played them.
    const reveal = v.getByRole("list", { name: "Cards on the table" });
    expect(reveal.textContent).toContain("card c_000000008i");
    expect(reveal.textContent).not.toContain("Name2");
  });

  test("H2 the playability red figure is a supply count, not written cards: a pack game's 150 reserve is 'in play'", async () => {
    const v = await host("judging__host");
    // The totals a 6-player family startGame reports at 5.11: 150 red (10 written each + the 150 reserve) and 119 green.
    await v.push(withView("judging__host", (view) => {
      const panel = (view as Extract<typeof view, { audience: "host" }>).host;
      return { ...view, host: { ...panel, playability: { n: 6, target: 6, totals: { red: 150, green: 119 }, rMin: 54, gMin: 36, meets: true } } };
    }, 60));
    expect(v.getByText("6 players. 150 red cards in play. 119 green cards from the pack. Target 6.")).toBeDefined();
    expect(v.container.textContent).not.toContain("150 red cards written");
  });

  test("H2 an unknown pack id reads Unknown pack, never Family or Adult", async () => {
    const lobby = await host("lobby__host");
    await lobby.push(withView("lobby__host", (view) => ({ ...view, settings: { ...view.settings, pack: "mystery" } }), 60));
    expect(lobby.getByText("Content pack: Unknown pack")).toBeDefined();
    expect(lobby.container.textContent).not.toContain("Content pack: Family");
    expect(lobby.container.textContent).not.toContain("Content pack: Adult");
  });

  test("H2 turning the lobby filter on resets the pack to Family in the same patch", async () => {
    const lobby = await host("lobby__host");
    await lobby.push(withView("lobby__host", (view) => ({ ...view, settings: { ...view.settings, profanity: "off", pack: "adult" } }), 60));
    expect(lobby.getByText("Content pack: Adult")).toBeDefined();
    await act(async () => void fireEvent.click(lobby.getByRole("checkbox", { name: "Profanity filter" })));
    expect(lobby.sent()).toEqual([["updateSettings", { patch: { profanity: "on", pack: "family" } }]]);
  });

  test("H2 lobby settings are the target, profanity and pitch controls plus the read-only pack line (no write-in, redraw, vote or spectator toggles); after the lobby the target is frozen", async () => {
    const lobby = await host("lobby__host");
    expect(lobby.getByText("Content pack: Family")).toBeDefined();
    expect(lobby.queryByRole("radio")).toBeNull();
    expect(lobby.queryByRole("radiogroup")).toBeNull();
    await act(async () => void fireEvent.change(lobby.getByLabelText("Score target"), { target: { value: "5" } }));
    expect(lobby.sent()).toEqual([["updateSettings", { patch: { targetOverride: 5 } }]]);
    await lobby.reply(rejection("INVALID_ARGUMENT"));
    await act(async () => void fireEvent.click(lobby.getByRole("checkbox", { name: "Profanity filter" })));
    expect(lobby.sent()[1]).toEqual(["updateSettings", { patch: { profanity: "off" } }]);
    expect(lobby.getAllByRole("checkbox")).toHaveLength(2);
    expect(lobby.getByRole("checkbox", { name: "Profanity filter" })).toBeDefined();
    expect(lobby.getByRole("checkbox", { name: "Pitch" })).toBeDefined();
    expect(lobby.container.textContent).not.toMatch(/variant|spectat|write-in|redraw|vote/i);
    lobby.unmount();

    const playing = await host("judging__host");
    expect(playing.queryByLabelText("Score target")).toBeNull();
    expect(playing.queryByRole("checkbox")).toBeNull();
    expect(playing.container.textContent).toContain("Score target 8 is fixed for this game.");
  });
});

// B1–B4 (LLD 7 sections 7.2, 7.5): the console's way back is a real link, stacked under the title and first in tab order.
describe("HostConsole back link", () => {
  /** The screen's tab stops in DOM order: focusable controls, minus disabled, hidden, inert and closed-dialog ones. */
  const tabbables = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
      (el) =>
        !(el as HTMLButtonElement).disabled &&
        el.tabIndex >= 0 &&
        !el.closest("[hidden], [inert], dialog:not([open])"),
    );
  const backLink = (v: View) => v.getByRole("link", { name: "Back to the game" });

  // The game and its console on one router, so a click moves between them as it does in the app.
  const GameAndConsole = () => (
    <Switch>
      <Route path="/g/:gameId">{(p) => <Game gameId={p.gameId} />}</Route>
      <Route path="/g/:gameId/host">{(p) => <HostConsole gameId={p.gameId} />}</Route>
    </Switch>
  );

  test("B1 a fresh mount at /g/:id/host has a Back to the game link to /g/:id", async () => {
    // No in-app history: the mount is at the console's own URL, so only a real link can get back.
    const v = await host();
    expect(backLink(v).getAttribute("href")).toBe(`/g/${G}`);
  });

  test("B2 the link is the first tab stop after the h1, ahead of the Share button", async () => {
    const v = await host();
    const screen = v.container.querySelector<HTMLElement>('[data-screen="host-console"]')!;
    const link = backLink(v);
    const h1 = v.getByRole("heading", { level: 1, name: "Host console" });
    // The header stacks the link under the h1 in the left column; Share keeps the right slot.
    expect(h1.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabbables(screen)[0]).toBe(link);
    expect(tabbables(screen)).toContain(v.getByRole("button", { name: "Share" }));
  });

  test("B3 the link is keyboard reachable", async () => {
    const v = await host();
    const link = backLink(v);
    expect((link as HTMLAnchorElement).tabIndex).toBe(0);
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  test("B4 clicking the link navigates to /g/:id", async () => {
    const v = await host();
    await click(backLink(v));
    expect(v.at()).toBe(`/g/${G}`);
  });

  test("B1-B4 in-app: arriving from the game, the back link returns to /g/:id", async () => {
    const v = await renderGame(<GameAndConsole />, "submitting__host", { path: `/g/${G}` });
    await click(v.getByRole("link", { name: "Host console" }));
    expect(v.at()).toBe(`/g/${G}/host`);
    await click(backLink(v));
    expect(v.at()).toBe(`/g/${G}`);
  });
});

// H3 (LLD 7 section 9.4): remove a player, one command, NOT_FOUND copy, the slot spinner.
describe("HostConsole remove player", () => {
  test("H3 confirm, one removePlayer on the host slot, NOT_FOUND copy and the slot spinner", async () => {
    const v = await host();
    await press(v, "Remove Name1");
    expect(v.getByRole("dialog", { name: "Remove Name1" })).toBeDefined();
    expect(v.sent()).toEqual([]);
    await pressIn(v, "Remove Name1", "Remove");
    expect(v.sent()).toEqual([["removePlayer", { playerId: "p_aaaaaaab" }]]);
    expect(v.getAllByRole("status").map((el) => el.textContent)).toContain("Sending...");
    await v.reply(rejection("NOT_FOUND"));
    expect(v.getByRole("alert").textContent).toBe("That player is no longer in the game.");
  });
});

// H4 (LLD 4 section 6.1, LLD 7 section 7.4): reissue is one-shot, shows the new link and never implies a retry.
describe("HostConsole reissue link", () => {
  test("H4 the exact confirm copy, one call, the new link in a copy sheet", async () => {
    const v = await host();
    await press(v, "Reissue link for Name1");
    expect(v.getByRole("dialog", { name: "Reissue link for Name1" }).textContent).toContain("The old link stops working. You'll get the new link to send. You'll be able to see it, so only do this for someone who asked.");
    await pressIn(v, "Reissue link for Name1", "Reissue link");
    expect(v.fake.calls("reissue")).toEqual([["reissue", { gameId: G, playerId: "p_aaaaaaab" }]]);
    const sheet = v.getByRole("dialog", { name: "New link for Name1" });
    expect(sheet.textContent).toContain(`https://dc.test/g/${G}#k=`);
    const copy = within(sheet).getByRole("button", { name: "Copy link" });
    await click(copy);
    await v.settle();
    expect(v.fake.calls("copy")).toHaveLength(1);
    expect(shown(copy)).toBe("Copied");
    expect(dialogRegion(sheet)).toBe("Copied");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1); // only the dialog's
    expect(sheet.textContent).toContain(`https://dc.test/g/${G}#k=`);
  });

  // C8: a failed new-link copy says so, persists, stays retryable, and the new link stays visible.
  test("C8 a failed new-link copy says Couldn't copy, persists, and the new link stays visible", async () => {
    const fake = fakeServices();
    fake.services.copy = async () => {
      throw new Error("denied");
    };
    const v = await host("submitting__host", { fake });
    await press(v, "Reissue link for Name1");
    await pressIn(v, "Reissue link for Name1", "Reissue link");
    const sheet = v.getByRole("dialog", { name: "New link for Name1" });
    const copy = within(sheet).getByRole("button", { name: "Copy link" });
    await click(copy);
    await v.settle();
    expect(shown(copy)).toBe("Couldn't copy");
    expect(dialogRegion(sheet)).toBe("Try again.");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1); // only the dialog's
    expect((copy as HTMLButtonElement).disabled).toBe(false);
    expect(sheet.querySelector("[data-new-link]")?.textContent).toContain(`https://dc.test/g/${G}#k=`);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
    expect(shown(copy)).toBe("Couldn't copy");
  });

  // C9: the console has no route-shell region; its only announcements happen inside its dialogs.
  test("C9 the host console has no route-shell live region at rest", async () => {
    const v = await host();
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(0);
  });

  test("H4 an unknown outcome says to reissue again and never retries", async () => {
    const broken = fakeServices();
    broken.reissue = new Error("offline");
    const v = await host("submitting__host", { fake: broken });
    await press(v, "Reissue link for Name1");
    await pressIn(v, "Reissue link for Name1", "Reissue link");
    await v.f.advance(60_000);
    expect(v.getByRole("alert").textContent).toBe("Couldn't confirm. Reissue again.");
    expect(v.fake.calls("reissue")).toHaveLength(1);
  });

  test("H4 a NOT_FOUND names the player, not a card", async () => {
    const notFound = fakeServices();
    notFound.reissue = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };
    const w = await host("submitting__host", { fake: notFound });
    await press(w, "Reissue link for Name1");
    await pressIn(w, "Reissue link for Name1", "Reissue link");
    expect(w.getByRole("alert").textContent).toBe("That player is no longer in the game.");
  });

  test("H4 a RATE_LIMITED reissue shows the seconds and disables that action for the window", async () => {
    const limited = fakeServices();
    limited.reissue = { ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 7000, sv: 1 };
    const w = await host("submitting__host", { fake: limited });
    await press(w, "Reissue link for Name1");
    await pressIn(w, "Reissue link for Name1", "Reissue link");
    expect(w.getByRole("alert").textContent).toBe("Too many tries. Wait 7 seconds and try again.");
    expect((w.getByRole("button", { name: "Reissue link for Name1" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// H5 (LLD 7 sections 5, 7.2): reveal is the host's (the judge has no early reveal, #114), off with nothing played, version frozen at the tap.
describe("HostConsole reveal", () => {
  test("H5 sends closeSubmissions with the frozen version and shows the no-submissions copy", async () => {
    const v = await host();
    await press(v, "Reveal what's in");
    expect(v.sent()).toEqual([["closeSubmissions", {}]]);
    expect(v.f.calls.at(-1)!.request.expectedVersion).toBe(v.game.store.get().view!.version);
    await v.reply(rejection("NOT_PLAYABLE", "no_submissions"));
    expect(v.getByRole("alert").textContent).toBe("Nobody has played yet, so there's nothing to reveal.");
  });

  test("H5 disabled with 0 played; a judge who is not the host gets no reveal control on JudgeWait and sends nothing", async () => {
    const none = await host();
    await none.push(withView("submitting__host", (view) => ({ ...view, round: { ...view.round!, submittedBy: [] } })));
    expect((none.getByRole("button", { name: "Reveal what's in" }) as HTMLButtonElement).disabled).toBe(true);
    none.unmount();
    const judging = await host("judging__host");
    expect(judging.queryByRole("button", { name: "Reveal what's in" })).toBeNull();
    judging.unmount();
    const judge = await renderGame(<JudgeWait />, "submitting__judge");
    expect(judge.queryByRole("button", { name: "Reveal what's in" })).toBeNull();
    expect(judge.sent()).toEqual([]);
  });
});

// H6 (LLD 7 section 7.4, E3, E10): pass judging is confirmed and sends one stale-checked command.
describe("HostConsole pass judging", () => {
  test("H6 the exact confirm copy and one passJudging with expectedVersion", async () => {
    const v = await host("judging__host");
    await press(v, "Pass judging");
    expect(v.getByRole("dialog", { name: "Pass judging?" }).textContent).toContain("The next player judges using the same cards. If they played a card, it returns to their hand.");
    await pressIn(v, "Pass judging?", "Pass judging");
    expect(v.sent()).toEqual([["passJudging", {}]]);
    expect(v.f.calls.at(-1)!.request.expectedVersion).toBe(v.game.store.get().view!.version);
  });

  test("H6 a host who is also the judge sees Pass judging and sends one passJudging with expectedVersion", async () => {
    const v = await host("judging__host");
    const hostId = "p_aaaaaaaa";
    await v.push(withView("judging__host", (view) => {
      const player = view as Extract<typeof view, { audience: "player" }>;
      return { ...player, you: { ...player.you, turn: "judge", isJudge: true }, round: { ...player.round!, judgeId: hostId } };
    }));
    expect(v.container.querySelector("[data-screen]")?.getAttribute("data-screen")).toBe("host-console");
    expect((v.getByRole("button", { name: "Pass judging" }) as HTMLButtonElement).disabled).toBe(false);
    await press(v, "Pass judging");
    await pressIn(v, "Pass judging?", "Pass judging");
    expect(v.sent()).toEqual([["passJudging", {}]]);
    expect(v.f.calls.at(-1)!.request.expectedVersion).toBe(v.game.store.get().view!.version);
  });
});

// H7 (LLD 3 section 6.4, API15): end is confirmed; delete needs the typed code, one key, and NOT_FOUND is success.
describe("HostConsole end and delete", () => {
  test("H7 End game confirms, then sends endGame", async () => {
    const v = await host();
    await press(v, "End game");
    expect(v.getByRole("dialog", { name: "End this game?" })).toBeDefined();
    await pressIn(v, "End this game?", "End game");
    expect(v.sent()).toEqual([["endGame", {}]]);
  });

  test("H7 Delete is disabled until the typed room code matches, sends once, and NOT_FOUND still says deleting", async () => {
    const v = await host();
    await press(v, "Delete game...");
    const dialog = v.getByRole("dialog", { name: "Delete this game?" });
    const del = within(dialog).getByRole("button", { name: "Delete game" }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    await act(async () => void fireEvent.change(within(dialog).getByLabelText("Room code"), { target: { value: "NOPE" } }));
    expect(del.disabled).toBe(true);
    await act(async () => void fireEvent.change(within(dialog).getByLabelText("Room code"), { target: { value: "BCDF" } }));
    expect(del.disabled).toBe(false);
    await click(del);
    const sent = v.fake.calls("deleteGame");
    expect(sent).toHaveLength(1);
    expect(sent[0]![1]).toMatchObject({ gameId: G });
    expect((sent[0]![1] as { idempotencyKey: string }).idempotencyKey).toBeTruthy();
    expect(v.getAllByRole("status").map((el) => el.textContent)).toContain("Deleting the game...");
  });

  test("H7 a NOT_FOUND delete is success and still shows deleting", async () => {
    const fake = fakeServices();
    fake.deleteGame = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };
    const v = await host("submitting__host", { fake });
    await press(v, "Delete game...");
    const dialog = v.getByRole("dialog", { name: "Delete this game?" });
    await act(async () => void fireEvent.change(within(dialog).getByLabelText("Room code"), { target: { value: "BCDF" } }));
    await click(within(dialog).getByRole("button", { name: "Delete game" }));
    await v.f.advance(1000);
    expect(v.getAllByRole("status").map((el) => el.textContent)).toContain("Deleting the game...");
  });

  test("H7 a RATE_LIMITED delete shows the seconds and disables the action for the window", async () => {
    const fake = fakeServices();
    fake.deleteGame = { ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 5000, sv: 1 };
    const v = await host("submitting__host", { fake });
    await press(v, "Delete game...");
    const dialog = v.getByRole("dialog", { name: "Delete this game?" });
    await act(async () => void fireEvent.change(within(dialog).getByLabelText("Room code"), { target: { value: "BCDF" } }));
    await click(within(dialog).getByRole("button", { name: "Delete game" }));
    expect(v.getByRole("alert").textContent).toBe("Too many tries. Wait 5 seconds and try again.");
    expect((v.getByRole("button", { name: "Delete game..." }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// H8 (LLD 2 oq 4, LLD 7 section 7.4): remove card only where the table can see it.
describe("HostConsole remove card", () => {
  test("H8 offers the green card and the reveal cards, never a hand card, and sends removeCard", async () => {
    const v = await host("judging__host");
    expect(v.getByRole("button", { name: 'Remove card "the green card"' })).toBeDefined();
    expect(v.getByRole("button", { name: 'Remove card "card c_000000008i"' })).toBeDefined();
    expect(v.getByRole("button", { name: 'Remove card "card c_000000005q"' })).toBeDefined();
    expect(v.queryByRole("button", { name: /card c_0000000001/ })).toBeNull(); // a hand card is invisible
    await press(v, 'Remove card "card c_000000008i"');
    await pressIn(v, 'Remove "card c_000000008i"?', "Remove card");
    expect(v.sent()).toEqual([["removeCard", { cardId: "c_000000008i" }]]);
  });

  test("H8 below-minimum copy points at End game", async () => {
    const v = await host("judging__host");
    await press(v, 'Remove card "card c_000000008i"');
    await pressIn(v, 'Remove "card c_000000008i"?', "Remove card");
    await v.reply(rejection("NOT_PLAYABLE", "below_minimum"));
    expect(v.getByRole("alert").textContent).toBe("Removing this would leave too few cards to keep playing. You can end the game instead.");
    expect(v.getByRole("button", { name: "End game" })).toBeDefined();
  });
});

// 6.5a (#162): the same shared pitch switch in the console's LOBBY section; none outside the lobby.
describe("HostConsole pitch switch (P5)", () => {
  test("P5 LOBBY: a Pitch checkbox equals variants.pitch, and each tap sends one patch of the current variants with pitch flipped", async () => {
    const lobby = await host("lobby__host");
    await lobby.push(withView("lobby__host", (view) => ({ ...view, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: true } } }), 60));
    const box = lobby.getByRole("checkbox", { name: "Pitch" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    const variants = (parsed("lobby__host").view as unknown as { settings: { variants: { pitch: boolean; writeIn: boolean; redraw: boolean; peoplesChoice: boolean } } }).settings.variants;
    await act(async () => void fireEvent.click(box));
    expect(lobby.sent()).toEqual([["updateSettings", { patch: { variants: { ...variants, pitch: false } } }]]);
        const off = withView("lobby__host", (view) => ({ ...view, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: false } } }), 61);
    await lobby.reply({ ok: true, version: 61, replay: false, sv: 1, view: off.view } as CommandResponseLoose);
    expect((lobby.getByRole("checkbox", { name: "Pitch" }) as HTMLInputElement).checked).toBe(false);
    await act(async () => void fireEvent.click(lobby.getByRole("checkbox", { name: "Pitch" })));
    expect(lobby.sent()[1]).toEqual(["updateSettings", { patch: { variants: { ...variants, pitch: true } } }]);
  });

  test("P5 outside LOBBY there is no Pitch control", async () => {
    const v = await host("judging__host");
    expect(v.queryByRole("checkbox", { name: "Pitch" })).toBeNull();
  });
});


// #200 (LLD 7 section 7.5): player rows stack the name and badges above a side-by-side action row, with short visible
// labels and the full accessible names via aria-label. Layout itself is E-6 in e2e/host-console-layout.spec.ts; these tests
// pin the DOM structure, the labels and the source guard (happy-dom does not compute layout).
describe("HostConsole player rows (#200)", () => {
  // Old/bad class tokens are composed from pieces so Tailwind's scanner does not see dead utility candidates in tests.
  const BREAK_ALL = ["break", "all"].join("-");
  const TRUNCATE = ["trunc", "ate"].join("");
  const OVERFLOW_HIDDEN = ["overflow", "hidden"].join("-");
  const LINE_CLAMP = ["line", "clamp"].join("-");
  const source = () => readFileSync(new URL("./HostConsole.tsx", import.meta.url), "utf8");
  const playersBlock = (text: string): string => {
    const start = text.indexOf('<ul aria-label={t("lobby.players")}');
    const end = start < 0 ? -1 : text.indexOf("</ul>", start);
    return start < 0 || end < 0 ? "" : text.slice(start, end + "</ul>".length);
  };
  const classTokens = (tag: string): string[] => (/className="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
  const guardPlayerRows = (text: string): string[] => {
    const problems: string[] = [];
    const block = playersBlock(text);
    if (block === "") return ["players list"];
    const li = /<li\b[^>]*>/.exec(block)?.[0] ?? "";
    if (!/\bflex-col\b/.test(li)) problems.push("stacked row flex-col");
    if (block.includes(BREAK_ALL)) problems.push(BREAK_ALL);
    if (block.includes(TRUNCATE) || block.includes(LINE_CLAMP) || block.includes(OVERFLOW_HIDDEN)) problems.push("name clipping");
    const name = /<span\b[^>]*\bdata-name\b[^>]*>/.exec(block)?.[0] ?? "";
    if (name === "") problems.push("data-name");
    else {
      if (!name.includes("[overflow-wrap:anywhere]")) problems.push("name overflow-wrap");
      if (/\bgrow\b/.test(name)) problems.push("name grow");
    }
    const wrappers = [...block.matchAll(/<div\b[^>]*>/g)].map((m) => m[0]);
    if (wrappers.length < 2) problems.push("stacked wrappers");
    else {
      const topClasses = classTokens(wrappers[0]!);
      const actionClasses = classTokens(wrappers[1]!);
      if (!topClasses.includes("flex") || !topClasses.includes("flex-wrap") || topClasses.includes("flex-col")) problems.push("top line flex-wrap");
      if (!actionClasses.includes("flex") || !actionClasses.includes("flex-wrap") || actionClasses.includes("flex-col")) problems.push("action row flex-wrap");
    }
    if (/>\{h\("host\.reissueLink", \{ name: p\.name \}\)\}</.test(block) || />\{t\("lobby\.removeName", \{ name: p\.name \}\)\}</.test(block)) problems.push("visible short labels");
    for (const need of [
      'aria-label={h("host.reissueLink", { name: p.name })}',
      'aria-label={t("lobby.removeName", { name: p.name })}',
      '{h("host.reissueAction")}',
      '{t("lobby.remove")}',
    ]) if (!block.includes(need)) problems.push(`missing ${need}`);
    return problems;
  };

  test("U1 each player row stacks the name and badges over a side-by-side action row, without mid-word breaks or clipping; planted markup fails the guard", async () => {
    const v = await host("submitting__host");
    const list = v.getByRole("list", { name: "Players" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("[data-name]")?.textContent)).toEqual(["Name0", "Name1", "Name2", "Name3", "Name4"]);
    for (const row of rows) {
      expect(row.className.split(/\s+/)).toContain("flex-col");
      expect(row.className).not.toContain(BREAK_ALL);
      const top = row.children[0] as HTMLElement;
      const topClasses = top.className.split(/\s+/);
      expect(topClasses).toContain("flex");
      expect(topClasses).toContain("flex-wrap");
      expect(topClasses).toContain("items-center");
      expect(topClasses).not.toContain("flex-col");
      const name = top.querySelector<HTMLElement>("[data-name]")!;
      expect(name).toBeDefined();
      expect(name.className).toContain("[overflow-wrap:anywhere]");
      for (const bad of [BREAK_ALL, TRUNCATE, LINE_CLAMP, OVERFLOW_HIDDEN]) expect(name.className).not.toContain(bad);
    }
    const hostRow = rows[0]!;
    expect(hostRow.children).toHaveLength(1);
    expect(hostRow.children[0]!.textContent).toContain("Name0");
    expect(hostRow.children[0]!.textContent).toContain("You");
    expect(hostRow.children[0]!.textContent).toContain("Host");
    for (const row of rows.slice(1)) {
      expect(row.children).toHaveLength(2);
      const [top, actions] = [...row.children] as HTMLElement[];
      const actionClasses = actions!.className.split(/\s+/);
      expect(actionClasses).toContain("flex");
      expect(actionClasses).toContain("flex-wrap");
      expect(actionClasses).not.toContain("flex-col");
      expect(top!.querySelector("[data-name]")).not.toBeNull();
      expect(top!.querySelectorAll("button")).toHaveLength(0);
      expect(actions!.querySelectorAll("button")).toHaveLength(2);
    }

    expect(guardPlayerRows(source())).toEqual([]);
    const oldMarkup = `
<ul aria-label={t("lobby.players")} className="flex flex-col gap-2">
  <li key={p.id} className="flex min-h-11 items-center gap-2">
    <span data-name className="grow ${BREAK_ALL}">{p.name}</span>
    {p.id === me && <span className="text-sm text-muted">{t("lobby.you")}</span>}
    {p.isHost && <span className="text-sm text-muted">{t("lobby.host")}</span>}
    {p.id !== me && (
      <>
        <Button look="ghost">{h("host.reissueLink", { name: p.name })}</Button>
        <Button look="danger">{t("lobby.removeName", { name: p.name })}</Button>
      </>
    )}
  </li>
</ul>`;
    expect(guardPlayerRows(oldMarkup)).toEqual(expect.arrayContaining([
      "stacked row flex-col", BREAK_ALL, "name overflow-wrap", "name grow", "stacked wrappers", "visible short labels",
    ]));
    const stacked = (topClasses: string, actionClasses: string) => `
<ul aria-label={t("lobby.players")} className="flex flex-col gap-2">
  <li key={p.id} className="flex flex-col gap-2">
    <div className="${topClasses}">
      <span data-name className="[overflow-wrap:anywhere]">{p.name}</span>
    </div>
    {p.id !== me && (
      <div className="${actionClasses}">
        <Button look="ghost" aria-label={h("host.reissueLink", { name: p.name })}>{h("host.reissueAction")}</Button>
        <Button look="danger" aria-label={t("lobby.removeName", { name: p.name })}>{t("lobby.remove")}</Button>
      </div>
    )}
  </li>
</ul>`;
    expect(guardPlayerRows(stacked("flex flex-wrap items-center gap-2", "flex flex-col gap-2"))).toContain("action row flex-wrap");
    expect(guardPlayerRows(stacked("flex-col gap-2", "flex flex-wrap gap-2"))).toContain("top line flex-wrap");
  });

  test("U2 every other player's actions use the existing short visible labels with the full accessible names via aria-label (label in name)", async () => {
    const v = await host("submitting__host");
    const list = v.getByRole("list", { name: "Players" });
    for (const name of ["Name1", "Name2", "Name3", "Name4"]) {
      const reissue = within(list).getByRole("button", { name: `Reissue link for ${name}` });
      expect(reissue.textContent).toBe("Reissue link");
      expect(reissue.getAttribute("aria-label")).toBe(`Reissue link for ${name}`);
      expect(reissue.getAttribute("aria-label")).toContain(reissue.textContent!);
      expect(reissue.querySelector(".sr-only")).toBeNull();
      const remove = within(list).getByRole("button", { name: `Remove ${name}` });
      expect(remove.textContent).toBe("Remove");
      expect(remove.getAttribute("aria-label")).toBe(`Remove ${name}`);
      expect(remove.getAttribute("aria-label")).toContain(remove.textContent!);
      expect(remove.querySelector(".sr-only")).toBeNull();
    }
    expect(within(list).queryByRole("button", { name: "Reissue link for Name0" })).toBeNull();
    expect(within(list).queryByRole("button", { name: "Remove Name0" })).toBeNull();
  });

  test("U3 a TEXT_LIMITS.name 24-code-point mixed-case Latin name and a short name render in full with no clipping/truncation classes and existing copy-key call sites", async () => {
    const longName = "AlexandriaMontgomeryLeeX";
    expect([...longName]).toHaveLength(TEXT_LIMITS.name);
    expect(longName).toMatch(/^[A-Za-z]+$/);
    expect(longName).not.toBe(longName.toLowerCase());
    expect(longName).not.toBe(longName.toUpperCase());
    const v = await host("submitting__host");
    await v.push(withView("submitting__host", (view) => ({
      ...view,
      players: view.players.map((p, i) => i === 0 ? { ...p, name: "Maya" } : i === 1 ? { ...p, name: "Ana" } : i === 2 ? { ...p, name: longName } : p),
    })));
    const list = v.getByRole("list", { name: "Players" });
    const names = within(list).getAllByRole("listitem").map((row) => row.querySelector<HTMLElement>("[data-name]")!);
    const expected = ["Maya", "Ana", longName, "Name3", "Name4"];
    expect(names.map((name) => name.textContent)).toEqual(expected);
    for (const [i, name] of names.entries()) {
      expect(name.textContent).toBe(expected[i]!);
      expect(name.className).toContain("[overflow-wrap:anywhere]");
      for (const bad of [BREAK_ALL, TRUNCATE, LINE_CLAMP, OVERFLOW_HIDDEN]) expect(name.className).not.toContain(bad);
    }
    const block = playersBlock(source());
    for (const key of ['h("host.reissueAction")', 'h("host.reissueLink", { name: p.name })', 't("lobby.remove")', 't("lobby.removeName", { name: p.name })']) expect(block).toContain(key);
  });
});
