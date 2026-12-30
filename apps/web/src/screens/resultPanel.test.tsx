import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { parsed, roundDoc } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";
import { RESULT_TOAST_MS } from "./ResultPanel";

// The toast's timer uses the browser's setTimeout and Services.now, like the other UI timers. This harness makes both
// deterministic: positive delays go on a manual clock aligned with fakeServices.clock and v.f.advance, zero delays stay real
// so flush() and the announcer's next-tick work unchanged.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const START = 1_000_000;
let now = START;
let nextId = 1;
let timers = new Map<number, { at: number; fn: () => void }>();
const fakeIds = new Set<number>();
let spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  resetSessions();
  now = START;
  nextId = 1;
  timers = new Map();
  fakeIds.clear();
  spies = [
    spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if ((ms ?? 0) <= 0) return realSetTimeout(fn, ms ?? 0, ...args);
      const id = nextId++;
      fakeIds.add(id);
      timers.set(id, { at: now + (ms ?? 0), fn: () => fn(...args) });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout),
    spyOn(globalThis, "clearTimeout").mockImplementation(((id: ReturnType<typeof setTimeout>) => {
      if (typeof id === "number" && fakeIds.has(id)) return void timers.delete(id);
      realClearTimeout(id as unknown as ReturnType<typeof setTimeout>);
    }) as typeof clearTimeout),
  ];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  timers.clear();
  fakeIds.clear();
});

type Clocked = { fake: { clock: number }; f: { advance(ms: number): Promise<void> } };
const advance = async (v: Clocked, ms: number) => {
  const end = now + ms;
  for (;;) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    const [id, timer] = due;
    timers.delete(id);
    now = timer.at;
    v.fake.clock = now;
    await act(async () => {
      timer.fn();
      await flush();
    });
  }
  now = end;
  v.fake.clock = now;
  await act(async () => {
    await v.f.advance(ms);
    await flush();
  });
};

const pushResolved = async (v: Awaited<ReturnType<typeof renderGame>>, resolved: number) => {
  const doc = parsed("submitting__player-submitted");
  const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
  await v.push({ ...doc, version: 10 + resolved, view: { ...view, version: 10 + resolved, resolved } } as ViewDocLoose);
};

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

  // T1a (LLD 7 sections 7.1, 11.1): the loaded toast auto-dismisses after RESULT_TOAST_MS = 3000.
  test("T1a RESULT_TOAST_MS is 3000 and a loaded toast is visible at 2999 ms and gone at 3000 ms", async () => {
    expect(RESULT_TOAST_MS).toBe(3000);
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 2999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  // T1b (LLD 7 sections 7.1, 9.2, 11.1): auto-dismiss is the Dismiss path, writes no tab/session flag, and does not replay.
  test("T1b auto-dismiss writes lastSeenResolved once through Dismiss's path, writes no tab flag, and does not replay on reload", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, RESULT_TOAST_MS);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toEqual([["markSeenResolved", G, 1]]);
    expect(fake.remembered[0]!.lastSeenResolved).toBe(1);
    expect(fake.tab.dump()).toBe("[]");
    expect(fake.session.dump()).toBe("[]");
    v.unmount();

    const reload = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await reload.settle();
    await pushRound(reload, roundDoc(1));
    expect(reload.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await advance(reload, RESULT_TOAST_MS);
    expect(reload.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  test("T1b a spectator's toast auto-dismisses without creating a registry record", async () => {
    const fake = fakeServices();
    const v = await renderGame(<GameBody gameId={G} />, "submitting__spectator", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, RESULT_TOAST_MS);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.remembered).toHaveLength(0);
    expect(fake.tab.dump()).toBe("[]");
    expect(fake.session.dump()).toBe("[]");
  });

  // T1c (LLD 7 sections 7.1, 4.1): only the loaded panel starts the countdown, not the skeleton or an unsettled read.
  test("T1c the skeleton does not start the countdown; the document arriving starts the full three seconds", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    await advance(v, 10_000);
    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await pushRound(v, roundDoc(1));
    await advance(v, 2999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("T1c an unsettled registry read does not start the countdown; settling it starts the full three seconds", async () => {
    const fake = fakeWithSeen(0);
    let settleRead!: (v: Awaited<ReturnType<typeof fake.services.registry.getGame>>) => void;
    const gate = new Promise<Awaited<ReturnType<typeof fake.services.registry.getGame>>>((r) => (settleRead = r));
    fake.services.registry.getGame = () => gate;
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await advance(v, 10_000);
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await act(async () => {
      settleRead(fake.remembered[0]);
      await flush();
    });
    expect(v.getByRole("button", { name: "Dismiss" })).toBeDefined();
    await advance(v, 2999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  // T2a (LLD 7 section 7.1): a newer resolved cancels the old timer and restarts when its round doc loads.
  test("T2a a newer resolved cancels the old timer and restarts once its round doc loads", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 2000);
    await pushResolved(v, 2);
    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    await advance(v, 1500); // past the old 3000 ms expiry
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    await pushRound(v, roundDoc(2));
    expect(v.container.textContent).toContain("Round 2");
    await advance(v, 2999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toEqual([["markSeenResolved", G, 2]]);
  });

  test("T2a an old timer cannot dismiss a newer result whose doc is already loaded", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 2000);
    await pushRound(v, roundDoc(2));
    await pushResolved(v, 2);
    expect(v.container.textContent).toContain("Round 2");
    await advance(v, 1000); // the old timer's expiry
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await advance(v, 1999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toEqual([["markSeenResolved", G, 2]]);
  });

  // #191 review (4943840255): a timer already due at the commit boundary must not dismiss a newer result or write twice.
  test("T2a an old timer firing at the newer resolved boundary cannot dismiss the newer result", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 2000);
    const oldTimers = [...timers.values()];
    await pushRound(v, roundDoc(2));
    await pushResolved(v, 2);
    expect(v.container.textContent).toContain("Round 2");
    await act(async () => {
      for (const timer of oldTimers) timer.fn();
      await flush();
    });
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
  });

  test("T1b Dismiss at the expiry boundary writes lastSeenResolved once even if the due timer also runs", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 1000);
    const dueTimers = [...timers.values()];
    await act(async () => {
      v.getByRole("button", { name: "Dismiss" }).click();
      await flush();
    });
    expect(fake.calls("markSeenResolved")).toEqual([["markSeenResolved", G, 1]]);
    await act(async () => {
      for (const timer of dueTimers) timer.fn();
      await flush();
    });
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  // T2b (LLD 7 section 7.1): hover, focus within and an open disclosure pause; leaving resumes the remaining time.
  test("T2b hover pauses the countdown and leaving resumes the remaining time", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 1000);
    const panel = resultOf(v);
    fireEvent.pointerEnter(panel);
    await advance(v, 5000);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    fireEvent.pointerLeave(panel);
    await advance(v, 1999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  test("T2b keyboard focus within pauses the countdown and leaving resumes the remaining time", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 1000);
    const button = v.getByRole("button", { name: "Dismiss" });
    act(() => button.focus());
    await advance(v, 5000);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    act(() => button.blur());
    await advance(v, 1999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  test("T2b an open disclosure pauses the countdown and closing it with focus outside resumes the remaining time", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 1000);
    const summary = resultOf(v).querySelector("summary")!;
    fireEvent.click(summary);
    expect(resultOf(v).querySelector("details")!.open).toBe(true);
    await advance(v, 5000);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    fireEvent.click(summary);
    expect(resultOf(v).querySelector("details")!.open).toBe(false);
    await advance(v, 1999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  // #191 review (4943841627): in Chromium a pointer click on <summary> focuses it, so closing while focus remains inside
  // the toast keeps it paused until focus leaves.
  test("T2b closing an open disclosure while focus stays on the summary remains paused until focus leaves", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await advance(v, 1000);
    const summary = resultOf(v).querySelector("summary")!;
    act(() => summary.focus());
    fireEvent.click(summary);
    expect(resultOf(v).querySelector("details")!.open).toBe(true);
    await advance(v, 5000);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    fireEvent.click(summary);
    expect(resultOf(v).querySelector("details")!.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    await advance(v, 5000);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    act(() => summary.blur());
    await advance(v, 1999);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    await advance(v, 1);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
  });

  // #192: Over has no inline ResultPanel or toast; the result presentation is in the table scene and nothing dismisses.
  test("T2c Over renders no [data-result] panel or Dismiss button; ResultPanel is toast-only with no inline variant", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "finished__player", { fake });
    await v.settle();
    await pushRound(v, roundDoc(3));
    expect(v.container.querySelector('main[data-screen="over"] [data-result]')).toBeNull();
    expect(v.container.querySelector("[data-result]")).toBeNull();
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(v.container.querySelector("[data-result-scene] [data-result-card]")).not.toBeNull();
    await advance(v, 10 * RESULT_TOAST_MS);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(v.container.querySelector("[data-result]")).toBeNull();
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
    const src = await Bun.file(new URL("./ResultPanel.tsx", import.meta.url)).text();
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(clean).not.toMatch(/variant|data-result-layer.*inline|inline/);
  });

  // T3b (LLD 7 section 9.2): auto-dismiss never moves focus, and focus inside prevents auto-dismiss.
  test("T3b auto-dismiss never moves focus from an outside element", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    const outside = document.createElement("button");
    outside.textContent = "outside";
    document.body.append(outside);
    try {
      outside.focus();
      expect(document.activeElement).toBe(outside);
      await pushRound(v, roundDoc(1));
      await advance(v, RESULT_TOAST_MS);
      expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  test("T3b keyboard focus inside prevents auto-dismiss", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    const button = v.getByRole("button", { name: "Dismiss" });
    act(() => button.focus());
    await advance(v, 10 * RESULT_TOAST_MS);
    expect(v.queryByRole("button", { name: "Dismiss" })).not.toBeNull();
    expect(document.activeElement).toBe(button);
    expect(fake.calls("markSeenResolved")).toHaveLength(0);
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
    act(() => summary.focus());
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
    // Dismiss hides early and cancels the countdown; no second write arrives at the 3 s boundary.
    await advance(v, RESULT_TOAST_MS);
    expect(fake.calls("markSeenResolved")).toHaveLength(1);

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

describe("ResultPanel bookmarks (V6, 10.6)", () => {
  const bookmark = async (v: { queryByRole(role: string, opts: { name: string }): HTMLElement | null }, name: string) => {
    for (let i = 0; i < 20; i++) {
      const el = v.queryByRole("button", { name });
      if (el) return el;
      await act(flush);
    }
    return null;
  };
  test("V6 the winner line and each Also played row with text carry a bookmark; redacted text has none", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1, {
      plays: [
        { playerId: "p_aaaaaaac", cardId: "c_0000000w01", text: "Winning 1", pitch: null },
        { playerId: "p_aaaaaaaa", cardId: "c_0000000p01", text: "Other 1", pitch: null },
      ],
    }));
    const winner = await bookmark(v, "Save: Winning 1");
    expect(winner).not.toBeNull();
    expect(winner!.getAttribute("aria-pressed")).toBe("false");
    expect(winner!.className).toContain("size-11");
    const panel = resultOf(v);
    fireEvent.click(panel.querySelector("summary")!);
    const other = await bookmark(v, "Save: Other 1");
    expect(other).not.toBeNull();
    expect(other!.getAttribute("aria-pressed")).toBe("false");
    expect(panel.querySelectorAll("[data-bookmark]")).toHaveLength(2);

    await pushRound(v, roundDoc(2, {
      plays: [
        { playerId: "p_aaaaaaac", cardId: "c_0000000w02", text: null, pitch: null },
        { playerId: "p_aaaaaaaa", cardId: "c_0000000p02", text: "Other 2", pitch: null },
      ],
    }));
    const nextDoc = parsed("submitting__player-submitted");
    const nextView = nextDoc.view!;
    await v.push({ ...nextDoc, version: nextDoc.version + 1, view: { ...nextView, version: nextView.version + 1, resolved: 2 } } as ViewDocLoose);
    await act(async () => {
      fireEvent.click(panel.querySelector("summary")!);
      await flush();
    });
    expect(v.queryByRole("button", { name: "Save: [card removed]" })).toBeNull();
    expect(panel.querySelectorAll("[data-bookmark]")).toHaveLength(1);
    expect(await bookmark(v, "Save: Other 2")).not.toBeNull();
  });

  test("V6 a spectator and an unseated host get no bookmark controls", async () => {
    for (const [fixture, kind] of [["submitting__spectator", "spectator"], ["submitting__unseatedHost", "host"]] as const) {
      const fake = fakeWithSeen(0);
      const v = await renderGame(<GameBody gameId={G} />, fixture, { fake, kind });
      await v.settle();
      await pushRound(v, roundDoc(1));
      const disclosure = v.container.querySelector<HTMLDetailsElement>("[data-result] details");
      if (disclosure) fireEvent.click(disclosure.querySelector("summary")!);
      await act(async () => {
        await flush();
        await flush();
      });
      expect(v.queryByRole("button", { name: /^(Save|Saved):/ })).toBeNull();
      expect(v.container.querySelectorAll("[data-bookmark]")).toHaveLength(0);
      v.unmount();
    }
  });
});
