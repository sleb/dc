import { beforeEach, describe, expect, test } from "bun:test";
import type { GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { resetUi } from "../lib/uiStore";
import { resetSessions } from "../session/sessionStore";
import { resetCommandNotice } from "./CommandNotice";
import { Game, GameBody } from "./Game";

// #126 (LLD 7 sections 7.1, 7.4, 9.2): when a player leaves or is removed mid-round, the remaining players and spectators
// are told once, by name, and whether the leaver's card was withdrawn. Never card text or ids.
beforeEach(() => (resetSessions(), resetUi(), resetCommandNotice()));

type Live = Extract<GameViewLoose, { kind: "live" }>;
type Departure = { round: number | null; withdrawn: boolean } | null;
const LEAVER = "p_aaaaaaae"; // Name4, a submitter in judging__player-submitter
const OTHER = "p_aaaaaaab"; // Name1, the judge there

function withDepartures(name: string, version: number, gone: Record<string, { status: "left" | "removed"; departure: Departure }>, over: Partial<Live> = {}): ViewDocLoose {
  const doc = parsed(name);
  const view = doc.view as Live;
  const players = view.players.map((p) => (p.id in gone ? { ...p, ...gone[p.id]! } : p));
  return { ...doc, version, view: { ...view, version, players, ...over } } as ViewDocLoose;
}

function fakeRemembered(seen?: string[]) {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: 9, lastWaitingOnMe: false, lastSeenAt: 1, ...(seen && { seenDepartures: seen }) });
  return fake;
}

const notices = (v: { container: HTMLElement }) => [...v.container.querySelectorAll<HTMLElement>("[data-departure-notice]")];
const region = (v: { container: HTMLElement }) => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only')!;

describe("departure notice (#126)", () => {
  test("W1 a remote leave in the current round shows the withdrawn variant once, by name, and announces it once in the one live region", async () => {
    const v = await renderGame(<Game gameId={G} />, "judging__player-submitter", { fake: fakeRemembered() });
    await v.settle();
    expect(notices(v)).toHaveLength(0);
    await v.push(withDepartures("judging__player-submitter", 50, { [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } } }));
    await v.settle();
    expect(notices(v).map((n) => n.textContent)).toEqual([expect.stringContaining("Name4 left; their card was withdrawn")]);
    expect(region(v).textContent).toContain("Name4 left; their card was withdrawn");
    // The notice is not a second live region (LLD 7 section 9.2).
    expect(v.container.querySelectorAll("[aria-live]")).toHaveLength(1);
    // A later snapshot does not repeat the announcement, and the notice stays single.
    await v.push(withDepartures("judging__player-submitter", 51, { [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } } }));
    await v.settle();
    expect(region(v).textContent).toBe("");
    expect(notices(v)).toHaveLength(1);
  });

  test("W1 the four variants: left or removed, with or without a withdrawn card", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "judging__player-submitter", { fake: fakeRemembered() });
    await v.settle();
    await v.push(withDepartures("judging__player-submitter", 50, {
      p_aaaaaaaa: { status: "left", departure: { round: 1, withdrawn: false } },
      [OTHER]: { status: "removed", departure: { round: 1, withdrawn: false } },
      p_aaaaaaac: { status: "removed", departure: { round: 1, withdrawn: true } },
      [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } },
    }));
    await v.settle();
    expect(notices(v).map((n) => n.querySelector("span")?.textContent)).toEqual([
      "Name0 left",
      "Name1 was removed",
      "Name2 was removed; their card was withdrawn",
      "Name4 left; their card was withdrawn",
    ]);
  });

  test("W1 a departure from another round, or from before play (round null), is not shown", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "judging__player-submitter", { fake: fakeRemembered() });
    await v.settle();
    await v.push(withDepartures("judging__player-submitter", 50, {
      [LEAVER]: { status: "left", departure: { round: 2, withdrawn: true } },
      [OTHER]: { status: "removed", departure: { round: null, withdrawn: false } },
    }));
    await v.settle();
    expect(notices(v)).toHaveLength(0);
  });

  test("W2 Dismiss records the id in the registry and hides it; a remount with the same view does not bring it back", async () => {
    const fake = fakeRemembered();
    const v = await renderGame(<GameBody gameId={G} />, "judging__player-submitter", { fake });
    await v.settle();
    await v.push(withDepartures("judging__player-submitter", 50, { [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } } }));
    await v.settle();
    expect(notices(v)).toHaveLength(1);
    const dismiss = notices(v)[0]!.querySelector("button")!;
    await act(async () => dismiss.click());
    await v.settle();
    expect(notices(v)).toHaveLength(0);
    expect(fake.calls("markSeenDeparture")).toEqual([["markSeenDeparture", G, LEAVER]]);
    expect(fake.remembered[0]!.seenDepartures).toEqual([LEAVER]);
    v.unmount();
    resetSessions();
    const again = await renderGame(<GameBody gameId={G} />, null, { fake });
    await again.push(withDepartures("judging__player-submitter", 50, { [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } } }));
    await again.settle();
    expect(notices(again)).toHaveLength(0);
  });

  test("W2 a departure the registry already saw is not shown; an unseen one beside it is", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null, { fake: fakeRemembered([LEAVER]) });
    await v.push(withDepartures("judging__player-submitter", 50, {
      [LEAVER]: { status: "left", departure: { round: 1, withdrawn: true } },
      [OTHER]: { status: "removed", departure: { round: 1, withdrawn: false } },
    }));
    await v.settle();
    expect(notices(v).map((n) => n.querySelector("span")?.textContent)).toEqual(["Name1 was removed"]);
  });

  // Review 4867654118: an unseated host stays on a live host view after removing or leaving their own seat; that is their
  // own departure, so it gets no toast and no announcement. Another player's departure beside it still does.
  test("W4 an unseated host is not told about their own seat's departure, only about others'", async () => {
    for (const status of ["removed", "left"] as const) {
      const v = await renderGame(<Game gameId={G} />, "judging__unseatedHost", { kind: "host", fake: fakeRemembered() });
      await v.settle();
      await v.push(withDepartures("judging__unseatedHost", 50, { p_aaaaaaaa: { status, departure: { round: 1, withdrawn: true } } }));
      await v.settle();
      expect([status, notices(v).length, region(v).textContent]).toEqual([status, 0, ""]);
      await v.push(withDepartures("judging__unseatedHost", 51, {
        p_aaaaaaaa: { status, departure: { round: 1, withdrawn: true } },
        [OTHER]: { status: "left", departure: { round: 1, withdrawn: false } },
      }));
      await v.settle();
      expect([status, notices(v).map((n) => n.querySelector("span")?.textContent), region(v).textContent]).toEqual([status, ["Name1 left"], "Name1 left"]);
      v.unmount();
      resetSessions();
    }
  });

  test("W3 the spectator Board shows it too, and neither the notice nor any label carries card text or ids", async () => {
    const v = await renderGame(<Game gameId={G} />, "submitting__spectator");
    await v.settle();
    await v.push(withDepartures("submitting__spectator", 50, { p_aaaaaaac: { status: "left", departure: { round: 2, withdrawn: true } } }, {}));
    await v.settle();
    expect(v.container.querySelector('[data-screen="board"]')).not.toBeNull();
    const [notice] = notices(v);
    expect(notice?.textContent).toContain("Name2 left; their card was withdrawn");
    expect(region(v).textContent).toContain("Name2 left; their card was withdrawn");
    const labels = [notice!, ...notice!.querySelectorAll("*")].map((e) => `${e.textContent} ${e.getAttribute("aria-label") ?? ""}`).join(" ");
    expect(labels).not.toMatch(/c_[0-9a-z]{10}/);
    expect(labels).not.toMatch(/p_[a-z]{8}/);
  });
});
