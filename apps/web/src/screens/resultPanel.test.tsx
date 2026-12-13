import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { parsed, roundDoc } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";

beforeEach(resetSessions);

function fakeWithSeen(lastSeenResolved = 0) {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved, lastWaitingOnMe: false, lastSeenAt: 1 });
  return fake;
}

const pushRound = async (v: Awaited<ReturnType<typeof renderGame>>, doc: unknown) => {
  await act(async () => {
    v.f.listener("rounds").next(snap(doc));
    await flush();
  });
};

const resultOf = (v: { container: HTMLElement }) => v.container.querySelector<HTMLElement>("[data-result]")!;
const mainOf = (v: { container: HTMLElement }) => v.container.querySelector("main")!;

// R11 (LLD 7 sections 4.1, 7.1, 10.3): the resolved round toast, its fixed slot and registry-backed dismissal.
describe("ResultPanel", () => {
  test("V1 the result is a fixed overlay: not in the screen's flow, after <main>, and only its panel takes taps", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();

    // The skeleton keeps the same fixed slot, so arriving data cannot move the screen (section 10.3).
    const skeleton = v.container.querySelector("[data-result-skeleton]")!;
    expect(skeleton.parentElement!.className).toContain("fixed");
    expect(mainOf(v).contains(skeleton)).toBe(false);
    // A skeleton with no controls must not intercept taps (#115 review 4821445465).
    expect(skeleton.className).toContain("pointer-events-none");
    expect(skeleton.className).not.toContain("pointer-events-auto");

    await pushRound(v, roundDoc(1));
    const panel = resultOf(v);
    const layer = panel.parentElement!;
    expect(layer.className).toContain("fixed");
    expect(layer.className).toContain("pointer-events-none");
    // The padding is the max of the safe area and the measured bar height (default 0, so a bar-less screen keeps a 12 px
    // edge), never an assumed bar height (#115 cross-step review).
    expect(layer.className).toContain("pb-[max(env(safe-area-inset-bottom),12px,var(--result-inset,0px))]");
    expect(layer.style.getPropertyValue("--result-inset")).toBe("0px");
    expect(panel.className).toContain("pointer-events-auto");
    expect(panel.className).toContain("max-h-[min(45dvh,22rem)]");
    // A neutral landmark label: never the round's card text (LLD 7 section 7.4; #115 review 4821445442).
    expect(panel.getAttribute("aria-label")).toBe("Round result");
    expect(panel.getAttribute("aria-label")).not.toContain("Green 1");
    expect(panel.getAttribute("aria-label")).not.toContain("Winning 1");
    // A sibling of the screen, never inside it; the screen sits inside the table scene (#158), so the sibling is the scene's root.
    const screenRoot = mainOf(v).closest("[data-table-scene]") ?? mainOf(v);
    expect(layer.parentElement).toBe(screenRoot.parentElement);
    expect(mainOf(v).contains(panel)).toBe(false);
    // The screen comes first in the DOM: the result never precedes the content it covers.
    expect(screenRoot.compareDocumentPosition(layer) & 4).toBe(4); // Node.DOCUMENT_POSITION_FOLLOWING
  });

  test("V4 no timer dismisses the toast: ten fake minutes later it is still there", async () => {
    const real = globalThis.setTimeout;
    const delays: (number | undefined)[] = [];
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      delays.push(ms);
      return real(fn, ms, ...args);
    }) as typeof setTimeout);
    // The app's clock is the fake one, but GameSession's idle poll re-arms there, so a raw delta across ten minutes is not
    // zero for any screen. Mount the same session with the result already seen instead: only the toast differs, so the
    // positive-delay schedules and the fake-clock counts must match, and the toast must survive the window
    // (#115 cross-step review).
    const mount = async (lastSeenResolved: number) => {
      const start = delays.length;
      const fake = fakeWithSeen(lastSeenResolved);
      const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
      await v.settle();
      await pushRound(v, roundDoc(1));
      const timers = v.f.timerCount();
      const scheduled = delays.slice(start).filter((ms) => (ms ?? 0) > 0);
      await v.f.advance(600_000);
      return {
        timers,
        scheduled,
        later: v.f.timerCount(),
        shown: v.container.querySelector("[data-result]") !== null && v.queryByRole("button", { name: "Dismiss" }) !== null,
        still: v.container.querySelector("[data-result]") !== null && v.queryByRole("button", { name: "Dismiss" }) !== null,
      };
    };
    try {
      const shown = await mount(0);
      expect(shown.shown && shown.still).toBe(true);
      const control = await mount(1);
      expect(control.shown).toBe(false);
      // The idle poll is in both; the toast adds no positive-delay timer of its own.
      expect(shown.scheduled).toEqual(control.scheduled);
      expect(shown.timers).toBe(control.timers);
      expect(shown.later).toBe(control.later);
    } finally {
      spy.mockRestore();
    }
  });

  // #115 review (4821445433): the panel is the scroll container, so Dismiss lives in a sticky footer of the panel, not at
  // the end of the scrolling content (and never inside the disclosure's own scroll).
  test("Dismiss is a sticky footer of the scrolled panel, outside the disclosure's scroll", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    const panel = resultOf(v);
    expect(panel.className).toContain("overflow-y-auto");
    const footer = panel.querySelector("[data-result-footer]")!;
    expect(footer.className).toContain("sticky");
    expect(footer.className).toContain("bottom-0");
    expect(footer.className).toContain("bg-bg");
    expect(footer.parentElement).toBe(panel);
    expect(footer.contains(v.getByRole("button", { name: "Dismiss" }))).toBe(true);

    fireEvent.click(panel.querySelector("summary")!);
    expect(panel.querySelector("[data-result-more]")!.contains(footer)).toBe(false);
    expect(footer.parentElement).toBe(panel);
  });

  test("V6 compact: the winner shows, the other plays and absentees sit behind one closed disclosure, capped and reset", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));

    expect(v.container.textContent).toContain('Winner: Name2 with "Winning 1"');
    const disclosures = v.container.querySelectorAll<HTMLDetailsElement>("[data-result] details");
    expect(disclosures).toHaveLength(1);
    const disclosure = disclosures[0]!;
    expect(disclosure.open).toBe(false); // native disclosure, collapsed by default
    expect(disclosure.querySelector("summary")!.textContent).toBe("More from this round");
    expect(disclosure.textContent).toContain("Also played");
    expect(disclosure.textContent).toContain("Other 1");
    expect(disclosure.textContent).toContain("Sat out");
    expect(disclosure.textContent).toContain("Name3");

    fireEvent.click(disclosure.querySelector("summary")!);
    expect(disclosure.open).toBe(true);
    const capped = disclosure.querySelector("[data-result-more]")!;
    expect(capped.className).toContain("overflow-y-auto");
    expect(capped.className).toContain("max-h-");

    // A newer resolved round, with its doc already here, starts a fresh toast with the disclosure closed again.
    await pushRound(v, roundDoc(2));
    const doc = parsed("submitting__player-submitted");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    await v.push({ ...doc, version: 10, view: { ...view, version: 10, resolved: 2 } } as ViewDocLoose);
    expect(v.container.textContent).toContain("Round 2");
    expect(v.container.querySelector<HTMLDetailsElement>("[data-result] details")!.open).toBe(false);
  });

  // #115 review (4821445459): reset the disclosure by state, not by remounting `<details>`, so a remote result does not
  // drop focus to <body> (LLD 7 section 9.2).
  test("a newer resolved closes the disclosure in place and keeps the summary's focus", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    const details = v.container.querySelector<HTMLDetailsElement>("[data-result] details")!;
    const summary = details.querySelector("summary")!;
    fireEvent.click(summary);
    summary.focus();
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(summary);

    await pushRound(v, roundDoc(2));
    const doc = parsed("submitting__player-submitted");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    await v.push({ ...doc, version: 10, view: { ...view, version: 10, resolved: 2 } } as ViewDocLoose);

    expect(v.container.textContent).toContain("Round 2");
    expect(v.container.querySelector<HTMLDetailsElement>("[data-result] details")).toBe(details); // the same element, not a remount
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  test("a skeleton until rounds/{resolved} arrives, then the winner, the other plays, the absent and [card removed]", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();

    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    expect(v.container.textContent).not.toContain("Winner:");
    expect(v.container.textContent).not.toContain("Winning 1");
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();

    await pushRound(v, roundDoc(1, {
      plays: [
        { playerId: "p_aaaaaaac", cardId: "c_0000000w01", text: null, pitch: null },
        { playerId: "p_aaaaaaaa", cardId: "c_0000000p01", text: "Other 1", pitch: null },
      ],
      absent: ["p_aaaaaaad"],
    }));
    expect(v.container.textContent).toContain("Round 1");
    expect(v.container.textContent).toContain('Winner: Name2 with "[card removed]"');
    const disclosure = v.container.querySelector<HTMLDetailsElement>("[data-result] details")!;
    expect(disclosure.open).toBe(false);
    fireEvent.click(disclosure.querySelector("summary")!);
    expect(v.container.textContent).toContain("Also played");
    expect(v.container.textContent).toContain("Other 1");
    expect(v.container.textContent).toContain("Name0");
    expect(v.container.textContent).toContain("Sat out");
    expect(v.container.textContent).toContain("Name3");
  });

  // V5: Dismiss is a native button (Enter/Space activate it), named "Dismiss", at least 44 px, and it writes once.
  test("Dismiss updates the registry's lastSeenResolved, writes no tab flag, and the panel stays gone", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    const dismiss = v.getByRole("button", { name: "Dismiss" });
    expect(dismiss.tagName).toBe("BUTTON");
    expect(dismiss.getAttribute("type")).toBe("button");
    expect(dismiss.className).toContain("min-h-11"); // 44 px, the shared Button
    await act(async () => dismiss.click());

    expect(fake.remembered[0]!.lastSeenResolved).toBe(1);
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
    expect(fake.tab.dump()).toBe("[]");
    expect(fake.session.dump()).toBe("[]");
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();

    const doc = parsed("submitting__player-submitted");
    await v.push({ ...doc, version: 11, view: { ...doc.view!, version: 11 } } as ViewDocLoose);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("a reload with the stored value does not show the panel again; the registry read gates it first", async () => {
    const fake = fakeWithSeen(0);
    let settleRead!: (v: Awaited<ReturnType<typeof fake.services.registry.getGame>>) => void;
    const gate = new Promise<Awaited<ReturnType<typeof fake.services.registry.getGame>>>((r) => (settleRead = r));
    const realGetGame = fake.services.registry.getGame;
    fake.services.registry.getGame = () => gate;

    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull(); // hidden until the async read settles
    await act(async () => {
      settleRead(fake.remembered[0]);
      await flush();
    });
    expect(v.getByRole("button", { name: "Dismiss" })).toBeDefined();
    v.unmount();

    fake.services.registry.getGame = realGetGame;
    fake.remembered[0]!.lastSeenResolved = 1;
    const reload = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await reload.settle();
    await pushRound(reload, roundDoc(1));
    expect(reload.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("a spectator without a registry entry sees the panel; dismissal updates no record and creates none", async () => {
    const fake = fakeServices();
    const v = await renderGame(<GameBody gameId={G} />, "submitting__spectator", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await act(async () => v.getByRole("button", { name: "Dismiss" }).click());
    expect(fake.remembered).toHaveLength(0);
  });
});
