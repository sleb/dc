import { beforeEach, describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { memoryLocation } from "wouter/memory-location";
import { Router } from "wouter";
import { markNeedsLink, resetSessions, sessionStore } from "../session/sessionStore";
import { AppRoutes, isSafeNext, ROUTES } from "./routes";

const G = "AbCdEfGhIjKlMnOpQrSt";
beforeEach(resetSessions);

function at(path: string) {
  const loc = memoryLocation({ path, record: true });
  const view = render(<Router hook={loc.hook}><AppRoutes /></Router>);
  return { ...view, loc, screen: () => view.container.querySelector("[data-screen]")?.getAttribute("data-screen") };
}
const seed = (s: ReturnType<typeof sessionStore.get>["sessions"][string]) => sessionStore.set((x) => ({ ...x, sessions: { ...x.sessions, [G]: s } }));

describe("app/routes (LLD 7 section 2.2)", () => {
  test("T16 each route renders its screen", () => {
    seed({ status: "invite", gameId: G });
    const expected: [string, string][] = [
      [ROUTES.home, "home"],
      [ROUTES.host, "host-home"],
      [ROUTES.hostFinish, "host-finish"],
      [ROUTES.game(G), "invite"],
      [ROUTES.history(G), "history"],
      [ROUTES.me(G), "me"],
    ];
    for (const [path, screen] of expected) {
      const v = at(path);
      expect(v.screen()).toBe(screen);
      v.unmount();
    }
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
});
