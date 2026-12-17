import { beforeEach, describe, expect, test } from "bun:test";
import type { GameViewLoose, ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush } from "../../test/fakes/fakeGameDeps";
import { parsed } from "../../test/fixtures";
import { keys } from "../lib/storage";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";

// 6.5 (#161; LLD 7 sections 7.2, 9.2, 9.4): the hand on the table. Roving tabindex, the pitch field in the confirm bar,
// NOT_IN_HAND, and the structural invariants the 6.6 skip handler and the card flights must keep.
beforeEach(resetSessions);

const FIXTURE = "submitting__player-unsubmitted";

async function open(preset?: (tab: ReturnType<typeof fakeServices>["tab"]) => void) {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved: 99, lastWaitingOnMe: false, lastSeenAt: 1 });
  preset?.(fake.tab);
  const v = await renderGame(<GameBody gameId={G} />, FIXTURE, { fake });
  await v.settle();
  return v;
}
type V = Awaited<ReturnType<typeof open>>;
const radios = (v: V) => v.getAllByRole("radio");
const tabs = (v: V) => radios(v).map((r) => r.tabIndex);
const key = (el: Element, k: string) => act(async () => void fireEvent.keyDown(el, { key: k }));
const focused = (v: V) => radios(v).indexOf(document.activeElement as HTMLElement);

describe("Hand roving tabindex (HT1, HT2)", () => {
  test("HT1 one tab stop (the first when nothing is selected); arrows move focus with wrap and never select or write", async () => {
    const v = await open();
    expect(tabs(v)).toEqual([0, -1, -1, -1, -1, -1, -1]);
    radios(v)[0]!.focus();
    await key(radios(v)[0]!, "ArrowDown");
    expect(focused(v)).toBe(1);
    await key(radios(v)[1]!, "ArrowRight");
    expect(focused(v)).toBe(2);
    await key(radios(v)[2]!, "ArrowUp");
    expect(focused(v)).toBe(1);
    await key(radios(v)[1]!, "ArrowLeft");
    expect(focused(v)).toBe(0);
    await key(radios(v)[0]!, "ArrowUp");
    expect(focused(v)).toBe(6);
    await key(radios(v)[6]!, "ArrowDown");
    expect(focused(v)).toBe(0);
    expect(v.queryByRole("radio", { checked: true })).toBeNull();
    expect(v.fake.tab.get(keys.selection(G, 2))).toBeNull();
    expect(tabs(v)).toEqual([0, -1, -1, -1, -1, -1, -1]); // focus moves, the single tab stop does not
  });

  test("HT1 Space and Enter are left to the button", async () => {
    const v = await open();
    for (const k of [" ", "Enter"]) {
      const prevented = !fireEvent.keyDown(radios(v)[1]!, { key: k });
      expect(prevented).toBe(false);
    }
  });

  test("HT2 the tab stop follows the selection, a restored selection, and falls back to the first when the card leaves", async () => {
    const v = await open();
    await act(async () => radios(v)[3]!.click());
    expect(tabs(v)).toEqual([-1, -1, -1, 0, -1, -1, -1]);
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const selectedId = view.you.hand[3]!.id;
    await v.push({ ...parsed(FIXTURE), view: { ...view, version: view.version + 1, you: { ...view.you, hand: view.you.hand.filter((c) => c.id !== selectedId) } } } as ViewDocLoose);
    expect(radios(v)).toHaveLength(6);
    expect(tabs(v)).toEqual([0, -1, -1, -1, -1, -1]);
    v.unmount();

    const id = view.you.hand[4]!.id;
    const restored = await open((tab) => tab.set(keys.selection(G, 2), JSON.stringify({ phase: view.round!.phase, id })));
    expect(tabs(restored)).toEqual([-1, -1, -1, -1, 0, -1, -1]);
  });
});

describe("Hand as a compact row (H1, #202)", () => {
  test("H1 the hand is one row that scrolls sideways, of compact cards with the full text at 18 px and never clamped", async () => {
    const v = await open();
    const group = v.container.querySelector("[role='radiogroup']")!;
    const cls = ` ${group.className} `;
    expect(cls).toContain(" flex ");
    expect(cls).toContain(" overflow-x-auto ");
    expect(cls).not.toContain(" flex-col ");
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    expect(radios(v).map((r) => r.querySelector("[data-card-text]")?.textContent)).toEqual(view.you.hand.map((c) => c.text));
    const clamp = /(^|\s)(truncate|line-clamp-\S+|text-ellipsis|overflow-hidden)(\s|$)/;
    for (const r of radios(v)) {
      expect(` ${r.className} `).toContain(" min-h-11 ");
      expect(` ${r.className} `).toContain(" text-lg ");
      expect(` ${r.className} `).toContain(" shrink-0 ");
      for (const el of [r, ...r.querySelectorAll("*")]) expect(clamp.test(el.getAttribute("class") ?? "")).toBe(false);
    }
  });
});

describe("Hand play (HT3)", () => {
  test("HT3 a click selects; Play sends exactly one confirmSubmission", async () => {
    const v = await open();
    await act(async () => radios(v)[1]!.click());
    expect(radios(v)[1]!.getAttribute("aria-checked")).toBe("true");
    expect(v.sent()).toEqual([]);
    const play = v.getByRole("button", { name: /^Play "/ });
    // #198 slice-gate fix: an 80-codepoint single-word card name must wrap inside the confirm bar instead of widening
    // the mobile layout viewport and pushing the Play button out from the hand card's hit target.
    expect(play.className).toContain("[overflow-wrap:anywhere]");
    await act(async () => play.click());
    expect(v.sent()).toHaveLength(1);
    expect(v.sent()[0]![0]).toBe("confirmSubmission");
  });
});

describe("Hand pitch in the confirm bar (HT4, HT10)", () => {
  test("HT4 the pitch field, hint and counter sit in the bar before Play; pitch off: none", async () => {
    const v = await open();
    const bar = v.container.querySelector("[data-confirm-bar]")!;
    const field = v.getByLabelText(/^pitch/i);
    expect(bar.contains(field)).toBe(true);
    expect(bar.textContent).toContain("Don't say whose card it is");
    expect(bar.querySelector("[data-pitch-count]")).not.toBeNull();
    const play = bar.querySelector("button")!;
    expect(Boolean(field.compareDocumentPosition(play) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await v.push({ ...parsed(FIXTURE), view: { ...view, version: view.version + 1, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: false } } } } as ViewDocLoose);
    expect(v.container.querySelector("[data-confirm-bar] input")).toBeNull();
    expect(v.queryByLabelText(/pitch/i)).toBeNull();
  });

  test("HT10 DOM order: the green line (#205), hand, confirm bar, then the seats last; one main inside the scene", async () => {
    const v = await open();
    const c = v.container;
    const scene = c.querySelector("[data-table-scene]")!;
    expect(scene.querySelectorAll("main")).toHaveLength(1);
    expect(c.querySelectorAll("main")).toHaveLength(1);
    const green = c.querySelector("[data-screen] [data-green-line]")!;
    const group = c.querySelector("[role='radiogroup']")!;
    const bar = c.querySelector("[data-confirm-bar]")!;
    const seats = c.querySelector("ol[aria-label='Seats at the table']")!;
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(green, group) && after(group, bar) && after(bar, seats)).toBe(true);
  });
});

describe("Hand rejections (HT5)", () => {
  test("HT5 NOT_IN_HAND clears the selection and its key, shows the copy and never resends", async () => {
    const v = await open();
    await act(async () => radios(v)[0]!.click());
    await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
    await act(async () => {
      v.f.calls.at(-1)!.reply(rejection("NOT_IN_HAND"));
      await flush();
    });
    expect(v.container.textContent).toContain("That card isn't in your hand any more.");
    expect(v.queryByRole("radio", { checked: true })).toBeNull();
    expect(v.fake.tab.get(keys.selection(G, 2))).toBeNull();
    expect(v.f.calls).toHaveLength(1);
  });

  test("HT5 PAUSED shows the copy and keeps the selection", async () => {
    const v = await open();
    await act(async () => radios(v)[0]!.click());
    await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
    await act(async () => {
      v.f.calls.at(-1)!.reply(rejection("PAUSED"));
      await flush();
    });
    expect(v.container.textContent).toContain("The game is paused until more players join.");
    expect(radios(v)[0]!.getAttribute("aria-checked")).toBe("true");
    expect(v.f.calls).toHaveLength(1);
  });
});

describe("Hand invariants for the skip handler and flights (HT8b, HT9)", () => {
  test("HT8b pointerdown and keydown on a card stay unprevented and leave the radios' structure alone", async () => {
    const v = await open();
    const snapshot = () => radios(v).map((r) => [r.parentElement, r.tabIndex, r.className, r.getAttribute("aria-checked")]);
    const before = snapshot();
    const scene = v.container.querySelector("[data-table-scene]")!;
    const seen: boolean[] = [];
    for (const type of ["pointerdown", "keydown"]) scene.addEventListener(type, (e) => seen.push(e.defaultPrevented));
    const card = radios(v)[2]!;
    expect(fireEvent.pointerDown(card)).toBe(true);
    for (const k of [" ", "Enter", "Tab", "Escape"]) expect(fireEvent.keyDown(card, { key: k })).toBe(true);
    expect(seen).toEqual([false, false, false, false, false]);
    expect(snapshot()).toEqual(before);
  });

  test("HT8c arrow keys on a card are handled by the hand (prevented, so the page does not scroll); Space and Enter are not", async () => {
    const v = await open();
    for (const k of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) expect(fireEvent.keyDown(radios(v)[2]!, { key: k })).toBe(false);
    for (const k of [" ", "Enter"]) expect(fireEvent.keyDown(radios(v)[2]!, { key: k })).toBe(true);
  });

  test("HT9 the hand and its cards take part in layout: no absolute, fixed, transform or animate classes", async () => {
    const v = await open();
    const bad = /(^|\s)(absolute|fixed|transform|animate-\S*)(\s|$)/;
    const group = v.container.querySelector("[role='radiogroup']")!;
    for (const el of [group, ...radios(v)]) expect(bad.test(el.className)).toBe(false);
  });
});
