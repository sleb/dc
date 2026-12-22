import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CommandResponseLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush } from "../../test/fakes/fakeGameDeps";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "../screens/Game";
import { focusScreenHeadingWhenReady } from "./focus";

// A3 (WC12, LLD 7 section 9.2): an own action that changes the screen moves focus to the new <h1 tabindex="-1">; a
// remote change does not; the first mount never focuses anything.
beforeEach(resetSessions);

// The heading lives in the table scene's header bar (#228), found by its screen key.
const h1 = (v: { container: HTMLElement }, key: string) => v.container.querySelector<HTMLElement>(`[data-scene-bar] h1[data-heading-for="${key}"]`);

async function playCard(v: Awaited<ReturnType<typeof renderGame>>) {
  await act(async () => v.getAllByRole("radio")[0]!.click());
  await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
}

const submitted = (version: number): CommandResponseLoose => {
  const view = parsed("submitting__player-submitted").view!;
  return { ok: true, version, replay: false, sv: 1, view: { ...view, version } };
};

describe("focus on screen change (A3, LLD 7 section 9.2)", () => {
  test("a first mount does not move focus", async () => {
    await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    expect(document.activeElement).not.toBe(h1({ container: document.body }, "hand"));
    expect(document.activeElement?.tagName).not.toBe("H1");
  });

  test("SH7 a remote change into a new screen swaps the header heading without taking focus", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    expect(h1(v, "hand")).not.toBeNull();
    await act(async () => {
      const view = parsed("submitting__player-submitted").view!;
      v.f.listener().next({ exists: true, data: { ...parsed("submitting__player-submitted"), view: { ...view, version: 20 } }, fromCache: false });
      await flush();
    });
    expect(h1(v, "hand")).toBeNull();
    expect(h1(v, "submitted")).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  test("an own confirm that changes the screen focuses the new heading", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    await playCard(v);
    await v.reply(submitted(10));
    expect(v.container.querySelector('[data-screen="submitted"]')).not.toBeNull();
    expect(h1(v, "submitted")?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(h1(v, "submitted"));
  });

  test("an own confirm still focuses when the listener snapshot lands first", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    await playCard(v);
    const doc = parsed("submitting__player-submitted");
    await act(async () => {
      v.f.listener().next({ exists: true, data: { ...doc, view: { ...doc.view!, version: 10 } }, fromCache: false });
      await flush();
    });
    expect(v.container.querySelector('[data-screen="submitted"]')).not.toBeNull();
    await v.reply(submitted(10));
    expect(document.activeElement).toBe(h1(v, "submitted"));
  });

  test("a remote change to the same screen does not move focus", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    const first = v.container.querySelector('[data-screen="hand"]');
    expect(first).not.toBeNull();
    await act(async () => {
      const view = parsed("submitting__player-submitted").view!;
      v.f.listener().next({ exists: true, data: { ...parsed("submitting__player-submitted"), view: { ...view, version: 20 } }, fromCache: false });
      await flush();
    });
    expect(v.container.querySelector('[data-screen="submitted"]')).not.toBeNull();
    expect(document.activeElement).not.toBe(h1(v, "submitted"));
  });
});

// A lazily mounted screen (the Sheets chunk behind a Suspense Loading fallback) has no heading when the own action's focus move
// runs; the move waits for it, once, until it is cancelled (the next own move or the unmount).
describe("focusScreenHeadingWhenReady (lazy screens, #219)", () => {
  const mount = (key: string) => {
    const screen = document.createElement("header");
    const heading = document.createElement("h1");
    heading.tabIndex = -1;
    heading.dataset["headingFor"] = key;
    screen.append(heading);
    document.body.append(screen);
    return { screen, heading };
  };
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  // The bare screens above live in the shared body: leave it empty so a later file in the same process never sees them.
  beforeEach(() => void (document.body.innerHTML = ""));
  afterEach(() => void (document.body.innerHTML = ""));

  test("a heading already there is focused at once", () => {
    const { heading } = mount("a");
    focusScreenHeadingWhenReady("a");
    expect(document.activeElement).toBe(heading);
  });
  test("a heading that mounts later is focused when it appears, once", async () => {
    const stop = focusScreenHeadingWhenReady("late");
    expect(document.activeElement).toBe(document.body);
    const { heading } = mount("late");
    await tick();
    expect(document.activeElement).toBe(heading);
    (document.activeElement as HTMLElement).blur();
    mount("late"); // a second heading is not chased: the wait is over
    await tick();
    expect(document.activeElement).toBe(document.body);
    stop();
  });
  test("cancel stops the wait", async () => {
    const stop = focusScreenHeadingWhenReady("never");
    stop();
    const { heading } = mount("never");
    await tick();
    expect(document.activeElement).not.toBe(heading);
  });
});
