import { beforeEach, describe, expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { memoryLocation } from "wouter/memory-location";
import { Router } from "wouter";
import { fakeGameDeps, flush, snap } from "../../test/fakes/fakeGameDeps";
import { raw } from "../../test/fixtures";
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
      [ROUTES.game(G), "invite"],
      [ROUTES.history(G), "history"],
    ];
    for (const [path, screen] of expected) {
      const v = at(path);
      await act(flush); // the host screens are lazy chunks
      expect(v.screen()).toBe(screen);
      v.unmount();
    }
  });

  test("T16 /g/:id/me shows the seat of a live game, and goes back to the game otherwise", () => {
    seed({ status: "invite", gameId: G });
    const a = at(ROUTES.me(G));
    expect(a.loc.history.at(-1)).toBe(ROUTES.game(G));
    expect(a.screen()).toBe("invite");
    a.unmount();
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    expect(at(ROUTES.me(G)).screen()).toBe("me");
  });

  test("T16 the game route renders by session status; needsLink is real", () => {
    markNeedsLink(G, "revoked");
    const v = at(ROUTES.game(G));
    expect(v.screen()).toBe("needs-link");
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

  test("T18 /g/:id/host redirects non-hosts to /g/:id and shows the console to the host", () => {
    seed({ status: "live", kind: "seat", gameId: G, appName: `game-${G}` });
    const a = at(ROUTES.hostConsole(G));
    expect(a.loc.history.at(-1)).toBe(ROUTES.game(G));
    expect(a.screen()).toBe("game");
    a.unmount();
    seed({ status: "live", kind: "host", gameId: G, appName: "[DEFAULT]" });
    const b = at(ROUTES.hostConsole(G));
    expect(b.screen()).toBe("host-console");
    expect(b.loc.history.at(-1)).toBe(ROUTES.hostConsole(G));
  });

  test("T18 the game route renders the gone and departed placeholders", () => {
    markGone(G);
    const a = at(ROUTES.game(G));
    expect([a.screen(), a.container.textContent]).toEqual(["gone", "This game was deleted"]);
    a.unmount();
    for (const [reason, text] of [["left", "You left"], ["removed", "The host removed you"], ["gone", "This game has ended for you"], ["new-reason", "This game has ended for you"]] as const) {
      resetSessions();
      markDeparted(G, reason);
      const v = at(ROUTES.game(G));
      expect([v.screen(), v.container.textContent]).toEqual(["departed", text]);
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
    expect(v.getByRole("status").textContent).toBe("Saved copy");
    await act(async () => (f.listener().next(snap(doc)), flush()));
    expect(v.queryByRole("status")).toBeNull();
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
