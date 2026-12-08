import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { CallError } from "../firebase/callable";
import { resetSessions } from "../session/sessionStore";
import { Lobby } from "./Lobby";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const click = (el: Element) => act(async () => void fireEvent.click(el));
const press = (v: View, name: string | RegExp) => click(v.getByRole("button", { name }));
const names = (v: View) => within(v.getByRole("list", { name: "Players" })).getAllByRole("listitem").map((li) => li.querySelector("[data-name]")!.textContent);
const start = (v: View) => v.getByRole("button", { name: "Start game" }) as HTMLButtonElement;
const host = () => renderGame(<Lobby />, "lobby__host", { kind: "host" });
/** A lobby with the first `n` players only. */
const withPlayers = (name: string, n: number, version: number): ViewDocLoose => {
  const doc = parsed(name);
  const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
  return { ...doc, version, view: { ...view, version, players: view.players.slice(0, n) } };
};

// T8 (LLD 7 section 7.2).
describe("Lobby", () => {
  test("T8 a player sees the players, who is the host and who they are, the target and the room code, and no host controls", async () => {
    const v = await renderGame(<Lobby />, "lobby__player");
    expect(names(v)).toEqual(["Name0", "Name1", "Name2"]);
    const rows = within(v.getByRole("list", { name: "Players" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toContain("Host");
    expect(rows[1]).toContain("You");
    expect(v.container.textContent).toContain("First to 8 points");
    expect(v.container.textContent).toContain("BCDF");
    expect(v.container.textContent).toContain("Waiting for the host to start");
    for (const gone of ["Start game", /Remove/]) expect(v.queryByRole("button", { name: gone })).toBeNull();
    expect(v.queryByRole("checkbox")).toBeNull();
    expect(v.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe(`/g/${G}/me`);
    expect(v.queryByRole("link", { name: "Host console" })).toBeNull();
  });

  test("T8/H1 the host sees the console link from the lobby; a player does not", async () => {
    const v = await host();
    expect(v.getByRole("link", { name: "Host console" }).getAttribute("href")).toBe(`/g/${G}/host`);
  });

  test("T8 the pack is one read-only line for every audience, with no picker", async () => {
    const player = await renderGame(<Lobby />, "lobby__player");
    expect(player.getByText("Content pack: Family")).toBeDefined();
    expect(player.queryByRole("radiogroup")).toBeNull();
    expect(player.queryByRole("radio")).toBeNull();
    expect(player.queryByLabelText("Content pack")).toBeNull();
    player.unmount();
    const hostView = await host();
    expect(hostView.getByText("Content pack: Family")).toBeDefined();
    expect(hostView.queryByRole("radio")).toBeNull();
    expect(hostView.queryByRole("combobox", { name: /pack/i })).toBeNull();
  });

  test("T8 an unknown pack id reads as a neutral label, never as Family", async () => {
    const v = await renderGame(<Lobby />, "lobby__player");
    const doc = parsed("lobby__player");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, settings: { ...view.settings, pack: "mystery" } } });
    expect(v.getByText("Content pack: Unknown pack")).toBeDefined();
    expect(v.queryByText("Content pack: Family")).toBeNull();
  });

  test("T8 fewer than three players: how many more are needed, and Start is off", async () => {
    const v = await host();
    expect(start(v).disabled).toBe(false);
    await v.push(withPlayers("lobby__host", 1, 5));
    expect(v.container.textContent).toContain("Need 2 more to start");
    expect(start(v).disabled).toBe(true);
  });

  test("T8 the share button opens the room code and invite link", async () => {
    const v = await renderGame(<Lobby />, "lobby__player");
    await press(v, "Share");
    expect(v.getByRole("dialog").textContent).toContain(`https://dc.test/g/${G}`);
    await press(v, "Open the lobby");
    expect(v.queryByRole("dialog")).toBeNull();
  });

  test("T8 host controls: target and profanity send updateSettings; no variant or spectator toggles", async () => {
    const v = await host();
    expect(v.getAllByRole("checkbox")).toHaveLength(1);
    expect(v.container.textContent).not.toMatch(/variant|spectat/i);
    await act(async () => void fireEvent.change(v.getByLabelText("Score target"), { target: { value: "5" } }));
    expect(v.sent()).toEqual([["updateSettings", { patch: { targetOverride: 5 } }]]);
    await v.reply(rejection("INVALID_ARGUMENT"));
    expect(v.getByRole("alert").textContent).toContain("That value isn't allowed");
    await click(v.getByRole("checkbox", { name: "Profanity filter" }));
    expect(v.sent()[1]).toEqual(["updateSettings", { patch: { profanity: "off" } }]);
  });

  test("T8 turning the filter on also resets an Adult pack to Family in one patch", async () => {
    const v = await host();
    const doc = parsed("lobby__host");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, settings: { ...view.settings, profanity: "off", pack: "adult" } } });
    expect(v.getByText("Content pack: Adult")).toBeDefined();
    await click(v.getByRole("checkbox", { name: "Profanity filter" }));
    expect(v.sent()).toEqual([["updateSettings", { patch: { profanity: "on", pack: "family" } }]]);
  });

  test("T8 remove asks first, then sends removePlayer; the host has no Remove for themselves", async () => {
    const v = await host();
    expect(v.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    await press(v, "Remove Name1");
    expect(v.sent()).toEqual([]);
    await press(v, "Cancel");
    await press(v, "Remove Name1");
    await press(v, "Remove");
    expect(v.sent()).toEqual([["removePlayer", { playerId: "p_aaaaaaab" }]]);
    await v.reply(rejection("NOT_FOUND"));
    expect(v.getByRole("alert").textContent).toBe("That player is no longer in the game.");
  });

  test("T8 the slot: sending locks the button, a transient failure says still trying, then a tap retries", async () => {
    const v = await host();
    await press(v, "Start game");
    expect(v.sent()).toEqual([["startGame", {}]]);
    expect(v.getByRole("status").textContent).toBe("Sending...");
    expect(start(v).disabled).toBe(true);
    await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    expect(v.getByRole("status").textContent).toBe("Still trying...");
    for (let i = 0; i < 5; i++) {
      await act(() => v.f.advance(8_000));
      await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    }
    const calls = v.f.calls.length;
    await press(v, "Couldn't confirm. Tap to retry.");
    expect(v.f.calls.length).toBe(calls + 1);
  });

  test("T8 a rejected start shows its copy", async () => {
    const v = await host();
    await press(v, "Start game");
    await v.reply(rejection("NOT_PLAYABLE", "players"));
    expect(v.getByRole("alert").textContent).toBe("You need at least 3 players to start.");
    expect(start(v).disabled).toBe(false);
  });

  test("T8 a cached lobby enables no command (WC14), and a frozen target cannot be changed", async () => {
    const v = await renderGame(<Lobby />, "lobby__host", { kind: "host", cached: true });
    expect(start(v).disabled).toBe(true);
    expect((v.getByLabelText("Score target") as HTMLSelectElement).disabled).toBe(true);
  });
});
