import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { parsed } from "../../test/fixtures";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { Game, GameBody } from "./Game";

beforeEach(resetSessions);
const screen = (v: { container: HTMLElement }) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");

describe("GameBody", () => {
  test("a skeleton until the first view, with a retry card after 10 s", async () => {
    const v = await renderGame(<GameBody gameId="g" slowAfterMs={20} />, null);
    expect(screen(v)).toBe("game");
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    expect(v.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(() => new Promise<void>((r) => setTimeout(r, 40)));
    expect(v.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  // T7/W3: 5.5 built `write` and `ready`; every round screen is still 5.6's placeholder.
  test("T7 the lobby, then the write and ready screens; the round screens stay placeholders", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__player");
    expect(screen(v)).toBe("lobby");
    const writing = parsed("writing__player-writer");
    await v.push({ ...writing, version: 20, view: { ...writing.view!, version: 20 } } as ViewDocLoose);
    expect(screen(v)).toBe("write");
    expect(v.getByRole("heading", { name: "Write your cards" })).toBeDefined();
    expect(v.container.textContent).not.toContain("The game has started");

    const finished = parsed("writing__player-finished");
    await v.push({ ...finished, version: 21, view: { ...finished.view!, version: 21 } } as ViewDocLoose);
    expect(screen(v)).toBe("ready");
    expect(v.getByRole("heading", { name: "You're ready" })).toBeDefined();

    const submitted = parsed("submitting__player-submitted");
    await v.push({ ...submitted, version: 22, view: { ...submitted.view!, version: 22 } } as ViewDocLoose);
    expect(screen(v)).toBe("submitted");
    expect(v.container.textContent).toContain("The game has started");
    expect(v.getByRole("link", { name: "My seat" })).toBeDefined();
  });

  test("T7 an unknown turn asks for an update", async () => {
    const v = await renderGame(<GameBody gameId="g" />, null);
    const doc = parsed("lobby__player");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { audience: "player" }>;
    await v.push({ ...doc, view: { ...view, you: { ...view.you, turn: "new_turn" } } });
    expect(screen(v)).toBe("unknown");
    expect(v.getByRole("alert").textContent).toContain("Update needed");
  });

  // A host who leaves the seat in LOBBY has a host-audience view (lobby__unseatedHost): the lobby must keep its controls.
  test("T8 a host-audience LOBBY renders the lobby and its host controls, never the post-lobby placeholder", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__unseatedHost", { kind: "host" });
    expect(screen(v)).toBe("lobby");
    expect(v.container.textContent).not.toContain("The game has started");
    expect(v.getByRole("button", { name: "Start game" })).toBeDefined();
    expect(v.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    expect(v.getByLabelText("Score target")).toBeDefined();
    expect(v.queryByRole("link", { name: "My seat" })).toBeNull();
  });
});

describe("Game router", () => {
  test("T4 the switch question is rendered by the route", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "confirmSwitch", gameId: G, name: "Sam" } } }));
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(v.getByRole("heading").textContent).toBe("Switch to this link?");
    expect(v.getByText("This device is signed in as Sam in this game. Switch to this link?")).toBeDefined();
  });

  test("T7 a departed session renders the departed placeholder", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "departed", gameId: G, reason: "left" } } }));
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(screen(v)).toBe("departed");
    expect(v.getByRole("heading").textContent).toBe("You left");
  });
});
