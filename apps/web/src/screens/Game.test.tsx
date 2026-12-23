import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { CommandResponseLoose, GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { renderWith } from "../../test/render";
import { parsed, roundDoc } from "../../test/fixtures";
import { tableView } from "../../test/tableFixtures";
import { openSheet, resetUi } from "../lib/uiStore";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { setReduceMotion } from "../lib/reduceMotion";
import { SCREEN_MAP, screenFor } from "../game/screenFor";
import { MotionDepsContext } from "../motion/useMotion";
import { Game, GameBody } from "./Game";
import { resetCommandNotice } from "./CommandNotice";

beforeEach(() => (resetSessions(), resetUi(), resetCommandNotice()));
const screen = (v: { container: HTMLElement }) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");

describe("GameBody", () => {
  // #158 (LLD 7 section 7.1a): the live screens sit inside the table scene; the others do not.
  test("the live screens mount inside the table scene, and the skeleton, departed and unknown keys do not", async () => {
    const scene = (v: { container: HTMLElement }) => v.container.querySelector("[data-table-scene]") !== null;
    const loading = await renderGame(<GameBody gameId="g" />, null);
    expect(scene(loading)).toBe(false);
    loading.unmount();
    for (const fixture of ["lobby__player", "writing__player-writer", "writing__player-finished", "submitting__player-unsubmitted", "submitting__player-submitted", "submitting__judge", "judging__judge", "judging__player-submitter", "submitting__player-sitting-out", "paused__judge", "judging__spectator", "finished__player"]) {
      const v = await renderGame(<GameBody gameId="g" />, fixture);
      expect({ fixture, scene: scene(v), mains: v.container.querySelectorAll("main").length }).toEqual({ fixture, scene: true, mains: 1 });
      v.unmount();
    }
    const departed = await renderGame(<GameBody gameId="g" />, "departed__left");
    expect(scene(departed)).toBe(false);
  });

  // #204 T1 (LLD 7 section 7.1a): the talk trigger sits in the table header after the standings strip, in DOM and so in Tab
  // order, on every talk screen; never in the felt or the seat list, and no part of the picker comes before the scene.
  test("T1 the talk trigger is in the table header after the standings strip on every talk screen", async () => {
    const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
    for (const [fixture, key] of [["writing__player-writer", "write"], ["writing__player-finished", "ready"], ["submitting__player-unsubmitted", "hand"], ["submitting__player-submitted", "submitted"], ["submitting__judge", "judgeWait"], ["judging__judge", "judgeReveal"], ["judging__player-submitter", "judgingWait"], ["submitting__player-sitting-out", "sitOut"], ["paused__judge", "paused"]] as const) {
      const v = await renderGame(<GameBody gameId="g" />, fixture);
      expect({ fixture, screen: screen(v) }).toEqual({ fixture, screen: key });
      const c = v.container;
      const trigger = c.querySelector("[data-talk-trigger]")!;
      const scene = c.querySelector("[data-table-scene]")!;
      const header = c.querySelector("[data-scene-header]");
      const strip = c.querySelector("[data-standings]")!;
      expect({ fixture, found: trigger !== null && scene !== null && strip !== null }).toEqual({ fixture, found: true });
      expect({ fixture, inHeader: header !== null && header.contains(trigger) }).toEqual({ fixture, inHeader: true });
      expect({ fixture, afterStrip: Boolean(strip.compareDocumentPosition(trigger) & FOLLOWS) }).toEqual({ fixture, afterStrip: true });
      expect({ fixture, inTable: trigger.closest("[data-felt], [data-seat-list]") !== null }).toEqual({ fixture, inTable: false });
      const ahead = [...c.querySelectorAll("[data-talk-picker]")].filter((el) => Boolean(el.compareDocumentPosition(scene) & FOLLOWS) && !el.contains(scene));
      expect({ fixture, ahead: ahead.length }).toEqual({ fixture, ahead: 0 });
      v.unmount();
    }
  });

  // #206 C4 (LLD 7 section 7.1a): on table live screens the status row (with the host's Host console link) and the
  // command/departure notices sit in the scene header cell above the header row; non-table screens keep standalone chrome.
  test("C4 table live screens put the status row and notices in the scene header cell above the header, before the felt, screen and seats", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "submitting__host");
    const c = v.container;
    const cell = c.querySelector("[data-scene-header]")!;
    const status = c.querySelector("[data-game-status]")!;
    const hostLink = v.getByRole("link", { name: "Host console" });
    const strip = c.querySelector("[data-standings]")!;
    const talk = c.querySelector("[data-talk-trigger]")!;
    expect(cell).not.toBeNull();
    expect(status).not.toBeNull();
    expect(cell.contains(status)).toBe(true);
    // #228: the host's console link is an icon in the header bar below the status row, never in it.
    expect(status.contains(hostLink)).toBe(false);
    expect(cell.querySelector("[data-scene-bar]")!.contains(hostLink)).toBe(true);
    expect(Boolean(status.compareDocumentPosition(hostLink) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(cell.contains(strip)).toBe(true);
    expect(cell.contains(talk)).toBe(true);
    // #206 fix: the header cell adds no horizontal padding; the chrome rows keep their own px-4 and the header slot
    // wrapper supplies the standings/talk px-4, so phone widths get one 16 px gutter, not two.
    expect(cell.className.split(/\s+/)).not.toContain("px-4");
    expect(status.className.split(/\s+/)).toContain("px-4");
    const slot = strip.closest<HTMLElement>("[data-scene-header-slot]");
    expect(slot).not.toBeNull();
    expect(slot!.className.split(/\s+/)).toContain("px-4");
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(status, strip) && after(strip, talk), "status row before the standings strip and talk trigger").toBe(true);
    const felt = c.querySelector("[data-felt]")!;
    const main = c.querySelector("main")!;
    const seats = c.querySelector("ol[aria-label='Seats at the table']")!;
    expect(after(talk, felt) && after(felt, main) && after(main, seats)).toBe(true);
    v.unmount();

    // A departure notice on a live screen is in the same header cell.
    const fake = fakeServices();
    fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: 99, lastWaitingOnMe: false, lastSeenAt: 1 });
    const dep = await renderGame(<GameBody gameId="g" />, "judging__player-submitter", { fake });
    await dep.settle();
    const doc = parsed("judging__player-submitter");
    const view = doc.view as Extract<GameViewLoose, { kind: "live" }>;
    const leaver = "p_aaaaaaae";
    const next = view.players.map((pl) => (pl.id === leaver ? { ...pl, status: "left" as const, departure: { round: 1, withdrawn: true } } : pl));
    await dep.push({ ...doc, version: 50, view: { ...view, version: 50, players: next } } as ViewDocLoose);
    await dep.settle();
    const notice = dep.container.querySelector("[data-departure-notice]")!;
    expect(notice).not.toBeNull();
    const depCell = notice.closest("[data-scene-header]")!;
    expect(depCell).not.toBeNull();
    expect(depCell.className.split(/\s+/)).not.toContain("px-4");
    expect(notice.parentElement!.className.split(/\s+/)).toContain("px-4");
    dep.unmount();
  });

  test("C4 a command notice on the hand is in the scene header cell", async () => {
    const hand = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted", { fake: fakeServices() });
    await hand.settle();
    await act(async () => hand.getAllByRole("radio")[0]!.click());
    await act(async () => hand.getByRole("button", { name: /^Play "/ }).click());
    await hand.reply(rejection("ALREADY_SUBMITTED"));
    const commandNotice = hand.container.querySelector("[data-command-notice]")!;
    expect(commandNotice).not.toBeNull();
    const handCell = commandNotice.closest("[data-scene-header]")!;
    expect(handCell).not.toBeNull();
    expect(handCell.className.split(/\s+/)).not.toContain("px-4");
    expect(commandNotice.className.split(/\s+/)).toContain("px-4");
    hand.unmount();
  });

  test("C4 non-table screens keep the status row standalone, outside any scene header", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "departed__left");
    expect(v.container.querySelector("[data-table-scene]")).toBeNull();
    expect(v.container.querySelector("[data-scene-header]")).toBeNull();
    const status = v.container.querySelector("[data-game-status]")!;
    expect(status).not.toBeNull();
    expect(status.closest("[data-screen]")).toBeNull();
    const main = v.container.querySelector("main")!;
    expect(Boolean(status.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  test("a skeleton until the first view, with a retry card after 10 s", async () => {
    const v = await renderGame(<GameBody gameId="g" slowAfterMs={20} />, null);
    expect(screen(v)).toBe("game");
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    expect(v.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(() => new Promise<void>((r) => setTimeout(r, 40)));
    expect(v.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  // T7/W3: 5.5 built `write` and `ready`; 5.6 replaced the round screens' placeholders.
  test("T7 the lobby, then the write, ready and submitted screens", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__player");
    expect(screen(v)).toBe("lobby");
    const writing = parsed("writing__player-writer");
    await v.push({ ...writing, version: 20, view: { ...writing.view!, version: 20 } } as ViewDocLoose);
    expect(screen(v)).toBe("write");
    expect(v.getByRole("heading", { name: "Write your cards" })).toBeDefined();

    const finished = parsed("writing__player-finished");
    await v.push({ ...finished, version: 21, view: { ...finished.view!, version: 21 } } as ViewDocLoose);
    expect(screen(v)).toBe("ready");
    expect(v.getByRole("heading", { name: "You're ready" })).toBeDefined();

    const submitted = parsed("submitting__player-submitted");
    await v.push({ ...submitted, version: 22, view: { ...submitted.view!, version: 22 } } as ViewDocLoose);
    expect(screen(v)).toBe("submitted");
    expect(v.container.textContent).toContain("You played: \u201ccard c_000000005q\u201d with a pitch. The judge sees plays in a shuffled order, with no names.");
    expect(v.getByRole("link", { name: "My seat" })).toBeDefined();
  });

  // Every 5.6 screen key is a real screen.
  test("T7 every round key routes to its screen", async () => {
    const cases = [
      ["hand", "submitting__player-unsubmitted"],
      ["submitted", "submitting__player-submitted"],
      ["judgeWait", "submitting__judge"],
      ["judgeReveal", "judging__judge"],
      ["judgingWait", "judging__player-submitter"],
      ["sitOut", "submitting__player-sitting-out"],
      ["paused", "paused__judge"],
      ["over", "finished__player"],
      ["board", "submitting__spectator"],
    ] as const;
    for (const [key, fixture] of cases) {
      const v = await renderGame(<GameBody gameId="g" />, fixture);
      expect([key, screen(v)]).toEqual([key, key]);
      expect(v.container.querySelector(`[data-screen="${key}"]`), key).not.toBeNull();
      v.unmount();
    }
  });

  // A4/§9.2: a pause and resume can produce the same line again; the mounted region must change the DOM each time.
  test("T7 the mounted live region announces the same waited-on line again after a pause", async () => {
    const v = await renderGame(<Game gameId={G} />, "lobby__player");
    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only')!;
    const at = (name: string, version: number): ViewDocLoose => {
      const doc = parsed(name);
      return { ...doc, version, view: doc.view === null ? null : { ...doc.view, version } } as ViewDocLoose;
    };
    expect(region().textContent).toBe("");
    await v.push(at("submitting__player-unsubmitted", 30));
    expect(region().textContent).toContain("It's your turn");
    await v.push(at("submitting__player-submitted", 31));
    expect(region().textContent).toBe("");
    await v.push(at("submitting__player-unsubmitted", 32));
    expect(region().textContent).toContain("It's your turn");
  });

  // MO15 (#163): motion decorates the end state; the one live-region line is the same with reduced motion on and off.
  test("MO15 the live-region line is identical with reduced motion on and off, and announce.ts does not import motion/", async () => {
    const lines: string[] = [];
    for (const reduced of [false, true]) {
      setReduceMotion(reduced);
      const animate = () => ({ cancel() {}, onfinish: null });
      const v = await renderGame(<MotionDepsContext value={{ animate, rect: () => ({ left: 1, top: 1, width: 9, height: 9 }) }}><Game gameId={G} /></MotionDepsContext>, "lobby__player");
      const doc = parsed("submitting__player-unsubmitted");
      await v.push({ ...doc, version: 30, view: { ...doc.view!, version: 30 } } as ViewDocLoose);
      lines.push(v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only')!.textContent!);
      v.unmount();
    }
    setReduceMotion(false);
    expect(lines[0]).toContain("It's your turn");
    expect(lines[1]).toBe(lines[0]!);
    expect(readFileSync(new URL("../game/announce.ts", import.meta.url), "utf8")).not.toMatch(/motion\//);
  });

  // #168 V5: a remote talk change announces once through the one route LiveRegion, with no second region in the table layer.
  test("a remote newly set talk announces once in the one LiveRegion, and a clear is silent", async () => {
    const v = await renderGame(<Game gameId={G} />, null);
    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only')!;
    const base = tableView({ n: 4, phase: "WRITING" });
    const live = base.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await v.push(base);
    expect(region().textContent).toBe("");
    const talked: typeof live = { ...live, version: live.version + 1, players: live.players.map((p, i) => (i === 0 ? { ...p, talk: "Nice" } : p)) };
    await v.push({ ...base, version: talked.version, view: talked } as ViewDocLoose);
    expect(region().textContent).toBe("Name0: Nice");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1);
    const scene = v.container.querySelector("[data-table-scene]")!;
    const inside = [...scene.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']")];
    expect(inside.every((el) => el.hasAttribute("data-save"))).toBe(true);
    const cleared: typeof live = { ...live, version: talked.version + 1 };
    await v.push({ ...base, version: cleared.version, view: cleared } as ViewDocLoose);
    expect(region().textContent).toBe("");
    // Re-applying an equal view (a new version with the same talk already shown) does not announce it again.
    await v.push({ ...base, version: talked.version + 2, view: { ...talked, version: talked.version + 2 } } as ViewDocLoose);
    expect(region().textContent).toBe("Name0: Nice");
    await v.push({ ...base, version: talked.version + 3, view: { ...talked, version: talked.version + 3 } } as ViewDocLoose);
    expect(region().textContent).toBe("");
  });

  // V3 (LLD 7 sections 9.2, 11.1): the one LiveRegion announces a remote `resolved`; the toast is not a second region.
  test("T7/V3 a remote result is announced exactly once and the toast is not a live region", async () => {
    const fake = fakeServices();
    const v = await renderGame(<Game gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await act(async () => (v.f.listener("rounds").next(snap(roundDoc(2))), flush()));
    const doc = parsed("submitting__player-submitted");
    const view = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await v.push({ ...doc, version: 10, view: { ...view, version: 10, resolved: 2 } } as ViewDocLoose);

    const live = [...v.container.querySelectorAll('[aria-live="polite"].sr-only')];
    expect(live).toHaveLength(1);
    expect(live[0]!.textContent).toBe("Round 2 is in.");
    const toast = v.container.querySelector("[data-result]")!;
    expect(toast.getAttribute("role")).toBe("region");
    expect(toast.getAttribute("aria-live")).toBeNull();
    expect(toast.closest("[aria-live]")).toBeNull();
  });

  test("T7 an own judge pick does not announce when the result snapshot lands first", async () => {
    const v = await renderGame(<Game gameId={G} />, "judging__judge");
    const before = parsed("judging__judge").view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await act(async () => v.getAllByRole("radio")[0]!.click());
    await act(async () => v.getByRole("button", { name: /^Pick "/ }).click());
    const next = { ...before, version: before.version + 1, resolved: before.resolved + 1 };
    const doc = parsed("judging__judge");
    await v.push({ ...doc, version: next.version, view: next } as ViewDocLoose);
    const region = () => v.container.querySelector<HTMLElement>('div[aria-live="polite"].sr-only');
    expect(region()?.textContent).toBe(""); // the held snapshot must not announce the viewer's own pick
    await v.reply({ ok: true, version: next.version, replay: false, sv: 1, view: next } as CommandResponseLoose);
    expect(region()?.textContent).toBe("");
  });

  // V2 (#115 cross-step review; #206 compact bar): GameBody measures the active sticky bar with a ResizeObserver and on
  // scroll and feeds the toast's inset: the confirm region (dock plus Play) at every width (#237); re-queried on the screen
  // key, 0 when there is no bar.
  class FakeResizeObserver {
    static all: FakeResizeObserver[] = [];
    observed: Element[] = [];
    disconnected = false;
    constructor(readonly cb: ResizeObserverCallback) {
      FakeResizeObserver.all.push(this);
    }
    observe(el: Element) {
      this.observed.push(el);
    }
    unobserve() {}
    disconnect() {
      this.disconnected = true;
    }
    fire() {
      this.cb([], this as unknown as ResizeObserver);
    }
  }
  const COMPACT_QUERY = "(max-width: 639px), (orientation: landscape) and (max-height: 500px)";
  const stubCompact = (compact: boolean) => {
    const real = window.matchMedia;
    (window as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = ((query: string) => ({
      matches: compact && query === COMPACT_QUERY,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent() { return false; },
    })) as unknown as typeof window.matchMedia;
    return () => { window.matchMedia = real; };
  };
  test("T7/V2 desktop measures the stacked confirm region's top and re-queries it", async () => {
    const realResizeObserver = globalThis.ResizeObserver;
    const restoreMedia = stubCompact(false);
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    FakeResizeObserver.all = [];
    try {
      const v = await renderGame(<GameBody gameId="g" />, "submitting__player-unsubmitted", { fake: fakeServices() });
      await v.settle();
      await act(async () => (v.f.listener("rounds").next(snap(roundDoc(1))), flush()));
      const region = v.container.querySelector<HTMLElement>("[data-confirm-region]")!;
      const bar = v.container.querySelector<HTMLElement>("[data-confirm-bar]")!;
      const layer = v.container.querySelector<HTMLElement>("[data-result-layer]")!;
      expect(region).not.toBeNull();
      expect(bar).not.toBeNull();
      expect(region.contains(bar)).toBe(true);
      const observer = FakeResizeObserver.all.find((o) => o.observed.includes(region));
      expect(observer).toBeDefined();
      expect(FakeResizeObserver.all.some((o) => o.observed.includes(bar))).toBe(false);

      // The inset is the distance from the viewport's bottom edge to the active bar's real top (#216 review): a bar above
      // the screen's bottom padding, or in flow above the bottom edge on a plays-first screen, holds the toast above it.
      const h = window.innerHeight;
      let at = { top: h - 128, bottom: h - 16, height: 192 };
      region.getBoundingClientRect = () => at as DOMRect;
      await act(async () => observer!.fire());
      expect(layer.style.getPropertyValue("--result-inset")).toBe("128px");
      // The bar moves on scroll without resizing, so a scroll re-measures it.
      at = { top: h - 300, bottom: h - 232, height: 192 };
      await act(async () => void window.dispatchEvent(new Event("scroll")));
      expect(layer.style.getPropertyValue("--result-inset")).toBe("300px");
      // A bar scrolled into the top half leaves the toast on the bottom edge, below it, rather than pushed off the top.
      at = { top: 40, bottom: 108, height: 192 };
      await act(async () => void window.dispatchEvent(new Event("scroll")));
      expect(layer.style.getPropertyValue("--result-inset")).toBe("0px");

      // A screen with no bar re-queries to 0 rather than keeping the previous height.
      const submitted = parsed("submitting__player-submitted");
      await v.push({ ...submitted, version: 30, view: { ...submitted.view!, version: 30 } } as ViewDocLoose);
      expect(v.container.querySelector("[data-result]")).not.toBeNull();
      expect(layer.style.getPropertyValue("--result-inset")).toBe("0px");
    } finally {
      globalThis.ResizeObserver = realResizeObserver;
      restoreMedia();
    }
  });

  // #237: the whole confirm region is the sticky bar under the compact rule too, so the toast's inset is the region's top
  // (dock included), never the inner Play bar's, and no media query decides it.
  test("T7/V2 compact measures the whole confirm region, dock included, not the inner Play bar", async () => {
    const realResizeObserver = globalThis.ResizeObserver;
    const restoreMedia = stubCompact(true);
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    FakeResizeObserver.all = [];
    try {
      const v = await renderGame(<GameBody gameId="g" />, "submitting__player-unsubmitted", { fake: fakeServices() });
      await v.settle();
      await act(async () => (v.f.listener("rounds").next(snap(roundDoc(1))), flush()));
      const region = v.container.querySelector<HTMLElement>("[data-confirm-region]")!;
      const bar = v.container.querySelector<HTMLElement>("[data-confirm-bar]")!;
      const layer = v.container.querySelector<HTMLElement>("[data-result-layer]")!;
      expect(region).not.toBeNull();
      expect(bar).not.toBeNull();
      const observer = FakeResizeObserver.all.find((o) => o.observed.includes(region));
      expect(observer).toBeDefined();
      expect(FakeResizeObserver.all.some((o) => o.observed.includes(bar))).toBe(false);

      const h = window.innerHeight;
      region.getBoundingClientRect = () => ({ top: h - 188, bottom: h, height: 188 }) as DOMRect;
      bar.getBoundingClientRect = () => ({ top: h - 68, bottom: h, height: 68 }) as DOMRect;
      await act(async () => observer!.fire());
      expect(layer.style.getPropertyValue("--result-inset")).toBe("188px");
      // #237: the root's scroll padding follows the measured region so a focused card is never scrolled under it.
      expect(document.documentElement.style.scrollPaddingBottom).toBe("188px");
    } finally {
      globalThis.ResizeObserver = realResizeObserver;
      restoreMedia();
    }
  });

  test("T7/H1 the round headers link the host to the console, and only the host", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__host");
    expect(v.getByRole("link", { name: "Host console" }).getAttribute("href")).toBe(`/g/${G}/host`);
    v.unmount();
    const player = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted");
    expect(player.queryByRole("link", { name: "Host console" })).toBeNull();
  });

  test("T7 an unknown turn asks for an update", async () => {
    const v = await renderGame(<GameBody gameId="g" />, null);
    const doc = parsed("lobby__player");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { audience: "player" }>;
    await v.push({ ...doc, view: { ...view, you: { ...view.you, turn: "new_turn" } } });
    expect(screen(v)).toBe("unknown");
    expect(v.getByRole("alert").textContent).toContain("Update needed");
  });

  // #233 V1: the lobby has no standings band or empty header slot on any audience; non-lobby live screens keep theirs.
  test("V1 lobby view bodies draw no standings band or header slot, while non-lobby live screens keep them", async () => {
    for (const name of ["lobby__host", "lobby__player", "lobby__spectator", "lobby__unseatedHost"]) {
      const v = await renderGame(<GameBody gameId="g" />, name, { kind: name === "lobby__unseatedHost" ? "host" : "seat" });
      expect([name, v.container.querySelectorAll("[data-standings]").length]).toEqual([name, 0]);
      expect([name, v.container.querySelector("[data-scene-header-slot]") !== null]).toEqual([name, false]);
      v.unmount();
    }
    for (const name of ["submitting__spectator", "finished__player"]) {
      const v = await renderGame(<GameBody gameId="g" />, name);
      expect([name, v.container.querySelectorAll("[data-standings]").length]).toEqual([name, 1]);
      expect([name, v.container.querySelector("[data-scene-header-slot]") !== null]).toEqual([name, true]);
      v.unmount();
    }
  });

  // A host who leaves the seat in LOBBY has a host-audience view (lobby__unseatedHost): the lobby must keep its controls.
  test("T8 a host-audience LOBBY renders the lobby and its host controls", async () => {
    const v = await renderGame(<GameBody gameId="g" />, "lobby__unseatedHost", { kind: "host" });
    expect(screen(v)).toBe("lobby");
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

  test("T7/H10 a departed session shows its reason and offers Home only", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "departed", gameId: G, reason: "left" } } }));
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(screen(v)).toBe("departed");
    expect(v.getByRole("heading").textContent).toBe("You left");
    expect(v.getByRole("link", { name: "Go to the home page" }).getAttribute("href")).toBe("/");
    expect(v.queryByRole("button", { name: /watch/i })).toBeNull();
  });

  test("T7/H10 Gone says the game was deleted and offers no share or Me link", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "gone", gameId: G } } }));
    openSheet({ kind: "share", gameId: G, roomCode: "BCDF" });
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(screen(v)).toBe("gone");
    expect(v.getByRole("heading").textContent).toBe("This game was deleted");
    expect(v.queryByRole("link", { name: "My seat" })).toBeNull();
    expect(v.queryByRole("button", { name: "Share" })).toBeNull();
    expect(v.queryByRole("dialog")).toBeNull(); // a sheet from before cannot outlive the game
    expect(v.getByRole("link", { name: "Go to the home page" }).getAttribute("href")).toBe("/");
  });

  test("T7/H10 Departed also drops a lingering sheet", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "departed", gameId: G, reason: "removed" } } }));
    openSheet({ kind: "share", gameId: G, roomCode: "BCDF" });
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(screen(v)).toBe("departed");
    expect(v.queryByRole("dialog")).toBeNull();
  });

  // C5 (LLD 7 section 9.2): a share-sheet copy announces in the dialog's region, and a repeat still changes it.
  test("C5 a share-sheet copy announces in the dialog's region and a repeat still changes it", async () => {
    const v = await renderGame(<Game gameId={G} />, "lobby__player");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1); // the route shell at rest
    await act(async () => openSheet({ kind: "share", gameId: G, roomCode: "BCDF" }));
    const dialog = v.getByRole("dialog");
    const dialogRegion = () => dialog.querySelector('[aria-live="polite"].sr-only');
    const routeRegion = () => [...v.container.querySelectorAll('[aria-live="polite"].sr-only')].find((el) => !el.closest("dialog"));
    expect(dialogRegion()).not.toBeNull();
    expect(routeRegion()).not.toBeNull();
    const link = v.getByRole("button", { name: "Copy invite link" });
    await act(async () => void fireEvent.click(link));
    await v.settle();
    expect(dialogRegion()?.textContent).toBe("Copied");
    expect(routeRegion()?.textContent).toBe("");
    // A repeat must still change the DOM. Observe the region rather than sampling its intermediate empty frame, which races
    // the announcer's 0 ms clear-then-set tick.
    const seen: MutationRecord[] = [];
    const observer = new MutationObserver((records) => seen.push(...records));
    observer.observe(dialogRegion()!, { childList: true, characterData: true, subtree: true });
    await act(async () => void fireEvent.click(link));
    await v.settle();
    seen.push(...observer.takeRecords());
    observer.disconnect();
    expect(seen.length).toBeGreaterThan(0);
    expect(dialogRegion()?.textContent).toBe("Copied");
    expect(routeRegion()?.textContent).toBe("");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(2); // the route shell plus the open dialog
  });

  // C9/§9.2: a route-level announcement while a dialog is open lands in the dialog's region, not the cleared route shell.
  test("C9 a remote announcement while a dialog is open lands in the dialog's region", async () => {
    const v = await renderGame(<Game gameId={G} />, "paused__judge");
    await act(async () => void fireEvent.click(v.getByRole("button", { name: "Share invite" })));
    const dialog = v.getByRole("dialog");
    const dialogRegion = () => dialog.querySelector('[aria-live="polite"].sr-only');
    const routeRegion = () => [...v.container.querySelectorAll('[aria-live="polite"].sr-only')].find((el) => !el.closest("dialog"));
    expect(dialogRegion()).not.toBeNull();
    expect(routeRegion()?.textContent).toBe("");
    const doc = parsed("paused__judge");
    const before = doc.view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const next = { ...before, version: before.version + 1, waitingOn: [before.you.playerId] };
    await v.push({ ...doc, version: next.version, view: next } as ViewDocLoose);
    expect(dialogRegion()?.textContent).toContain("It's your turn");
    expect(routeRegion()?.textContent).toBe("");
  });

  // C9: the game route shell owns one explicit region even when GameBody is not mounted.
  test("C9 the game route has exactly one explicit live region outside GameBody", async () => {
    sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: { status: "needsLink", gameId: G, reason: "revoked" } } }));
    const v = await renderWith(<Game gameId={G} />, { path: `/g/${G}`, fake: fakeServices() });
    expect(screen(v)).toBe("needs-link");
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1);
  });
});

// V8 (#165; LLD 7 sections 7.1 and 7.2): one map decides table, page or board-if-view for all 14 screen keys, and `GameBody`
// reads it instead of a hand-kept set.
describe("the scene map (V8)", () => {
  test("SCREEN_MAP covers every key and its mode matches what GameBody draws", async () => {
    expect(Object.keys(SCREEN_MAP).sort()).toEqual(["board", "departed", "hand", "judgeReveal", "judgeWait", "judgingWait", "lobby", "over", "paused", "ready", "sitOut", "submitted", "unknown", "write"]);
    const table = await renderGame(<GameBody gameId="g" />, "lobby__player");
    expect(SCREEN_MAP[screenFor(parsed("lobby__player").view!)]).toBe("table");
    expect(table.container.querySelector("[data-table-scene]")).not.toBeNull();
    const departed = await renderGame(<GameBody gameId="g" />, "departed__left");
    expect(SCREEN_MAP.departed).toBe("page");
    expect(departed.container.querySelector("[data-table-scene]")).toBeNull();
    const board = await renderGame(<GameBody gameId="g" />, "submitting__spectator");
    expect(SCREEN_MAP.board).toBe("board-if-view");
    expect(board.container.querySelector("[data-table-scene]")).not.toBeNull();
    // board-if-view with no view (a disabled spectator doc) is the page form of the Board: no table.
    const none = await renderGame(<GameBody gameId="g" />, null, { fake: fakeServices() });
    await none.push({ ...parsed("lobby__spectator"), view: null } as ViewDocLoose);
    expect(none.container.querySelector("[data-screen='board']")).not.toBeNull();
    expect(none.container.querySelector("[data-table-scene]")).toBeNull();
  });

  test("GameBody reads the map, and the old TABLE_KEYS set is gone", () => {
    const source = readFileSync(new URL("./Game.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/TABLE_KEYS/);
    expect(source).toMatch(/SCREEN_MAP/);
  });
});
