import { beforeEach, describe, expect, test } from "bun:test";
import { TEXT_LIMITS, type GameViewLoose, type ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { flush } from "../../test/fakes/fakeGameDeps";
import { parsed } from "../../test/fixtures";
import { keys } from "../lib/storage";
import { resetSessions } from "../session/sessionStore";
import { fitFontPx, HAND_CARD_FIT_K } from "../table/slots";
import { GameBody } from "./Game";

// 6.5 (#161; LLD 7 sections 7.2, 9.2, 9.4): the hand on the table. Roving tabindex, the pitch dock above the Play bar (#206),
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

describe("Hand wraps without sideways scroll (H1, #221)", () => {
  test("H1 the hand is a wrapping radiogroup of compact cards with the full text at 18 px and never clamped", async () => {
    const v = await open();
    const group = v.container.querySelector("[role='radiogroup']")!;
    const cls = ` ${group.className} `;
    expect(cls).toContain(" flex ");
    expect(cls).toContain(" flex-wrap ");
    expect(cls, "the hand does not scroll sideways inside itself").not.toContain(" overflow-x-auto ");
    expect(cls, "no inline-size containment; the wrapping hand stays in the scene column").not.toContain("[contain:inline-size]");
    expect(cls).not.toContain(" flex-col ");
    // Row gap 12 px and side padding 6 px / top padding 12 px keep the 4 px raise and 5 px outline clear of the row
    // above, the hand's sides and its top (#221, LLD 7 section 7.1a Hand).
    expect(cls).toContain(" gap-x-2 ");
    expect(cls).toContain(" gap-y-3 ");
    expect(cls).toContain(" px-1.5 ");
    expect(cls).toContain(" pt-3 ");
    expect(cls).toContain(" pb-2 ");
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    expect(radios(v).map((r) => r.querySelector("[data-card-text]")?.textContent)).toEqual(view.you.hand.map((c) => c.text));
    const clamp = /(^|\s)(truncate|line-clamp-\S+|text-ellipsis|overflow-hidden)(\s|$)/;
    for (const r of radios(v)) {
      expect(` ${r.className} `).toContain(" min-h-11 ");
      expect(` ${r.className} `).toContain(" text-lg ");
      expect(` ${r.className} `).toContain(" !w-36 ");
      expect(r.className, "hand card hyphenates before it breaks anywhere").toContain("[hyphens:auto]");
      const text = r.querySelector("[data-card-text]")!.textContent ?? "";
      const size = fitFontPx(text, HAND_CARD_FIT_K, 18, 11);
      expect(r.style.fontSize, "hand card text shrinks to its longest word in the 84 px content width").toBe(`${size}px`);
      const longest = Math.max(...text.split(/[ -]/).map((word) => word.length));
      expect(longest * size * 0.6, `${text} fits its longest word whole`).toBeLessThanOrEqual(84 + 0.01);
      // Planted stale k=200 (the 120 px full-width width) would let a 13-letter word overflow 84 px and break mid-word.
      const stale = fitFontPx("Scientifically", 200, 18, 11);
      expect(13 * stale * 0.6).toBeGreaterThan(84);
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

describe("Hand pitch in the dock (HT4, HT10)", () => {
  test("HT4 the pitch dock sits after the hand and before the Play-only bar; over-limit blocks Play from the dock; pitch off: none", async () => {
    const v = await open();
    const c = v.container;
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const group = c.querySelector("[role='radiogroup']")!;
    const dock = c.querySelector("[data-pitch-dock]")!;
    const bar = c.querySelector("[data-confirm-bar]")!;
    expect(dock).not.toBeNull();
    expect(bar).not.toBeNull();
    expect(after(group, dock), "dock after the hand row").toBe(true);
    expect(after(dock, bar), "dock before the Play bar").toBe(true);
    const field = v.getByLabelText(/^pitch/i) as HTMLInputElement;
    expect(dock.contains(field), "field inside the dock").toBe(true);
    expect(dock.querySelector(`label[for="${field.id}"]`), "label in the dock for the field").not.toBeNull();
    expect(dock.textContent).toContain("Don't say whose card it is");
    const count = dock.querySelector("[data-pitch-count]")!;
    expect(count).not.toBeNull();
    const describedBy = field.getAttribute("aria-describedby");
    expect(describedBy, "input named the hint and counter").not.toBeNull();
    const described = describedBy!.split(/\s+/).filter(Boolean);
    expect(described).toHaveLength(2);
    expect(described).toContain(count.id);
    const hint = dock.querySelector(`#${described.find((id) => id !== count.id)}`);
    expect(hint?.textContent).toContain("Don't say whose card it is");
    // The Play bar is Play + slot status only: no pitch input, hint or counter.
    expect(bar.querySelector("input")).toBeNull();
    expect(bar.querySelector("[data-pitch-count]")).toBeNull();
    expect(bar.textContent).not.toContain("Don't say whose card it is");
    const play = bar.querySelector("button")!;
    expect(play.textContent).toMatch(/^Play/);
    expect(bar.querySelectorAll("button")).toHaveLength(1);
    // #237: the hint stays a real element the input is described by, and also shows as the placeholder where the dock hides the line.
    const hintEl = dock.querySelector("[data-pitch-hint]")!;
    expect(hintEl.textContent).toBe("Don't say whose card it is");
    expect(field.getAttribute("aria-describedby")!.split(" ")).toContain(hintEl.id);
    expect(field.placeholder).toBe(hintEl.textContent);
    // Over-limit pitch in the dock disables Play.
    await act(async () => radios(v)[0]!.click());
    await act(async () => void fireEvent.change(v.getByLabelText(/^pitch/i), { target: { value: "x".repeat(TEXT_LIMITS.pitch + 1) } }));
    expect((v.getByRole("button", { name: /^Play "/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(dock.querySelector("[data-pitch-count]")!.className).toContain("text-danger");
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    await v.push({ ...parsed(FIXTURE), view: { ...view, version: view.version + 1, settings: { ...view.settings, variants: { ...view.settings.variants, pitch: false } } } } as ViewDocLoose);
    expect(c.querySelector("[data-pitch-dock]")).toBeNull();
    expect(c.querySelector("[data-confirm-bar] input")).toBeNull();
    expect(v.queryByLabelText(/pitch/i)).toBeNull();
  });

  test("HT10 DOM order: the green line (#205), hand radiogroup, pitch dock, Play confirm bar, then the seats last; one main inside the scene", async () => {
    const v = await open();
    const c = v.container;
    const scene = c.querySelector("[data-table-scene]")!;
    expect(scene.querySelectorAll("main")).toHaveLength(1);
    expect(c.querySelectorAll("main")).toHaveLength(1);
    const green = c.querySelector("[data-screen] [data-green-line]")!;
    const group = c.querySelector("[role='radiogroup']")!;
    const dock = c.querySelector("[data-pitch-dock]")!;
    const bar = c.querySelector("[data-confirm-bar]")!;
    const seats = c.querySelector("ol[aria-label='Seats at the table']")!;
    expect(dock).not.toBeNull();
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(green, group) && after(group, dock) && after(dock, bar) && after(bar, seats)).toBe(true);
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

// 10.6 V5: a bookmark beside each hand card, separate from card selection.
describe("Hand bookmarks (V5, 10.6)", () => {
  test("V5 each card has a sibling 44 px bookmark outside its radio; pressing it neither selects, roves nor sends confirmSubmission", async () => {
    const v = await open();
    const bookmarks = await v.findAllByRole("button", { name: /^Save: / });
    expect(bookmarks).toHaveLength(7);
    expect(radios(v)).toHaveLength(7);
    expect(tabs(v)).toEqual([0, -1, -1, -1, -1, -1, -1]);
    const view = parsed(FIXTURE).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    bookmarks.forEach((bookmark, i) => {
      expect(bookmark.tagName).toBe("BUTTON");
      expect(bookmark.getAttribute("aria-pressed")).toBe("false");
      expect(bookmark.className).toContain("size-11");
      expect(bookmark.getAttribute("aria-label")).toBe(`Save: ${view.you.hand[i]!.text}`);
      const radio = radios(v)[i]!;
      expect(radio.contains(bookmark)).toBe(false);
      expect(bookmark.closest('[role="radio"]')).toBeNull();
      expect(radio.parentElement!.contains(bookmark)).toBe(true);
      expect(radio.parentElement!.getAttribute("data-hand-cell")).toBe("");
    });

    await act(async () => void fireEvent.click(bookmarks[1]!));
    expect(v.f.saveCalls).toHaveLength(1);
    expect(v.f.saveCalls[0]!.request).toEqual({ gameId: G, text: view.you.hand[1]!.text, saved: true });
    expect(v.sent()).toEqual([]);
    expect(v.queryByRole("radio", { checked: true })).toBeNull();
    expect(tabs(v)).toEqual([0, -1, -1, -1, -1, -1, -1]);

    await act(async () => radios(v)[0]!.click());
    expect(radios(v)[0]!.getAttribute("aria-checked")).toBe("true");
    await act(async () => void fireEvent.click(bookmarks[2]!));
    expect(radios(v)[0]!.getAttribute("aria-checked")).toBe("true");
    expect(v.sent()).toEqual([]);
    for (const key of [" ", "Enter"]) expect(fireEvent.keyDown(bookmarks[2]!, { key })).toBe(true);
  });
});
