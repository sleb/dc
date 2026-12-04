import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { parsed } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";

beforeEach(resetSessions);
type View = Awaited<ReturnType<typeof renderGame>>;
const screen = (v: View) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");

describe("GameBody", () => {
  test("a skeleton until the first view, with a retry card after 10 s", async () => {
    const v = await renderGame(<GameBody gameId="g" slowAfterMs={20} />, null);
    expect(screen(v)).toBe("game");
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    expect(v.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(() => new Promise<void>((r) => setTimeout(r, 40)));
    expect(v.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  // T7: after the lobby the screens are not built (5.5 replaces the placeholder).
  test("T7 the lobby, then a placeholder naming no screen that exists yet", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__player");
    expect(screen(v)).toBe("lobby");
    const started = parsed("writing__player-writer");
    const view = { ...started.view!, version: 20 };
    await v.push({ ...started, version: 20, view } as ViewDocLoose);
    expect(screen(v)).toBe("write");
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
});
