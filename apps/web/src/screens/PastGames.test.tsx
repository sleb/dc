import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, within } from "@testing-library/react";
import { fakeServices, gamesPage, G, SECRET } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { CallError } from "../firebase/callable";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { PastGames } from "./PastGames";

beforeEach(resetSessions);

const B = "BbCdEfGhIjKlMnOpQrSt";
const C = "CcCdEfGhIjKlMnOpQrSt";
const D = "DdCdEfGhIjKlMnOpQrSt";
const day = (d: number) => Date.UTC(2026, 5, d, 12);
const shown = (ms: number) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(ms);
const kept = (gameId: string, finalPhase: "FINISHED" | "ENDED", lastOpenedAt: number, name?: string) => ({ gameId, role: "seat" as const, ...(name && { name }), finalPhase, lastOpenedAt, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 });

type View = Awaited<ReturnType<typeof renderWith>>;
const open = (setup: (f: ReturnType<typeof fakeServices>) => void = () => {}) => {
  const fake = fakeServices();
  fake.user = null;
  setup(fake);
  return renderWith(<PastGames />, { fake });
};
const press = async (v: View, name: string | RegExp) => {
  await act(async () => void fireEvent.click(v.getByRole("button", { name })));
  await v.settle();
};
const rows = (v: View) => v.queryAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/g/"));

// LLD 7 sections 2.2 and 7.2: the finished games this device knows, newest first.
describe("PastGames (#178)", () => {
  test("lists finished hosted and remembered games newest first, each with a date and a link; unfinished ones are left out", async () => {
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [kept(G, "FINISHED", day(10), "Ann"), { gameId: D, role: "seat" as const, lastOpenedAt: day(20), lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 }];
      f.games = gamesPage([
        { gameId: B, roomCode: null, phase: "FINISHED", playerCount: 6, createdAt: day(15) },
        { gameId: C, roomCode: null, phase: "ENDED", playerCount: 3, createdAt: day(5) },
        { gameId: "EeCdEfGhIjKlMnOpQrSt", roomCode: "LMNP", phase: "PLAYING", createdAt: day(25) },
      ]);
    });
    expect(v.container.querySelector("[data-screen]")?.getAttribute("data-screen")).toBe("past-games");
    expect(v.getByRole("heading", { name: "Past games" })).toBeDefined();
    expect(rows(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${B}`, `/g/${G}`, `/g/${C}`]);
    expect(rows(v)[0]!.textContent).toContain("Game · Finished · 6 players");
    expect(rows(v)[0]!.textContent).toContain(shown(day(15)));
    expect(rows(v)[1]!.textContent).toContain("Playing as Ann");
    expect(rows(v)[1]!.textContent).toContain("Finished");
    expect(rows(v)[1]!.textContent).not.toMatch(/\d+ players?/); // the registry holds no player count
    expect(rows(v)[1]!.textContent).toContain(shown(day(10)));
    expect(rows(v)[2]!.textContent).toContain("Ended");
    expect(rows(v)[2]!.textContent).toContain("3 players");
    expect(v.getByRole("link", { name: "Back to home" }).getAttribute("href")).toBe("/");
  });

  test("a hosted row wins over the registry's, unless the registry holds a seat; each game once", async () => {
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [{ ...kept(B, "FINISHED", day(1)), role: "host" as const }, kept(C, "FINISHED", day(2), "Cy")];
      f.games = gamesPage([{ gameId: B, roomCode: null, phase: "FINISHED", playerCount: 4, createdAt: day(3) }, { gameId: C, roomCode: null, phase: "FINISHED", playerCount: 4, createdAt: day(3) }]);
    });
    expect(rows(v)).toHaveLength(2);
    expect(rows(v).find((l) => l.getAttribute("href") === `/g/${B}`)!.textContent).toContain("4 players");
    expect(rows(v).find((l) => l.getAttribute("href") === `/g/${C}`)!.textContent).toContain("Playing as Cy");
  });

  test("it names no winner or standing, and no secret or other player's data is in the page", async () => {
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [kept(G, "FINISHED", day(10), "Ann")];
      f.seats.set(G, { secret: SECRET, playerId: "p_abcdefgh" });
      f.games = gamesPage([{ gameId: B, roomCode: null, phase: "FINISHED", createdAt: day(15) }]);
    });
    const text = v.container.textContent ?? "";
    expect(text).not.toMatch(/winner|score|won/i);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("p_abcdefgh");
    expect(v.container.innerHTML).not.toContain(SECRET);
  });

  test("the empty state says so and goes back home", async () => {
    const v = await open();
    expect(v.container.textContent).toContain("No finished games");
    expect(v.getByRole("link", { name: "Back to home" }).getAttribute("href")).toBe("/");
    expect(rows(v)).toEqual([]);
  });

  test("signed out: only the remembered finished games, and no host call", async () => {
    const v = await open((f) => void (f.remembered = [kept(G, "ENDED", day(10), "Ann")]));
    expect(v.fake.calls("games")).toEqual([]);
    expect(rows(v)).toHaveLength(1);
  });

  test("signed in: Show more asks with the cursor and appends; a double tap loads once", async () => {
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.games = gamesPage([{ gameId: B, roomCode: null, phase: "FINISHED", createdAt: day(15) }], { createdAt: 5, gameId: B });
    });
    let release!: (page: ReturnType<typeof gamesPage>) => void;
    v.fake.games = new Promise((resolve) => (release = resolve));
    await press(v, "Show more");
    await press(v, "Show more");
    expect(v.fake.calls("games").filter((c) => c[1] !== undefined)).toEqual([["games", { createdAt: 5, gameId: B }]]);
    release(gamesPage([{ gameId: C, roomCode: null, phase: "ENDED", createdAt: day(16) }]));
    await v.settle();
    expect(rows(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${C}`, `/g/${B}`]); // merged by date
    expect(v.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("a returned or thrown CLIENT_OUTDATED raises the outdated block", async () => {
    const returned = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = { ok: false, reason: "CLIENT_OUTDATED", version: 0, sv: 1 })));
    expect(sessionStore.get().blocked).toBe("outdated");
    expect(returned.queryByRole("alert")).toBeNull();
    returned.unmount();
    resetSessions();
    await open((f) => ((f.user = { uid: "h", email: null }), (f.games = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }))));
    expect(sessionStore.get().blocked).toBe("outdated");
  });

  test("a failed list shows the error with Retry, not an empty list, and Retry recovers", async () => {
    const v = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = new CallError("functions/unavailable"))));
    expect(v.getByRole("alert").textContent).toContain("Couldn't load your games");
    expect(v.container.textContent).not.toContain("No finished games");
    v.fake.games = gamesPage([{ gameId: B, roomCode: null, phase: "FINISHED" }]);
    await press(v, "Retry");
    expect(rows(v)).toHaveLength(1);
    expect(v.queryByRole("alert")).toBeNull();
  });

  test("unreadable storage reads as no remembered games; loading shows a busy state", async () => {
    const broken = await open((f) => ((f.services.registry.listGames = () => Promise.reject(new Error("idb"))), (f.user = { uid: "h", email: null }), (f.games = gamesPage([{ gameId: B, roomCode: null, phase: "FINISHED" }]))));
    expect(rows(broken)).toHaveLength(1);
    broken.unmount();
    const loading = await open((f) => (f.services.registry.listGames = () => new Promise<never>(() => {})));
    expect(loading.container.querySelector("[aria-busy]")).not.toBeNull();
  });
});

// #259 (LLD 7 sections 2.2 and 7.2): the shared Games switch always shows both entries with Past games current.
describe("PastGames: shared Games switch (#259)", () => {
  test("always renders Live to / without aria-current and Past games to /games current, both 44 px and no count", async () => {
    const v = await open();
    const nav = v.getByRole("navigation", { name: "Games" });
    const live = within(nav).getByRole("link", { name: "Live" });
    const past = within(nav).getByRole("link", { name: "Past games" });
    expect(live.getAttribute("href")).toBe("/");
    expect(live.getAttribute("aria-current")).toBeNull();
    expect(past.getAttribute("href")).toBe("/games");
    expect(past.getAttribute("aria-current")).toBe("page");
    expect(past.textContent).toBe("Past games");
    expect(live.className).toMatch(/min-h-(11|12)/);
    expect(past.className).toMatch(/min-h-(11|12)/);
  });

  test("renders the switch while the lists load too", async () => {
    const v = await open((f) => (f.services.registry.listGames = () => new Promise<never>(() => {})));
    const nav = v.getByRole("navigation", { name: "Games" });
    expect(within(nav).getByRole("link", { name: "Past games" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Live" }).getAttribute("href")).toBe("/");
  });
});
