import { beforeEach, describe, expect, test } from "bun:test";
import type { CommandResponseLoose, ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush } from "../../test/fakes/fakeGameDeps";
import { parsed } from "../../test/fixtures";
import { CallError } from "../firebase/callable";
import { en } from "../i18n/en";
import { LAZY_COPY } from "../i18n/lazyCopy";
import { resetSessions, sessionStore, startSession, type SessionDeps } from "../session/sessionStore";
import { GameBody } from "./Game";
import { Lobby } from "./Lobby";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
type LiveV = Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
const click = (el: Element) => act(async () => void fireEvent.click(el));
const press = (v: View, name: string | RegExp) => click(v.getByRole("button", { name }));
/** The seats-first contract: the Seats at the table nameplates in join order, without the viewer's sr-only "(you)". */
const names = (v: View) => [...v.container.querySelectorAll("ol[aria-label='Seats at the table'] [data-seat-name]")].map((el) => el.textContent!.replace(/ \(you\)$/, ""));
const rosterNames = (v: View) => within(v.getByRole("list", { name: "Players" })).getAllByRole("listitem").map((li) => li.querySelector("[data-name]")!.textContent);
const chipRow = (v: View) => v.container.querySelector<HTMLElement>("[data-chips]");
const chips = (v: View) => [...(chipRow(v)?.children ?? [])].map((el) => el.textContent);
const packChip = (v: View) => v.container.querySelector<HTMLElement>("[data-pack-chip]");
const confirmRegion = (v: View) => v.container.querySelector<HTMLElement>("[data-confirm-region]");
const confirmBar = (v: View) => v.container.querySelector<HTMLElement>("[data-confirm-bar]");
const start = (v: View) => v.getByRole("button", { name: "Start game" }) as HTMLButtonElement;
const host = () => renderGame(<Lobby />, "lobby__host", { kind: "host" });
/** The host's lobby inside the scene, where the header bar carries the Host console icon (#228). */
const hostScene = () => renderGame(<GameBody gameId={G} />, "lobby__host", { kind: "host" });
/** A lobby with the first `n` players only. */
const withPlayers = (name: string, n: number, version: number): ViewDocLoose => {
  const doc = parsed(name);
  const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
  return { ...doc, version, view: { ...view, version, players: view.players.slice(0, n) } };
};

// T8 (LLD 7 section 7.2).
describe("Lobby", () => {
  test("T8 a seated player sees the seats, chips, room code and waiting line, with no Players roster or host controls", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "lobby__player");
    expect(names(v)).toEqual(["Name0", "Name1", "Name2"]);
    const seats = [...v.container.querySelectorAll("ol[aria-label='Seats at the table'] > li")];
    expect(seats).toHaveLength(3);
    expect(seats[0]!.textContent).toContain("Host");
    expect(seats[1]!.hasAttribute("data-viewer")).toBe(true);
    expect(seats[1]!.querySelector("[data-seat-name]")!.textContent).toBe("Name1 (you)");
    expect(v.queryByRole("list", { name: "Players" })).toBeNull();
    expect(chips(v)).toEqual(["Target 8", "Filter on", "Pitch off", "Family pack"]);
    expect([...v.container.querySelectorAll("[data-caption]")].map((el) => el.textContent)).toEqual(["here", "here", "here"]);
    expect(confirmRegion(v)).toBeNull();
    expect(confirmBar(v)).toBeNull();
    expect(v.container.textContent).not.toContain("Need ");
    const lobby = v.container.querySelector("[data-screen='lobby']")!;
    // #228: the room code is the header bar's subtitle, not the screen's.
    expect(v.container.querySelector("[data-scene-bar] [data-scene-subtitle]")!.textContent).toBe("Room BCDF · works 72 h");
    expect(lobby.textContent).not.toContain("BCDF");
    expect(lobby.textContent).toContain("Waiting for the host to start");
    expect(lobby.textContent).not.toContain("First to 8 points");
    expect(lobby.textContent).not.toContain("Content pack:");
    for (const gone of ["Start game", /Remove/]) expect(v.queryByRole("button", { name: gone })).toBeNull();
    expect(v.queryByRole("checkbox")).toBeNull();
    expect(v.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe(`/g/${G}/me`);
    expect(v.queryByRole("link", { name: "Host console" })).toBeNull();
  });

  test("T8/H1 the host sees the console link from the lobby; a player does not", async () => {
    const v = await hostScene();
    expect(v.getByRole("link", { name: "Host console" }).getAttribute("href")).toBe(`/g/${G}/host`);
    expect(v.container.querySelector('[data-screen="lobby"] a')).toBeNull();
  });

  test("T8 the pack is a read-only chip, with no picker", async () => {
    const player = await renderGame(<Lobby />, "lobby__player");
    expect(chips(player)).toEqual(["Target 8", "Filter on", "Pitch off", "Family pack"]);
    expect(packChip(player)).toBeNull();
    expect(chipRow(player)!.querySelector("[data-pack-chip]")).toBeNull();
    expect(chipRow(player)!.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
    expect(player.queryByRole("radiogroup")).toBeNull();
    expect(player.queryByRole("radio")).toBeNull();
    expect(player.queryByLabelText("Content pack")).toBeNull();
    player.unmount();
    const hostView = await host();
    expect(chipRow(hostView)).toBeNull();
    expect(packChip(hostView)!.textContent).toBe("Family pack");
    expect(packChip(hostView)!.tagName).toBe("SPAN");
    expect(packChip(hostView)!.className).toContain("self-start");
    expect(Boolean(hostView.getByLabelText("Pitch").compareDocumentPosition(packChip(hostView)!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(packChip(hostView)!.compareDocumentPosition(confirmRegion(hostView)!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(packChip(hostView)!.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
    expect(hostView.queryByRole("radio")).toBeNull();
    expect(hostView.queryByRole("combobox", { name: /pack/i })).toBeNull();
  });

  test("T8 an unknown pack id reads as a neutral label, never as Family", async () => {
    const v = await renderGame(<Lobby />, "lobby__player");
    const doc = parsed("lobby__player");
    const view = doc.view as LiveV;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, settings: { ...view.settings, pack: "mystery" } } });
    expect(chips(v)).toEqual(["Target 8", "Filter on", "Pitch off", "Unknown pack"]);
    expect(chips(v)).not.toContain("Family pack");
    expect(chips(v)).not.toContain("Adult pack");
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
    expect(v.getAllByRole("checkbox")).toHaveLength(2); // profanity and pitch (#162)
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
    const view = doc.view as LiveV;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, settings: { ...view.settings, profanity: "off", pack: "adult" } } });
    expect(chipRow(v)).toBeNull();
    expect(packChip(v)!.textContent).toBe("Adult pack");
    await click(v.getByRole("checkbox", { name: "Profanity filter" }));
    expect(v.sent()).toEqual([["updateSettings", { patch: { profanity: "on", pack: "family" } }]]);
  });

  test("T8 remove asks first, then sends removePlayer; the host has no Remove for themselves", async () => {
    const v = await host();
    expect(rosterNames(v)).toEqual(["Name0", "Name1", "Name2"]);
    expect(v.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    await press(v, "Remove Name1");
    expect(v.sent()).toEqual([]);
    await waitFor(() => expect(v.getByRole("dialog")).toBeDefined());
    await click(within(v.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await press(v, "Remove Name1");
    await waitFor(() => expect(v.getByRole("dialog")).toBeDefined());
    await click(within(v.getByRole("dialog")).getByRole("button", { name: "Remove" }));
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

  // #233 V3: the host's Start game, need-more, both SlotStatus lines and command errors live in one sticky confirm region/bar.
  test("V3 host lobby has one sticky confirm region and bar holding Start, need-more, slot statuses and errors; a seated player has none", async () => {
    const v = await host();
    const region = confirmRegion(v)!;
    const bar = confirmBar(v)!;
    expect(region).not.toBeNull();
    expect(bar).not.toBeNull();
    expect(region.className).toContain("sticky");
    expect(region.className).toContain("bottom-0");
    expect(region.className).toContain("mt-auto");
    expect(region.className).toContain("bg-bg");
    expect(bar.parentElement).toBe(region);
    expect(bar.contains(start(v))).toBe(true);
    await v.push(withPlayers("lobby__host", 1, 5));
    expect(region.textContent).toContain("Need 2 more to start");
    expect(start(v).disabled).toBe(true);
    expect(bar.contains(start(v))).toBe(true);
    await act(async () => void fireEvent.change(v.getByLabelText("Score target"), { target: { value: "5" } }));
    expect(region.contains(v.getByRole("status"))).toBe(true);
    expect(v.getByRole("status").textContent).toBe("Sending...");
    await v.reply(rejection("INVALID_ARGUMENT"));
    expect(region.contains(v.getByRole("alert"))).toBe(true);
    await v.push(withPlayers("lobby__host", 3, 6));
    await press(v, "Start game");
    expect(region.contains(v.getByRole("status"))).toBe(true);
    expect(v.getByRole("status").textContent).toBe("Sending...");
    await v.reply(rejection("NOT_PLAYABLE", "players"));
    expect(region.contains(v.getByRole("alert"))).toBe(true);
    expect(region.textContent).not.toContain("Need ");
    v.unmount();
    const player = await renderGame(<Lobby />, "lobby__player");
    expect(confirmRegion(player)).toBeNull();
    expect(confirmBar(player)).toBeNull();
    expect(player.queryByRole("button", { name: "Start game" })).toBeNull();
    player.unmount();
  });
});

// LC1 (#209; LLD 7 sections 7.2, 7.4 and 9.1): the shared read-only chip row, its exact copy and the host-only roster.
describe("Lobby settings chips (LC1)", () => {
  const packText = (pack: string): string => (pack === "family" ? "Family pack" : pack === "adult" ? "Adult pack" : "Unknown pack");
  const stateDoc = (fixture: string, version: number, state: { target: number; targetOverride: number | null; filter: "on" | "off"; pitch: boolean; pack: string }): ViewDocLoose => {
    const doc = parsed(fixture);
    const view = doc.view as LiveV;
    return {
      ...doc,
      version,
      view: {
        ...view,
        version,
        target: state.target,
        settings: { ...view.settings, targetOverride: state.targetOverride, profanity: state.filter, pack: state.pack, variants: { ...view.settings.variants, pitch: state.pitch } },
      },
    } as ViewDocLoose;
  };
  const assertStaticChipRow = (v: View, expected: string[]) => {
    expect(chips(v)).toEqual(expected);
    const row = chipRow(v);
    expect(row).not.toBeNull();
    expect(packChip(v), "pack marker is host-standalone only").toBeNull();
    expect(row!.querySelectorAll("[data-pack-chip]")).toHaveLength(0);
    expect(row!.className).toContain("flex-wrap");
    expect(row!.className).toContain("gap-2");
    expect(row!.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
    for (const chip of [...row!.children] as HTMLElement[]) {
      expect(chip.tagName).toBe("SPAN");
      expect(chip.hasAttribute("tabindex")).toBe(false);
      expect(chip.tabIndex).toBeLessThan(0);
      expect(chip.getAttribute("role")).toBeNull();
      expect(chip.className).toContain("rounded-full");
      expect(chip.className).toContain("bg-tile");
      expect(chip.className).toContain("text-fg");
    }
    expect(v.queryByRole("radio")).toBeNull();
    expect(v.queryByLabelText("Content pack")).toBeNull();
  };

  // #233 V2: the host sees editable Target, Filter and Pitch once plus exactly one static pack chip and no duplicate chip row.
  test("LC1 host Lobby pins the exact pack chip text for every pack state, with the three controls once and no full chip row", async () => {
    const v = await host();
    let version = 100;
    let n = 0;
    for (const filter of ["on", "off"] as const) {
      for (const pitch of [false, true]) {
        for (const pack of ["family", "adult", "mystery"]) {
          const target = 5 + (n % 6);
          const state = { target, targetOverride: target === 10 ? 9 : target + 1, filter, pitch, pack };
          await v.push(stateDoc("lobby__host", version++, state));
          expect(chipRow(v)).toBeNull();
          const chip = packChip(v)!;
          expect(chip).not.toBeNull();
          expect(chip.textContent).toBe(packText(pack));
          expect(chip.tagName).toBe("SPAN");
          expect(chip.className).toContain("rounded-full");
          expect(chip.className).toContain("bg-tile");
          expect(chip.className).toContain("text-fg");
          expect(chip.className).toContain("self-start");
          expect(Boolean(v.getByLabelText("Pitch").compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
          expect(chip.tabIndex).toBeLessThan(0);
          expect(chip.getAttribute("role")).toBeNull();
          expect(chip.querySelectorAll("button, a, input, select, textarea, [tabindex], [role], [contenteditable]")).toHaveLength(0);
          expect(v.getAllByLabelText("Score target")).toHaveLength(1);
          expect(v.getAllByLabelText("Profanity filter")).toHaveLength(1);
          expect(v.getAllByLabelText("Pitch")).toHaveLength(1);
          expect(v.getAllByRole("checkbox")).toHaveLength(2);
          expect(v.queryByRole("combobox", { name: /pack/i })).toBeNull();
          expect(v.getAllByRole("button", { name: "Start game" })).toHaveLength(1);
          expect(rosterNames(v)).toEqual(["Name0", "Name1", "Name2"]);
          expect(v.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
          n++;
        }
      }
    }
  });

  // Cross-step review #233: the host still sees the game's resolved score target, in the Automatic option label.
  test("LC1 host Lobby shows the resolved score target in the Automatic option and updates it with the view", async () => {
    const v = await host();
    const select = () => v.getByLabelText("Score target") as HTMLSelectElement;
    expect(select().options[0]!.textContent).toBe("Automatic (8)");
    expect(select().selectedOptions[0]!.textContent).toBe("Automatic (8)");
    await v.push(stateDoc("lobby__host", 200, { target: 6, targetOverride: null, filter: "on", pitch: true, pack: "family" }));
    expect(select().options[0]!.textContent).toBe("Automatic (6)");
    expect(select().selectedOptions[0]!.textContent).toBe("Automatic (6)");
    await v.push(stateDoc("lobby__host", 201, { target: 6, targetOverride: 5, filter: "on", pitch: true, pack: "family" }));
    expect(select().options[0]!.textContent).toBe("Automatic (6)");
    expect(select().value).toBe("5");
  });

  test("LC1 seated-player Lobby pins the exact chip text for every filter, pitch and pack state, with no roster and no controls", async () => {
    const v = await renderGame(<Lobby />, "lobby__player");
    let version = 100;
    let n = 0;
    for (const filter of ["on", "off"] as const) {
      for (const pitch of [false, true]) {
        for (const pack of ["family", "adult", "mystery"]) {
          const target = 5 + (n % 6);
          await v.push(stateDoc("lobby__player", version++, { target, targetOverride: target === 10 ? 9 : target + 1, filter, pitch, pack }));
          assertStaticChipRow(v, [`Target ${target}`, filter === "on" ? "Filter on" : "Filter off", pitch ? "Pitch on" : "Pitch off", packText(pack)]);
          expect(v.queryByRole("list", { name: "Players" })).toBeNull();
          expect(v.queryByRole("checkbox")).toBeNull();
          expect(v.queryByRole("combobox")).toBeNull();
          n++;
        }
      }
    }
  });

  test("LC1 the host-only roster stays compact and keeps its Remove controls; a seated player has no Players list", async () => {
    const seatedHost = await host();
    expect(rosterNames(seatedHost)).toEqual(["Name0", "Name1", "Name2"]);
    expect(within(seatedHost.getByRole("list", { name: "Players" })).getByText("Name0").closest("li")!.textContent).toContain("You");
    expect(within(seatedHost.getByRole("list", { name: "Players" })).getByText("Name0").closest("li")!.textContent).toContain("Host");
    seatedHost.unmount();
    const unseated = await renderGame(<Lobby />, "lobby__unseatedHost", { kind: "host" });
    expect(rosterNames(unseated)).toEqual(["Name1", "Name2"]);
    expect(unseated.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    unseated.unmount();
    const player = await renderGame(<GameBody gameId="g" />, "lobby__player");
    expect(player.queryByRole("list", { name: "Players" })).toBeNull();
  });

  test("LC1 copy: chip labels are typed entry keys; lobby.target is gone; lazy-only pack copy lives in lazyCopy", () => {
    for (const key of ["settings.chipTarget", "settings.filterOn", "settings.filterOff", "settings.pitchOn", "settings.pitchOff", "settings.chipFamily", "settings.chipAdult"]) expect(Object.keys(en)).toContain(key);
    expect(Object.keys(en)).not.toContain("lobby.target");
    for (const key of ["settings.packLine", "settings.packFamily", "settings.packAdult"]) expect(Object.keys(en)).not.toContain(key);
    expect(Object.keys(en)).toContain("settings.packUnknown");
    expect(LAZY_COPY["settings.packLine" as keyof typeof LAZY_COPY]).toBe("Content pack: {pack}");
    expect(LAZY_COPY["settings.packFamily" as keyof typeof LAZY_COPY]).toBe("Family");
  });
});

// 6.5a (#162; LLD 7 sections 7.2, 7.5; LLD 5 section 2.4): the host's pitch switch. `variants` is replaced wholesale, so the
// patch carries the current object with only `pitch` flipped.
const withPitch = (fixture: string, pitch: boolean, version: number): ViewDocLoose => {
  const doc = parsed(fixture);
  const view = doc.view as LiveV;
  return { ...doc, version, view: { ...view, version, settings: { ...view.settings, variants: { ...view.settings.variants, pitch } } } } as ViewDocLoose;
};
const pitchBox = (v: View) => v.getByRole("checkbox", { name: "Pitch" }) as HTMLInputElement;

describe("Lobby host pitch switch (P1 to P8)", () => {
  test("P1 the host sees a Pitch checkbox that equals variants.pitch", async () => {
    const v = await host();
    await v.push(withPitch("lobby__host", false, 70));
    expect(pitchBox(v).checked).toBe(false);
    await v.push(withPitch("lobby__host", true, 71));
    expect(pitchBox(v).checked).toBe(true);
  });

  test("P2 and P3 off then on: one command each, the patch is only variants, current with pitch flipped", async () => {
    const v = await host();
    await v.push(withPitch("lobby__host", true, 70));
    const variants = (parsed("lobby__host").view as LiveV).settings.variants;
    await click(pitchBox(v));
    expect(v.sent()).toEqual([["updateSettings", { patch: { variants: { ...variants, pitch: false } } }]]);
    expect(Object.keys((v.sent()[0]![1] as { patch: object }).patch)).toEqual(["variants"]);
    await v.reply({ ok: true, version: 71, replay: false, sv: 1, view: withPitch("lobby__host", false, 71).view } as CommandResponseLoose);
    await click(pitchBox(v));
    expect(v.sent()[1]).toEqual(["updateSettings", { patch: { variants: { ...variants, pitch: true } } }]);
    expect(v.sent()).toHaveLength(2);
  });

  test("P4 a player and a spectator have no pitch control", async () => {
    const p = await renderGame(<Lobby />, "lobby__player");
    expect(p.queryByRole("checkbox", { name: "Pitch" })).toBeNull();
    p.unmount();
    const s = await renderGame(<Lobby />, "lobby__spectator");
    expect(s.queryByRole("checkbox", { name: "Pitch" })).toBeNull();
  });

  test("P6 a WRONG_PHASE rejection shows the section 9.4 copy and the checkbox keeps the view value", async () => {
    const v = await host();
    await v.push(withPitch("lobby__host", true, 70));
    await click(pitchBox(v));
    await v.reply(rejection("WRONG_PHASE"));
    expect(v.getByRole("alert").textContent).toContain("That isn't available right now. The game has moved on.");
    expect(pitchBox(v).checked).toBe(true);
  });

  test("P7 the checkbox is disabled while the host slot is sending", async () => {
    const v = await host();
    await click(pitchBox(v));
    expect(pitchBox(v).disabled).toBe(true);
  });

  test("P8 accessible name, a 44 px target and the hint through aria-describedby", async () => {
    const v = await host();
    const box = pitchBox(v);
    expect(box.closest("label")!.className).toContain("min-h-11");
    const hint = box.getAttribute("aria-describedby");
    expect(hint).not.toBeNull();
    expect(document.getElementById(hint!)!.textContent).toBe("Players can add a short line when they play a card.");
  });
});

// 10.6 V8: a signed-in non-host genuinely resolves as the seat session, sees no host controls, and saves on the seat app/uid.
describe("Lobby signed-in non-host (V8, 10.6)", () => {
  test("V8 a signed-in non-host resolves first as seat, sees no host controls, and bookmarks save on the seat app under the seat uid", async () => {
    const seatUid = `seat:${G}:p_aaaaaaab`;
    const deps: SessionDeps = {
      getPending: () => null,
      facts: async () => ({
        gameUserUid: seatUid,
        gameUserAnonymous: false,
        hostSignedIn: true,
        registryRole: "seat",
        storedSecret: "s",
        hostViewDocExists: async () => false,
      }),
      redeem: async () => ({ kind: "seat", playerId: "p_aaaaaaab" }),
    };
    await startSession(G, deps);
    const live = sessionStore.get().sessions[G]!;
    expect(live).toEqual({ status: "live", kind: "seat", gameId: G, appName: `game-${G}`, playerId: "p_aaaaaaab", secret: "s" });
    const resolved = live as Extract<typeof live, { status: "live" }>;
    const fake = fakeServices();

    const lobby = await renderGame(<GameBody gameId={G} />, "lobby__player", { fake, resolved });
    expect(lobby.game.kind).toBe("seat");
    expect(lobby.game.appName).toBe(`game-${G}`);
    expect(lobby.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe(`/g/${G}/me`);
    expect(lobby.queryByRole("link", { name: "Host console" })).toBeNull();
    expect(lobby.queryByRole("button", { name: "Start game" })).toBeNull();
    expect(lobby.queryByRole("list", { name: "Players" })).toBeNull();
    expect(lobby.queryByRole("checkbox")).toBeNull();
    lobby.unmount();

    const hand = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted", { fake, resolved, uidValue: seatUid });
    expect(hand.queryByRole("link", { name: "Host console" })).toBeNull();
    expect(hand.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe(`/g/${G}/me`);
    const bookmark = await hand.findByRole("button", { name: "Save: card c_00000000b4" });
    const saves = await (async () => {
      for (let i = 0; i < 20 && hand.f.listens.filter((l) => l.path.includes("/saves/")).length === 0; i++) await act(flush);
      return hand.f.listens.filter((l) => l.path.includes("/saves/"))[0]!;
    })();
    expect([saves.appName, saves.path]).toEqual([`game-${G}`, `games/${G}/saves/${seatUid}`]);
    await click(bookmark);
    expect(hand.f.saveCalls).toHaveLength(1);
    expect(hand.f.saveCalls[0]!.appName).toBe(`game-${G}`);
    expect(hand.f.saveCalls[0]!.request).toEqual({ gameId: G, text: "card c_00000000b4", saved: true });
    hand.unmount();
  });
});
