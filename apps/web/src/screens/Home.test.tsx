import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, within } from "@testing-library/react";
import { fakeServices, resetUuids, G, gamesPage, SECRET } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { CallError } from "../firebase/callable";
import { resetUi, uiStore } from "../lib/uiStore";
import { clearPendingRejoin, getPendingRejoin } from "../session/boot";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { Home } from "./Home";

beforeEach(() => (resetUi(), resetSessions(), clearPendingRejoin(), resetUuids()));

type View = Awaited<ReturnType<typeof renderWith>>;
const open = (setup: (f: ReturnType<typeof fakeServices>) => void = () => {}) => {
  const fake = fakeServices();
  fake.user = null;
  setup(fake);
  return renderWith(<Home />, { fake });
};
// The paste field rides the lazy Sheets chunk, so the label may take a tick the first time in a process.
const type = async (v: View, label: string, value: string) => {
  const field = await v.findByLabelText(label);
  await act(() => void fireEvent.change(field, { target: { value } }));
};
const press = async (v: View, name: string | RegExp) => {
  await act(async () => void fireEvent.click(v.getByRole("button", { name })));
  await v.settle();
};
const record = (gameId: string, role: "seat" | "host", name?: string) => ({ gameId, role, ...(name && { name }), lastOpenedAt: 1, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 });
const gameLinks = (v: View) => v.queryAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/g/"));

// T10 (LLD 7 section 7.2).
describe("Home", () => {
  test("T10 with no games: the join form, Paste a link and Host a game only", async () => {
    const v = await open();
    expect(v.getByRole("heading", { name: "Deep Cuts" })).toBeDefined();
    expect(v.getByLabelText("Room code")).toBeDefined();
    expect(v.getByRole("link", { name: "Host a game" }).getAttribute("href")).toBe("/host");
    expect(v.container.textContent).not.toContain("Your games");
    expect(v.fake.calls("games")).toEqual([]);
  });

  test("T10 join by code: upper-cased, then the game and the save-link sheet", async () => {
    const v = await open();
    await type(v, "Room code", " bcdf ");
    await type(v, "Your name", "Ann");
    await press(v, "Join game");
    expect(v.fake.calls("join")).toEqual([["join", { code: "BCDF" }, "Ann", "00000000-0000-4000-8000-000000000001"]]);
    expect(v.at()).toBe(`/g/${G}`);
    expect(uiStore.get().sheet).toEqual({ kind: "saveLink", gameId: G });
  });

  test("T4 a join into a game this device holds asks the switch question as the whole screen", async () => {
    const v = await open((f) => void (f.services.join.held = async () => ({ kind: "seat", playerId: "p_otherone", name: "Sam" })));
    await type(v, "Room code", "BCDF");
    await type(v, "Your name", "Ann");
    await act(async () => void fireEvent.click(v.getByRole("button", { name: "Join game" })));
    await v.settle();
    expect(v.getAllByRole("main")).toHaveLength(1);
    expect(v.getAllByRole("heading")).toHaveLength(1);
    expect(v.getByRole("heading").textContent).toBe("Switch to this link?");
    expect(v.getByText("This device is signed in as Sam in this game. Switch to this link?")).toBeDefined();
    expect(v.queryByRole("link", { name: "Host a game" })).toBeNull();
    expect(v.queryByLabelText("Room code")).toBeNull();
    await act(async () => void fireEvent.click(v.getByRole("button", { name: "Keep this seat" })));
    await v.settle();
    expect(v.at()).toBe(`/g/${G}`);
  });

  test("T10 the join button needs four characters and a name; a miss shows the uniform copy", async () => {
    const v = await open((f) => (f.join = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 }));
    const join = () => v.getByRole("button", { name: "Join game" }) as HTMLButtonElement;
    await type(v, "Your name", "Ann");
    await type(v, "Room code", "BCD");
    expect(join().disabled).toBe(true);
    await type(v, "Room code", "BCDF");
    expect(join().disabled).toBe(false);
    await press(v, "Join game");
    expect(v.getByRole("alert").textContent).toContain("We couldn't find that game.");
    expect(v.at()).toBe("/");
  });

  test("T10 Your games: remembered seats and the signed-in host's list, once each", async () => {
    const other = "BbCdEfGhIjKlMnOpQrSt";
    const hosted = "CcCdEfGhIjKlMnOpQrSt";
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [record(G, "seat", "Ann"), record(other, "host")];
      f.games = gamesPage([{ gameId: other, roomCode: "GHJK" }, { gameId: hosted, roomCode: "LMNP" }]);
    });
    expect(gameLinks(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${G}`, `/g/${other}`, `/g/${hosted}`]);
    expect(gameLinks(v)[0]!.textContent).toContain("Playing as Ann");
    expect(gameLinks(v)[1]!.textContent).toContain("GHJK");
    expect(gameLinks(v)[2]!.textContent).toContain("LMNP");
  });

  test("#178 finished games leave Your games: hosted FINISHED/ENDED rows and remembered finalPhase records; the unfinished stay", async () => {
    const [done, ended, live, mine] = ["BbCdEfGhIjKlMnOpQrSt", "CcCdEfGhIjKlMnOpQrSt", "DdCdEfGhIjKlMnOpQrSt", "EeCdEfGhIjKlMnOpQrSt"];
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [{ ...record(G, "seat", "Ann"), finalPhase: "FINISHED" as const }, record(mine, "seat", "Bo")];
      f.games = gamesPage([{ gameId: done, roomCode: null, phase: "FINISHED" }, { gameId: ended, roomCode: null, phase: "ENDED" }, { gameId: live, roomCode: "LMNP", phase: "PLAYING" }]);
    });
    expect(gameLinks(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${mine}`, `/g/${live}`]);
  });

  test("#178 a finished hosted row leaves Home even when the registry record has no final phase", async () => {
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.remembered = [record(G, "host")];
      f.games = gamesPage([{ gameId: G, roomCode: null, phase: "FINISHED" }]);
    });
    expect(gameLinks(v)).toEqual([]);
    expect(v.getByRole("link", { name: "Past games" }).getAttribute("href")).toBe("/games");
  });

  test("#178 the Past games link shows only when a finished game is known, points to /games and carries no count", async () => {
    const none = await open((f) => void (f.remembered = [record(G, "seat", "Ann")]));
    expect(none.queryByRole("link", { name: /Past games/ })).toBeNull();
    none.unmount();
    const remembered = await open((f) => void (f.remembered = [{ ...record(G, "seat", "Ann"), finalPhase: "ENDED" as const }]));
    const link = remembered.getByRole("link", { name: /Past games/ });
    expect(link.getAttribute("href")).toBe("/games");
    expect(link.textContent).toBe("Past games");
    expect(remembered.container.textContent).not.toContain("Your games");
    remembered.unmount();
    const hosted = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = gamesPage([{ roomCode: null, phase: "FINISHED" }]))));
    expect(hosted.getByRole("link", { name: "Past games" }).getAttribute("href")).toBe("/games");
  });

  test("T10 loading and error states of the list; unreadable storage reads as empty", async () => {
    const loading = await open((f) => (f.services.registry.listGames = () => new Promise<never>(() => {})));
    expect(loading.container.querySelector("[aria-busy]")).not.toBeNull();
    loading.unmount();
    const broken = await open((f) => (f.services.registry.listGames = () => Promise.reject(new Error("idb"))));
    expect(broken.container.querySelector("[aria-busy]")).toBeNull();
    broken.unmount();
    const host = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = new CallError("functions/unavailable"))));
    expect(host.getByRole("alert").textContent).toBe("Couldn't load your games.");
  });

  test("T10 the host list raises the outdated block instead of the list error", async () => {
    const v = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = { ok: false, reason: "CLIENT_OUTDATED", version: 0, sv: 1 })));
    await v.settle();
    expect(sessionStore.get().blocked).toBe("outdated");
    expect(v.queryByRole("alert")).toBeNull();
  });

  test("T10 a thrown CLIENT_OUTDATED from the host list also blocks", async () => {
    const v = await open((f) => ((f.user = { uid: "h", email: null }), (f.games = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }))));
    await v.settle();
    expect(sessionStore.get().blocked).toBe("outdated");
  });

  test("T10 paste a link: the secret is held in memory, and never goes into the history", async () => {
    const v = await open();
    await press(v, "Paste a link");
    await type(v, "Personal link", ` https://deep.example/g/${G}#k=${SECRET} `);
    await press(v, "Open link");
    expect(getPendingRejoin()).toEqual({ gameId: G, secret: SECRET });
    expect(v.at()).toBe(`/g/${G}`);
    expect(JSON.stringify(v.loc.history)).not.toContain(SECRET);
    expect(v.fake.local.dump() + v.fake.session.dump()).not.toContain(SECRET);
  });

  test("T10 paste: a bare secret or any other text is refused on Home", async () => {
    for (const text of [SECRET, `https://deep.example/g/${G}`, "hello"]) {
      const v = await open();
      await press(v, "Paste a link");
      await type(v, "Personal link", text);
      await press(v, "Open link");
      expect(v.getByRole("alert").textContent).toContain("isn't a personal link");
      expect(getPendingRejoin()).toBeNull();
      v.unmount();
    }
  });
});

// #259 (LLD 7 sections 2.2 and 7.2): the shared Games switch is absent until a finished game is known, then shows both
// entries with Live current and the Past games link to /games, no count, 44 px targets.
describe("Home: shared Games switch (#259)", () => {
  test("absent with no finished game known, and the old standalone Past games link is gone", async () => {
    const v = await open((f) => void (f.remembered = [record(G, "seat", "Ann")]));
    expect(v.queryByRole("navigation", { name: "Games" })).toBeNull();
    expect(v.queryByRole("link", { name: /Past games/ })).toBeNull();
  });

  test("a finished remembered game brings both entries: Live current to /, Past games to /games, no count, 44 px", async () => {
    const v = await open((f) => void (f.remembered = [{ ...record(G, "seat", "Ann"), finalPhase: "FINISHED" as const }]));
    const nav = v.getByRole("navigation", { name: "Games" });
    const live = within(nav).getByRole("link", { name: "Live" });
    const past = within(nav).getByRole("link", { name: "Past games" });
    expect(live.getAttribute("href")).toBe("/");
    expect(live.getAttribute("aria-current")).toBe("page");
    expect(past.getAttribute("href")).toBe("/games");
    expect(past.getAttribute("aria-current")).toBeNull();
    expect(past.textContent).toBe("Past games");
    expect(live.className).toMatch(/min-h-(11|12)/);
    expect(past.className).toMatch(/min-h-(11|12)/);
    expect(gameLinks(v)).toEqual([]);
  });

  test("a finished hosted row also brings the switch while unfinished rows stay listed", async () => {
    const live = "BbCdEfGhIjKlMnOpQrSt";
    const v = await open((f) => {
      f.user = { uid: "h", email: null };
      f.games = gamesPage([{ gameId: G, roomCode: null, phase: "FINISHED" }, { gameId: live, roomCode: "LMNP", phase: "PLAYING" }]);
    });
    const nav = v.getByRole("navigation", { name: "Games" });
    expect(within(nav).getByRole("link", { name: "Live" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Past games" }).getAttribute("href")).toBe("/games");
    expect(gameLinks(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${live}`]);
  });
});
