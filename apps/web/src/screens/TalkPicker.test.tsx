import { beforeEach, describe, expect, test } from "bun:test";
import { TALK_EMOTES, type CommandResponseLoose, type GameViewLoose, type ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { tableView } from "../../test/tableFixtures";
import { resetUi } from "../lib/uiStore";
import { resetSessions } from "../session/sessionStore";
import { Game, GameBody } from "./Game";
import { resetCommandNotice } from "./commandUi";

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
      const viewerTalk = (parsed(fixture).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>).players.find((p) => p.id === (parsed(fixture).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>).you.playerId)?.talk ?? null;
      expect({ fixture, disabled: trigger!.disabled, name: trigger!.textContent }).toEqual({
        fixture,
        disabled: viewerTalk !== null,
        name: viewerTalk !== null ? `You said: ${viewerTalk}` : "Say something",
      });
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
    expect(buttons.map((b) => b.textContent)).toEqual([...TALK_EMOTES]);
    expect(buttons.map((b) => b.getAttribute("data-talk-emote"))).toEqual([...TALK_EMOTES]);
    for (const b of buttons) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("type")).toBe("button");
      expect(b.className).toContain("min-h-11");
    }
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(dialog.querySelectorAll("input, textarea, select, [contenteditable]")).toHaveLength(0);
    // Dialog active-surface region rule: the open dialog owns one polite region and the route's region was cleared.
    const dialogRegion = dialog.querySelector<HTMLElement>('[aria-live="polite"].sr-only');
    expect(dialogRegion).not.toBeNull();
    expect(routeRegion()?.textContent).toBe("");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(2);
    // The table layer still adds no live region: the writing save chip is the one status inside the scene.
    const inside = [...v.container.querySelectorAll("[data-table-scene] [aria-live], [data-table-scene] [role='status'], [data-table-scene] [role='alert'], [data-table-scene] [role='log']")];
    expect(inside.every((el) => el.hasAttribute("data-save"))).toBe(true);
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
});
