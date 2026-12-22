import { beforeEach, describe, expect, test } from "bun:test";
import { TALK_EMOTES, type CommandResponseLoose, type GameViewLoose, type ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { tableView } from "../../test/tableFixtures";
import { CallError } from "../firebase/callable";
import { resetUi } from "../lib/uiStore";
import { resetSessions } from "../session/sessionStore";
import { Game, GameBody } from "./Game";
import { resetCommandNotice } from "./CommandNotice";

beforeEach(() => (resetSessions(), resetUi(), resetCommandNotice()));

const triggerOf = (c: HTMLElement) => c.querySelector<HTMLButtonElement>("[data-talk-trigger]");
const click = (el: Element) => act(async () => void fireEvent.click(el));

// #168 V6 (LLD 7 sections 7.1a, 9.2 and 9.3; LLD 5 sections 2.4 and 5.3): one 44 px "Say something" trigger for seated
// players on every live table screen, opening the existing Dialog sheet of the eight TALK_EMOTES buttons; no text field.
describe("table talk picker (#168 V6)", () => {
  const SCREENS: [string, string][] = [
    ["writing__player-writer", "write"],
    ["writing__player-finished", "ready"],
    ["submitting__player-unsubmitted", "hand"],
    ["submitting__player-submitted", "submitted"],
    ["submitting__judge", "judgeWait"],
    ["judging__judge", "judgeReveal"],
    ["judging__player-submitter", "judgingWait"],
    ["submitting__player-sitting-out", "sitOut"],
    ["paused__judge", "paused"],
    ["submitting__host", "hand"],
  ];

  test("a 44 px native trigger shows on every live table screen and reflects or disables for the viewer's players[].talk", async () => {
    for (const [fixture, screen] of SCREENS) {
      const v = await renderGame(<GameBody gameId={G} />, fixture);
      expect({ fixture, screen: v.container.querySelector("[data-screen]")?.getAttribute("data-screen") }).toEqual({ fixture, screen });
      const trigger = triggerOf(v.container);
      expect({ fixture, found: trigger !== null }).toEqual({ fixture, found: true });
      expect({ fixture, tag: trigger!.tagName, type: trigger!.getAttribute("type") }).toEqual({ fixture, tag: "BUTTON", type: "button" });
      expect(trigger!.className).toContain("min-h-11");
      // The committed submitting fixture has the viewer (pid(2)) already saying "Nice": reflected and disabled.
      // Paused screens keep the trigger visible but disabled: the engine rejects setTableTalk with PAUSED.
      const view = parsed(fixture).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
      const viewerTalk = view.players.find((p) => p.id === view.you.playerId)?.talk ?? null;
      expect({ fixture, disabled: trigger!.disabled, name: trigger!.textContent }).toEqual({
        fixture,
        disabled: viewerTalk !== null || view.paused,
        name: viewerTalk !== null ? `You said: ${viewerTalk}` : "Say something",
      });
      v.unmount();
    }
  });

  // #204 T2: a compact ghost trigger (content width, bordered), still a native 44 px button with the same names.
  test("T2 the trigger is a compact ghost button: no bg-fg, no w-full, bordered, 44 px", async () => {
    for (const [fixture, name] of [["writing__player-writer", "Say something"], ["writing__player-writer", "You said: Wow"]] as const) {
      const v = await renderGame(<GameBody gameId={G} />, name === "Say something" ? fixture : null);
      if (name !== "Say something") {
        const doc = parsed(fixture);
        const live = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
        const talked: typeof live = { ...live, version: live.version + 1, players: live.players.map((p) => (p.id === live.you.playerId ? { ...p, talk: "Wow" } : p)) };
        await v.push({ ...doc, version: talked.version, view: talked } as ViewDocLoose);
      }
      const trigger = triggerOf(v.container)!;
      const classes = trigger.className.split(/\s+/);
      expect({ fixture, bg: classes.includes("bg-fg"), wide: classes.includes("w-full") }).toEqual({ fixture, bg: false, wide: false });
      expect({ fixture, border: classes.includes("border"), tall: classes.includes("min-h-11") }).toEqual({ fixture, border: true, tall: true });
      expect({ fixture, tag: trigger.tagName, name: trigger.textContent }).toEqual({ fixture, tag: "BUTTON", name });
      v.unmount();
    }
  });

  test("spectators, an unseated host, a departed viewer and the lobby and over screens get no control", async () => {
    const cases: [string, string, "seat" | "host"][] = [
      ["lobby__player", "lobby", "seat"],
      ["finished__player", "over", "seat"],
      ["ended__player", "over", "seat"],
      ["submitting__spectator", "board", "seat"],
      ["submitting__unseatedHost", "board", "host"],
      ["lobby__unseatedHost", "lobby", "host"],
      ["departed__left", "departed", "seat"],
    ];
    for (const [fixture, screen, kind] of cases) {
      const v = await renderGame(<GameBody gameId={G} />, fixture, { kind });
      expect({ fixture, screen: v.container.querySelector("[data-screen]")?.getAttribute("data-screen") }).toEqual({ fixture, screen });
      expect({ fixture, trigger: triggerOf(v.container) }).toEqual({ fixture, trigger: null });
      expect(v.queryByRole("button", { name: /Say something|You said:/ })).toBeNull();
      v.unmount();
    }
  });

  test("the sheet is the existing Dialog with eight 44 px native emote buttons from TALK_EMOTES and no text field", async () => {
    const v = await renderGame(<Game gameId={G} />, null);
    await v.push(tableView({ n: 4, phase: "WRITING" }));
    const trigger = triggerOf(v.container)!;
    const routeRegion = () => [...v.container.querySelectorAll<HTMLElement>('[aria-live="polite"].sr-only')].find((el) => !el.closest("dialog"));
    trigger.focus();
    await click(trigger);
    const dialog = v.getByRole("dialog", { name: "Say something" });
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([...TALK_EMOTES, "Cancel"]);
    expect(buttons.slice(0, -1).map((b) => b.getAttribute("data-talk-emote"))).toEqual([...TALK_EMOTES]);
    for (const b of buttons) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("type")).toBe("button");
      expect(b.className).toContain("min-h-11");
    }
    expect(buttons.at(-1)!.className).toContain("border");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(dialog.querySelectorAll("input, textarea, select, [contenteditable]")).toHaveLength(0);
    // Dialog active-surface region rule: the open dialog owns one polite region and the route's region was cleared.
    const dialogRegion = dialog.querySelector<HTMLElement>('[aria-live="polite"].sr-only');
    expect(dialogRegion).not.toBeNull();
    expect(routeRegion()?.textContent).toBe("");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(2);
    // The table layer still adds no live region: the writing save chip is the one status inside the scene.
    // #204: the picker sits in the scene header, so its own dialog region is inside the scene; nothing else is.
    const inside = [...v.container.querySelectorAll("[data-table-scene] [aria-live], [data-table-scene] [role='status'], [data-table-scene] [role='alert'], [data-table-scene] [role='log']")];
    expect(inside.every((el) => el.hasAttribute("data-save") || el.closest("[data-talk-picker]") !== null)).toBe(true);
    // Escape (the native dialog cancel) closes it and returns focus to the trigger.
    await act(async () => void fireEvent(dialog, new Event("cancel", { bubbles: true, cancelable: true })));
    expect(v.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("selecting an emote sends exactly setTableTalk {emote}, closes, disables after use and stays silent on the route region", async () => {
    const v = await renderGame(<Game gameId={G} />, "writing__player-writer");
    const trigger = triggerOf(v.container)!;
    await click(trigger);
    const dialog = v.getByRole("dialog", { name: "Say something" });
    await click(within(dialog).getByRole("button", { name: "Nice" }));
    expect(v.queryByRole("dialog")).toBeNull();
    expect(v.sent()).toEqual([["setTableTalk", { emote: "Nice" }]]);

    const doc = parsed("writing__player-writer");
    const live = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const talked: typeof live = { ...live, version: live.version + 1, players: live.players.map((p) => (p.id === live.you.playerId ? { ...p, talk: "Nice" } : p)) };
    await v.reply({ ok: true, version: talked.version, replay: false, sv: 1, view: talked } as CommandResponseLoose);
    const after = triggerOf(v.container)!;
    expect(after.disabled).toBe(true);
    expect(after.textContent).toBe("You said: Nice");
    const routeRegion = () => [...v.container.querySelectorAll<HTMLElement>('[aria-live="polite"].sr-only')].find((el) => !el.closest("dialog"));
    expect(routeRegion()?.textContent).toBe(""); // own action is silent in the one route region
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1);
  });

  test("a rejected emote shows the existing error copy and leaves the trigger usable", async () => {
    const v = await renderGame(<Game gameId={G} />, "writing__player-writer");
    await click(triggerOf(v.container)!);
    await click(within(v.getByRole("dialog", { name: "Say something" })).getByRole("button", { name: "GG" }));
    expect(v.sent()).toEqual([["setTableTalk", { emote: "GG" }]]);
    await v.reply(rejection("ALREADY_TALKED"));
    expect(v.getByRole("alert").textContent).toBe("You've already used your table talk this round.");
    const trigger = triggerOf(v.container)!;
    expect(trigger.disabled).toBe(false);
    expect(trigger.textContent).toBe("Say something");
  });

  test("a view with the viewer's talk already set reflects it and cannot open the sheet", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null);
    const doc = parsed("writing__player-writer");
    const live = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const talked: typeof live = { ...live, version: live.version + 1, players: live.players.map((p) => (p.id === live.you.playerId ? { ...p, talk: "Wow" } : p)) };
    await v.push({ ...doc, version: talked.version, view: talked } as ViewDocLoose);
    const trigger = triggerOf(v.container)!;
    expect(trigger.disabled).toBe(true);
    expect(trigger.textContent).toBe("You said: Wow");
    await click(trigger);
    expect(v.queryByRole("dialog")).toBeNull();
  });

  test("Cancel is a ghost 44 px button that closes the sheet without sending", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "writing__player-writer");
    await click(triggerOf(v.container)!);
    const dialog = v.getByRole("dialog", { name: "Say something" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel.className).toContain("min-h-11");
    expect(cancel.className).toContain("border");
    await click(cancel);
    expect(v.queryByRole("dialog")).toBeNull();
    expect(v.sent()).toEqual([]);
    expect(triggerOf(v.container)!.disabled).toBe(false);
    expect(triggerOf(v.container)!.textContent).toBe("Say something");
  });

  test("paused: the trigger disables and an open sheet closes; resuming re-enables it", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "paused__judge");
    const trigger = triggerOf(v.container)!;
    expect(trigger.disabled).toBe(true);
    expect(trigger.textContent).toBe("Say something");
    await click(trigger);
    expect(v.queryByRole("dialog")).toBeNull();
    v.unmount();

    const live = await renderGame(<GameBody gameId={G} />, null);
    const base = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" });
    await live.push(base);
    const started = triggerOf(live.container)!;
    await click(started);
    expect(live.getByRole("dialog")).toBeDefined();
    const view = base.view as Extract<GameViewLoose, { kind: "live" }>;
    await live.push({ ...base, version: 10, view: { ...view, version: 10, paused: true, pause: { cause: "too_few_active", needed: 1 } } } as ViewDocLoose);
    expect(live.queryByRole("dialog")).toBeNull();
    expect(triggerOf(live.container)!.disabled).toBe(true);
    await click(triggerOf(live.container)!);
    expect(live.queryByRole("dialog")).toBeNull();
    await live.push({ ...base, version: 11, view: { ...view, version: 11 } } as ViewDocLoose);
    expect(triggerOf(live.container)!.disabled).toBe(false);
  });

  test("a remote talk set closes the sheet and the next round's clear does not reopen it", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null);
    const base = tableView({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" });
    await v.push(base);
    const trigger = triggerOf(v.container)!;
    await click(trigger);
    expect(v.getByRole("dialog")).toBeDefined();
    const live = base.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const talked: typeof live = { ...live, version: 10, players: live.players.map((p) => (p.id === live.you.playerId ? { ...p, talk: "Nice" } : p)) };
    await v.push({ ...base, version: 10, view: talked } as ViewDocLoose);
    expect(v.queryByRole("dialog")).toBeNull();
    expect(triggerOf(v.container)!.disabled).toBe(true);
    expect(triggerOf(v.container)!.textContent).toBe("You said: Nice");
    const cleared = { ...live, version: 11, round: { ...live.round!, number: 3 }, players: live.players };
    await v.push({ ...base, version: 11, view: cleared } as ViewDocLoose);
    const after = triggerOf(v.container)!;
    expect(after.disabled).toBe(false);
    expect(after.textContent).toBe("Say something");
    expect(v.queryByRole("dialog")).toBeNull();
  });

  test("a rejected talk error clears on the next round and on a screen change", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    await click(triggerOf(v.container)!);
    await click(within(v.getByRole("dialog", { name: "Say something" })).getByRole("button", { name: "GG" }));
    await v.reply(rejection("ALREADY_TALKED"));
    expect(v.getByRole("alert").textContent).toBe("You've already used your table talk this round.");
    const doc = parsed("submitting__player-unsubmitted");
    const live = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const nextRound: typeof live = { ...live, version: live.version + 1, round: { ...live.round!, number: live.round!.number + 1 } };
    await v.push({ ...doc, version: nextRound.version, view: nextRound } as ViewDocLoose);
    expect(v.queryByRole("alert")).toBeNull();
    expect(v.container.textContent).not.toContain("You've already used your table talk this round.");

    await click(triggerOf(v.container)!);
    await click(within(v.getByRole("dialog", { name: "Say something" })).getByRole("button", { name: "GG" }));
    await v.reply(rejection("ALREADY_TALKED"));
    expect(v.getByRole("alert").textContent).toBe("You've already used your table talk this round.");
    const submitted = parsed("submitting__player-submitted");
    await v.push({ ...submitted, version: submitted.version + 20, view: { ...submitted.view!, version: submitted.view!.version + 20 } } as ViewDocLoose);
    expect(v.queryByRole("alert")).toBeNull();
    expect(v.container.textContent).not.toContain("You've already used your table talk this round.");
  });

  test("the talk slot renders Sending..., backoff and the still-trying retry control", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "writing__player-writer");
    await click(triggerOf(v.container)!);
    await click(within(v.getByRole("dialog", { name: "Say something" })).getByRole("button", { name: "GG" }));
    const picker = () => v.container.querySelector<HTMLElement>("[data-talk-picker]")!;
    expect(picker().querySelector("[role='status']")?.textContent).toBe("Sending...");
    await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    expect(picker().querySelector("[role='status']")?.textContent).toBe("Still trying...");
    for (let i = 0; i < 5; i++) {
      await act(() => v.f.advance(8_000));
      await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    }
    const calls = v.f.calls.length;
    const retry = within(picker()).getByRole("button", { name: "Couldn't confirm. Tap to retry." });
    await click(retry);
    expect(v.f.calls.length).toBe(calls + 1);
  });
});
