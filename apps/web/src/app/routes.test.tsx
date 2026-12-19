import { beforeEach, describe, expect, test } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import { memoryLocation } from "wouter/memory-location";
import { Router } from "wouter";
import { fakeGameDeps, flush, snap } from "../../test/fakes/fakeGameDeps";
import { raw, parsed } from "../../test/fixtures";
import { fakeServices } from "../../test/fakes/fakeServices";
import { ServicesContext } from "./services";
import { createGameHolds, GameHoldsContext, type GameHolds } from "../game/GameSession";
import { resetUi } from "../lib/uiStore";
import { markDeparted, markGone, markNeedsLink, resetSessions, sessionStore } from "../session/sessionStore";
import { AppRoutes, isSafeNext, ROUTES } from "./routes";

const G = "AbCdEfGhIjKlMnOpQrSt";
beforeEach(() => (resetSessions(), resetUi()));

function at(path: string, holds: GameHolds | null = null) {
  const loc = memoryLocation({ path, record: true });
  const view = render(<ServicesContext value={fakeServices().services}><GameHoldsContext value={holds}><Router hook={loc.hook}><AppRoutes /></Router></GameHoldsContext></ServicesContext>);
  return { ...view, loc, screen: () => view.container.querySelector("[data-screen]")?.getAttribute("data-screen") };
}
const seed = (s: ReturnType<typeof sessionStore.get>["sessions"][string]) => sessionStore.set((x) => ({ ...x, sessions: { ...x.sessions, [G]: s } }));

describe("app/routes (LLD 7 section 2.2)", () => {
  test("T16 each route renders its screen", async () => {
    seed({ status: "invite", gameId: G });
    const expected: [string, string][] = [
      [ROUTES.home, "home"],
      [ROUTES.host, "host-home"],
      [ROUTES.hostFinish, "host-finish"],
      [ROUTES.games, "past-games"],
      [ROUTES.game(G), "invite"],
    ];
    for (const [path, screen] of expected) {
      const v = at(path);
      // The host screens are lazy chunks; wait for their import to settle.
      await waitFor(() => expect(v.screen()).toBe(screen));
      v.unmount();
    }
  });

  test("#178 /games is its own route and an unknown sibling path is still not found", async () => {
    expect(ROUTES.games).toBe("/games");
    const v = at("/gamez");
    await waitFor(() => expect(v.screen()).toBe("not-found"));
  });

  test("T16/T18 History and the host console are real lazy routes, held open like the game", async () => {
    const f = fakeGameDeps();
    const holds = createGameHolds(f.deps);
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    const h = at(ROUTES.history(G), holds);
    await act(flush);
    f.listener().next(snap(parsed("submitting__player-submitted")));
    await waitFor(() => expect(h.screen()).toBe("history"));
    expect(h.queryByRole("link", { name: "History" })).toBeNull(); // no self link
    h.unmount();

    seed({ status: "live", kind: "host", gameId: G, appName: "[DEFAULT]" });
    const c = at(ROUTES.hostConsole(G), createGameHolds(f.deps));
    await act(flush);
    f.listener().next(snap(parsed("lobby__unseatedHost")));
    await waitFor(() => expect(c.screen()).toBe("host-console"));
    expect(c.loc.history.at(-1)).toBe(ROUTES.hostConsole(G));
  });

  test("T16 /g/:id/me shows the seat of a live game, and goes back to the game otherwise", async () => {
    seed({ status: "invite", gameId: G });
    const a = at(ROUTES.me(G));
    // Me is a lazy chunk like the host screens; wait for its resolve.
    await waitFor(() => expect(a.loc.history.at(-1)).toBe(ROUTES.game(G)));
    expect(a.screen()).toBe("invite");
    a.unmount();
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    const b = at(ROUTES.me(G));
    await waitFor(() => expect(b.screen()).toBe("me"));
    b.unmount();
  });

  test("T16 the game route renders by session status; needsLink is real", async () => {
    markNeedsLink(G, "revoked");
    const v = at(ROUTES.game(G));
    // NeedsLink rides the lazy Sheets chunk (entry budget, #203); wait for its import to settle.
    await waitFor(() => expect(v.screen()).toBe("needs-link"));
  });

  test("T16 isSafeNext: starts with / and not //", () => {
    for (const ok of ["/host", "/g/abc?x=1"]) expect(isSafeNext(ok)).toBe(true);
    for (const bad of ["//evil.test", "https://evil.test", "host", "", null, undefined, "/\\evil", "/\t/evil.test", "/\n/evil.test", "/\r\\evil.test"]) expect(isSafeNext(bad)).toBe(false);
  });

  test("T17 an unknown path, and a malformed game id, render Not found linking home", () => {
    for (const path of ["/nope", "/g/short", "/g/x/y/z"]) {
      const v = at(path);
      expect(v.screen()).toBe("not-found");
      expect(v.container.querySelector("a")?.getAttribute("href")).toBe("/");
      v.unmount();
    }
  });

  test("T18 /g/:id/host redirects a non-host to /g/:id once its view proves it", async () => {
    const f = fakeGameDeps();
    const holds = createGameHolds(f.deps);
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    const a = at(ROUTES.hostConsole(G), holds);
    await act(flush);
    f.listener().next(snap(parsed("submitting__player-submitted")));
    await act(flush);
    expect(a.loc.history.at(-1)).toBe(ROUTES.game(G));
    expect(a.screen()).toBe("submitted");
  });

  test("T18 the game route renders the gone and departed screens (lazy Sheets chunk, Loading until it resolves)", async () => {
    markGone(G);
    const a = at(ROUTES.game(G));
    await waitFor(() => expect(a.screen()).toBe("gone"));
    expect(a.container.textContent?.startsWith("This game was deleted")).toBe(true);
    a.unmount();
    for (const [reason, text] of [["left", "You left"], ["removed", "The host removed you"], ["gone", "This game has ended for you"], ["new-reason", "This game has ended for you"]] as const) {
      resetSessions();
      markDeparted(G, reason);
      const v = at(ROUTES.game(G));
      await waitFor(() => expect(v.screen()).toBe("departed"));
      expect(v.container.textContent?.startsWith(text)).toBe(true);
      v.unmount();
    }
  });

  test("T16/T18 every /g/:id route holds the game; navigating between them keeps it; the chip and banner follow the store", async () => {
    const f = fakeGameDeps();
    const holds = createGameHolds(f.deps);
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    const v = at(ROUTES.game(G), holds);
    await act(flush);
    const game = holds.get(G);
    const doc = raw("lobby__player");
    await act(async () => (f.listener().next(snap(doc, true)), flush()));
    expect(v.getAllByRole("status").map((el) => el.textContent).join(" ")).toContain("Saved copy");
    await act(async () => (f.listener().next(snap(doc)), flush()));
    expect(v.getAllByRole("status").map((el) => el.textContent).filter(Boolean)).toEqual([]);
    await act(async () => (f.listener().next(snap({ schema: 1 })), flush()));
    expect(v.getByRole("alert").textContent).toContain("Update needed");
    for (const path of [ROUTES.history(G), ROUTES.me(G), ROUTES.game(G)]) {
      await act(async () => (v.loc.navigate(path), f.advance(60_000)));
      expect(holds.get(G)).toBe(game);
    }
    expect(f.dropped).toEqual([]);
    await act(async () => (v.loc.navigate(ROUTES.home), f.advance(30_000)));
    expect([f.dropped, holds.get(G)]).toEqual([[G], null]);
  });
});
