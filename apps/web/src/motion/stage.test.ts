import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { POOL_CARD_PX } from "../table/box";
import { RESULT_SPARKLES } from "../table/resultLayout";
import { playPlan, type Anim, type Box } from "./stage";
import { capPlan, type Motion, type Plan } from "./plan";

// MO13, MO10 (LLD 7 section 7.1a, #163): the stage turns a plan into WAAPI tweens on an injected `animate`, with injected rects
// (happy-dom has no layout; the real browser is the e2e).
type Call = { el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; anim: Anim & { cancelled: boolean } };
let root: HTMLElement;
let layer: HTMLElement;
let calls: Call[];
let boxes: Map<Element, Box>;

const el = (html: string, parent: Element = root): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = html;
  const node = host.firstElementChild as HTMLElement;
  parent.append(node);
  return node;
};
const animate = (target: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Anim => {
  const anim = { cancelled: false, onfinish: null as (() => void) | null, cancel() { this.cancelled = true; } };
  calls.push({ el: target, keyframes, options, anim });
  return anim;
};
const rect = (target: Element): Box => boxes.get(target) ?? { left: 0, top: 0, width: 0, height: 0 };
const deps = (extra: Partial<Parameters<typeof playPlan>[1]> = {}) => ({ root, layer, animate, rect, reduced: false, ...extra });
const deal = (i: number, cardId = `c${i}`): Motion => ({ kind: "deal", cardId, index: i, delay: i * 80, duration: 240, easing: "ease-out" });
const flights = () => [...layer.querySelectorAll("[data-flight]")];

beforeEach(() => {
  document.body.innerHTML = "";
  root = el("<div data-table-scene></div>", document.body);
  layer = el(`<div data-motion-layer aria-hidden="true" class="pointer-events-none"></div>`);
  calls = [];
  boxes = new Map();
  for (let i = 0; i < 3; i++) boxes.set(el(`<button data-card-id="c${i}"></button>`), { left: 20, top: 600 + 100 * i, width: 300, height: 90 });
  boxes.set(el(`<div data-area="green"></div>`), { left: 150, top: 300, width: 80, height: 112 });
  boxes.set(el(`<div data-area="deck"></div>`), { left: 228, top: 160, width: 28, height: 40 });
  boxes.set(el(`<div data-screen-wrap></div>`), { left: 0, top: 0, width: 390, height: 800 });
});
const card = (i: number) => root.querySelector(`[data-card-id="c${i}"]`)!;

describe("stage flights (MO13, MO10)", () => {
  test("one aria-hidden-layer flight per deal; delays are the step offset plus the motion delay", () => {
    const plan: Plan = [
      { step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] },
      { step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] },
      { step: "deal", motions: [deal(0), deal(1), deal(2)] },
    ];
    playPlan(plan, deps());
    expect(flights()).toHaveLength(3);
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.className).toContain("pointer-events-none");
    const dealCalls = calls.filter((c) => (c.el as HTMLElement).dataset["flight"] === "deal");
    expect(dealCalls.map((c) => c.options.delay)).toEqual([650, 730, 810]);
    expect(dealCalls.every((c) => c.options.duration === 240 && c.options.fill === "backwards" && c.options.easing === "cubic-bezier(.2,.7,.2,1)")).toBe(true);
    expect(calls.find((c) => c.el === root.querySelector("[data-screen-wrap]"))!.options.delay).toBe(0);
    expect(layer.querySelectorAll("[data-motion='green-flip']")).toHaveLength(1);
    expect(calls.find((c) => (c.el as HTMLElement).dataset["motion"] === "green-flip")!.options.delay).toBe(250);
  });

  test("MO10 flights start as the 24x36 back centred in the measured deck area (not the green card or hand box), carry no text or seat id, and live outside any seat", () => {
    el(`<li data-seat data-seat-id="p_x"></li>`);
    playPlan([{ step: "deal", motions: [deal(0), deal(2)] }], deps());
    const nodes = flights() as HTMLElement[];
    // Deck box {228, 160, 28x40} centre (242, 180): both backs start at 230, 162 and grow to their own hand cards.
    expect(nodes.map((n) => [n.style.left, n.style.top, n.style.width, n.style.height])).toEqual([["230px", "162px", "24px", "36px"], ["230px", "162px", "24px", "36px"]]);
    for (const n of nodes) {
      expect(n.textContent).toBe("");
      expect(n.querySelector("[data-seat-id], [data-seat]")).toBeNull();
      expect(n.closest("[data-seat]")).toBeNull();
      expect(n.getAttributeNames().filter((a) => /seat|player|owner/.test(a))).toEqual([]);
    }
  });

  test("a card that is missing or has no box gets no flight", () => {
    boxes.set(card(1), { left: 0, top: 0, width: 0, height: 0 });
    // A seat with a real box is never a fallback target.
    boxes.set(el(`<li data-seat data-seat-id="p_x"></li>`), { left: 1, top: 1, width: 50, height: 50 });
    playPlan([{ step: "deal", motions: [deal(0), deal(1), deal(2, "c_gone")] }], deps());
    expect(flights()).toHaveLength(1);
  });

  test("a finished flight removes itself", () => {
    playPlan([{ step: "deal", motions: [deal(0)] }], deps());
    calls[0]!.anim.onfinish!();
    expect(flights()).toHaveLength(0);
  });

  test("finish() cancels every animation and removes every flight and flip, and is safe to repeat", () => {
    const handle = playPlan([
      { step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] },
      { step: "deal", motions: [deal(0), deal(1)] },
    ], deps());
    expect(layer.children).toHaveLength(3);
    handle.finish();
    handle.finish();
    expect(calls.every((c) => c.anim.cancelled)).toBe(true);
    expect(layer.children).toHaveLength(0);
  });

  test("reduced motion calls animate zero times and makes no node", () => {
    const handle = playPlan([{ step: "deal", motions: [deal(0), deal(1)] }, { step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] }], deps({ reduced: true }));
    expect(calls).toHaveLength(0);
    expect(layer.children).toHaveLength(0);
    handle.finish();
  });
});

// #199/#231 (LLD 7 section 7.1a, Transitions Deal; mockup review finding): a deal flight starts as the face-down pool card's
// 24x36 back centred in the measured deck box (above-card fallback when the deck is missing or has no shown box), then grows
// transform-only to cover the measured [data-card-id] hand-card box. Review amendment to Q2: the scaled node is
// borderless/radius-free with the solid bg-card-red fill, so non-uniform end scale cannot distort a border or corner radius.
describe("deal flights start as pool-card backs and grow to hand cards (#199)", () => {
  const DEAL_BACK = { w: 24, h: 36 };
  const DEAL_CLASSES = ["bg-card-red"];
  const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
  type Transform = { dx: number; dy: number; sx: number; sy: number };
  const parseTransform = (value: unknown): Transform | null => {
    const text = typeof value === "string" ? value : "";
    const t = /translate\((-?[\d.eE+-]+)px,\s*(-?[\d.eE+-]+)px\)/.exec(text);
    const s = /scale\((-?[\d.eE+-]+)(?:,\s*(-?[\d.eE+-]+))?\)/.exec(text);
    if (t === null || s === null) return null;
    const [dx, dy, sx, sy] = [Number(t[1]), Number(t[2]), Number(s[1]), s[2] === undefined ? Number(s[1]) : Number(s[2])];
    return [dx, dy, sx, sy].every(Number.isFinite) ? { dx, dy, sx, sy } : null;
  };
  /** Effective visual box of a laid-out node under a keyframe transform (transform-origin is the node's centre). */
  const frameBox = (node: HTMLElement, transform: unknown): Box | null => {
    const tr = parseTransform(transform);
    if (tr === null) return null;
    const [left, top, width, height] = [parseFloat(node.style.left), parseFloat(node.style.top), parseFloat(node.style.width), parseFloat(node.style.height)];
    const [w, h] = [width * tr.sx, height * tr.sy];
    const [cx, cy] = [left + width / 2 + tr.dx, top + height / 2 + tr.dy];
    return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
  };
  const dealNodes = () => [...layer.querySelectorAll<HTMLElement>('[data-flight="deal"]')];
  const dealCalls = () => calls.filter((c) => (c.el as HTMLElement).dataset["flight"] === "deal");
  const dealProblems = (node: HTMLElement, call: Call, deck: Box | null, cardBox: Box): string[] => {
    const problems: string[] = [];
    const [width, height] = [parseFloat(node.style.width), parseFloat(node.style.height)];
    const first = frameBox(node, call.keyframes[0]?.["transform"]);
    const last = frameBox(node, call.keyframes.at(-1)?.["transform"]);
    if (!(near(width, DEAL_BACK.w) && near(height, DEAL_BACK.h))) problems.push(`start box ${width}x${height}`);
    if (!call.keyframes.every((frame) => Object.keys(frame).every((key) => key === "transform"))) problems.push("layout property in keyframes");
    if (first === null) problems.push("first frame transform");
    if (last === null) problems.push("last frame transform");
    for (const token of DEAL_CLASSES) if (!node.classList.contains(token)) problems.push(`class ${token}`);
    for (const token of [...node.classList]) if (/^(border|rounded)(-|$)/.test(token)) problems.push(`border/radius class ${token}`);
    if (node.textContent !== "") problems.push("text");
    if (node.getAttributeNames().some((name) => /seat|player|owner/i.test(name))) problems.push("seat identity");
    if (node.closest("[aria-hidden='true']") !== layer) problems.push("aria-hidden layer");
    if (first !== null) {
      if (first.width > DEAL_BACK.w + 0.01) problems.push(`first-frame width ${first.width}`);
      if (!near(first.width, DEAL_BACK.w, 0.01) || !near(first.height, DEAL_BACK.h, 0.01)) problems.push(`first-frame ${first.width}x${first.height}`);
      if (deck !== null && !(first.left >= deck.left - 0.01 && first.top >= deck.top - 0.01 && first.left + first.width <= deck.left + deck.width + 0.01 && first.top + first.height <= deck.top + deck.height + 0.01)) problems.push("start outside deck");
    }
    if (last !== null) {
      const pairs = [["left", cardBox.left], ["top", cardBox.top], ["width", cardBox.width], ["height", cardBox.height]] as const;
      for (const [key, want] of pairs) if (!near(last[key], want, 0.1)) problems.push(`end ${key}`);
    }
    return problems;
  };

  test("D1.1 full and compact deck boxes: every deal starts as a 24x36 text-free borderless solid-red pool-card back centred in the measured deck box with first-frame width <= 24 px, then grows transform-only to the 390 px hand card", () => {
    const deckEl = root.querySelector("[data-area='deck']")!;
    const handBox = (i: number): Box => ({ left: 0, top: 600 + 100 * i, width: 390, height: 88 });
    for (let i = 0; i < 3; i++) boxes.set(card(i), handBox(i));
    const decks: Box[] = [
      { left: 216, top: 146.4, width: 28, height: 40 },
      { left: 228, top: 160, width: 28, height: 40 },
    ];
    for (const deck of decks) {
      boxes.set(deckEl, deck);
      calls = [];
      layer.innerHTML = "";
      playPlan([{ step: "deal", motions: [deal(0), deal(1), deal(2)] }], deps());
      const nodes = dealNodes();
      const flightCalls = dealCalls();
      expect(nodes).toHaveLength(3);
      expect(flightCalls).toHaveLength(3);
      for (let i = 0; i < 3; i++) {
        expect(dealProblems(nodes[i]!, flightCalls[i]!, deck, handBox(i)), `deck ${deck.width}x${deck.height} deal ${i}`).toEqual([]);
        const start = frameBox(nodes[i]!, flightCalls[i]!.keyframes[0]!["transform"])!;
        expect(start.left + start.width / 2, `deck ${deck.width} deal ${i} centre x`).toBeCloseTo(deck.left + deck.width / 2, 3);
        expect(start.top + start.height / 2, `deck ${deck.width} deal ${i} centre y`).toBeCloseTo(deck.top + deck.height / 2, 3);
        expect(flightCalls[i]!.keyframes[0]!["transform"]).toBe("translate(0px, 0px) scale(1)");
        expect(flightCalls[i]!.keyframes.at(-1)!["transform"]).toContain("scale(");
      }
    }
  });

  test("D1.2 growth is transform-only, a missing/zero deck falls back above the card, and a 358x88 hand card at 390 px is covered", () => {
    const checkFallback = (label: string) => {
      calls = [];
      layer.innerHTML = "";
      playPlan([{ step: "deal", motions: [deal(0)] }], deps());
      const node = dealNodes()[0]!;
      const call = dealCalls()[0]!;
      const cardBox = boxes.get(card(0))!;
      expect(dealProblems(node, call, null, cardBox), `fallback ${label}`).toEqual([]);
      const start = frameBox(node, call.keyframes[0]!["transform"])!;
      expect(start.left + start.width / 2, `fallback ${label} centre x`).toBeCloseTo(cardBox.left + cardBox.width / 2, 3);
      expect(start.top + start.height / 2, `fallback ${label} centre y`).toBeCloseTo(cardBox.top - 80, 3);
      expect(call.keyframes.map((frame) => Object.keys(frame))).toEqual([["transform"], ["transform"]]);
    };
    const deckEl = root.querySelector("[data-area='deck']")!;
    deckEl.remove();
    checkFallback("missing");
    const zeroDeck = el(`<div data-area="deck"></div>`);
    boxes.set(zeroDeck, { left: 0, top: 0, width: 0, height: 0 });
    checkFallback("zero");
    // The realistic 390 px viewport hand card (358x88 inside 16 px gutters) ends covered too.
    const cardBox: Box = { left: 16, top: 600, width: 358, height: 88 };
    boxes.set(card(0), cardBox);
    const realDeck: Box = { left: 228, top: 160, width: 28, height: 40 };
    boxes.set(zeroDeck, realDeck);
    calls = [];
    layer.innerHTML = "";
    playPlan([{ step: "deal", motions: [deal(0)] }], deps());
    expect(dealProblems(dealNodes()[0]!, dealCalls()[0]!, realDeck, cardBox)).toEqual([]);
  });

  test("D1.1 planted controls fail: the old full-hand-box scale(0.4) flight, a bordered/rounded node, missing bg-card-red, a wider start, a layout keyframe and an uncovered end", () => {
    const deck = boxes.get(root.querySelector("[data-area='deck']")!)!;
    const cardBox = boxes.get(card(0))!;
    const placed = (box: Box, className = "absolute bg-card-red") => {
      const node = document.createElement("div");
      node.className = className;
      Object.assign(node.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      layer.append(node);
      return node;
    };
    const callOf = (el2: Element, keyframes: Keyframe[]): Call => {
      const anim = { cancelled: false, onfinish: null as (() => void) | null, cancel() { this.cancelled = true; } };
      return { el: el2, keyframes, options: { duration: 240, delay: 0, fill: "backwards" }, anim };
    };
    const oldNode = placed(cardBox, "absolute rounded-lg border border-card-red-text bg-card-red");
    const oldCall = callOf(oldNode, [{ transform: "translate(-20px, 289px) scale(0.4)" }, { transform: "translate(0px, 0px) scale(1)" }]);
    expect(dealProblems(oldNode, oldCall, deck, cardBox)).toEqual(expect.arrayContaining(["start box 300x90", "border/radius class rounded-lg", "border/radius class border", "first-frame width 120"]));
    const borderedNode = placed({ left: 178, top: 338, width: 24, height: 36 }, "absolute rounded-md border border-card-red-text bg-card-red");
    const borderedCall = callOf(borderedNode, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: "translate(-20px, 289px) scale(12.5, 2.444)" }]);
    expect(dealProblems(borderedNode, borderedCall, deck, cardBox)).toEqual(expect.arrayContaining(["border/radius class rounded-md", "border/radius class border", "border/radius class border-card-red-text"]));
    const noFillNode = placed({ left: 178, top: 338, width: 24, height: 36 }, "absolute");
    const noFillCall = callOf(noFillNode, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: "translate(-20px, 289px) scale(12.5, 2.444)" }]);
    expect(dealProblems(noFillNode, noFillCall, deck, cardBox)).toContain("class bg-card-red");
    const wideNode = placed({ left: 150 + 28, top: 300 + 38, width: 30, height: 36 });
    const wideCall = callOf(wideNode, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: "translate(0px, 0px) scale(10, 2.444)" }]);
    expect(dealProblems(wideNode, wideCall, deck, cardBox)).toEqual(expect.arrayContaining(["start box 30x36", "first-frame width 30"]));
    const layoutNode = placed({ left: 178, top: 338, width: 24, height: 36 });
    const layoutCall = callOf(layoutNode, [{ transform: "translate(0px, 0px) scale(1)", width: "300px" } as Keyframe, { transform: "translate(-20px, 289px) scale(12.5, 2.444)" }]);
    expect(dealProblems(layoutNode, layoutCall, deck, cardBox)).toContain("layout property in keyframes");
    const shortNode = placed({ left: 178, top: 338, width: 24, height: 36 });
    const shortCall = callOf(shortNode, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: "translate(0px, 0px) scale(5, 5)" }]);
    expect(dealProblems(shortNode, shortCall, deck, cardBox)).toEqual(expect.arrayContaining(["end width", "end height"]));
    // #231 planted green-origin control: the old start at the green area's centre {150,300,80x112} (178, 338) fails against the deck box.
    const greenOriginNode = placed({ left: 178, top: 338, width: 24, height: 36 });
    const greenOriginCall = callOf(greenOriginNode, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: "translate(-20px, 289px) scale(12.5, 2.444)" }]);
    expect(dealProblems(greenOriginNode, greenOriginCall, deck, cardBox)).toContain("start outside deck");
  });

  test("D1.5 source guard pins the 24x36 dimensions and solid bg-card-red fill against Pool.tsx CARD and POOL_CARD_PX, rejects border/rounded classes; planted old flight and changed dimensions/classes fail", () => {
    const dealBranch = (source: string): string => {
      const marker = '} else if (m.kind === "deal") {';
      const start = source.indexOf(marker);
      if (start < 0) return "";
      const end = source.indexOf("} else if (", start + marker.length);
      return end < 0 ? "" : source.slice(start + marker.length, end);
    };
    const guardDealSource = (stage: string, pool: string, poolCardPx: number): string[] => {
      const problems: string[] = [];
      const card = /const CARD = "([^"]*)";/.exec(pool)?.[1] ?? "";
      const cardTokens = card.split(/\s+/).filter(Boolean);
      for (const token of ["w-6", "h-9", "rounded-md", "border", "border-card-red-text", "bg-card-red"]) if (!cardTokens.includes(token)) problems.push(`Pool CARD lacks ${token}`);
      // Tailwind spacing at the 16 px root: 1 unit = 4 px; w-6 = 24 px, h-9 = 36 px = POOL_CARD_PX.
      const [poolW, poolH] = [cardTokens.includes("w-6") ? 24 : 0, cardTokens.includes("h-9") ? 36 : 0];
      if (poolCardPx !== 36 || poolH !== poolCardPx) problems.push("POOL_CARD_PX");
      if (poolW !== 24) problems.push("pool card width");
      const back = /const DEAL_BACK = \{ w: (\d+), h: (\d+), className: "([^"]*)" \}/.exec(stage);
      if (back === null) problems.push("no DEAL_BACK");
      else {
        const [, w, h, className = ""] = back;
        if (Number(w) !== poolW) problems.push(`DEAL_BACK width ${w}`);
        if (Number(h) !== poolH) problems.push(`DEAL_BACK height ${h}`);
        const tokens = className.split(/\s+/).filter(Boolean);
        for (const token of tokens) {
          if (!cardTokens.includes(token)) problems.push(`new class ${token}`);
          if (/^(border|rounded)(-|$)/.test(token)) problems.push(`border/radius class ${token}`);
        }
        if (!tokens.includes("bg-card-red")) problems.push("deal back lacks bg-card-red");
        if (tokens.length !== 1 || tokens[0] !== "bg-card-red") problems.push("deal back is solid bg-card-red alone");
      }
      const branch = dealBranch(stage);
      if (branch === "") problems.push("no deal branch");
      else {
        if (!branch.includes("DEAL_BACK.w") || !branch.includes("DEAL_BACK.h")) problems.push("DEAL_BACK dims unused");
        if (!branch.includes("DEAL_BACK.className")) problems.push("DEAL_BACK classes unused");
        if (!branch.includes('flight("flight", "deal"')) problems.push("deal flight node");
        if (!stage.includes("data-area='deck'") || !branch.includes("centre(deckBox)")) problems.push("deal origin deck");
        if (branch.includes("greenBox")) problems.push("deal origin green");
        if (branch.includes("scale(0.4)")) problems.push("old scale(0.4)");
        if (branch.includes("rounded-lg")) problems.push("old rounded-lg");
      }
      return problems;
    };
    const stage = readFileSync(new URL("./stage.ts", import.meta.url), "utf8");
    const pool = readFileSync(new URL("../table/Pool.tsx", import.meta.url), "utf8");
    expect(guardDealSource(stage, pool, POOL_CARD_PX)).toEqual([]);
    const oldBranch = 'const node = flight("flight", "deal", box, "rounded-lg border border-card-red-text bg-card-red"); tween(node, [{ transform: "translate(0px, 0px) scale(0.4)" }, { transform: "translate(0px, 0px) scale(1)" }], offset, m).onfinish = () => node.remove(); ';
    const plantedOld = stage.replace(dealBranch(stage), oldBranch);
    expect(guardDealSource(plantedOld, pool, POOL_CARD_PX)).toEqual(expect.arrayContaining(["DEAL_BACK dims unused", "DEAL_BACK classes unused", "deal origin deck", "old scale(0.4)", "old rounded-lg"]));
    // #231 planted green-origin control: centring the flight on the green area fails the origin guard.
    expect(guardDealSource(stage.replace("centre(deckBox)", "centre(greenBox)"), pool, POOL_CARD_PX)).toEqual(expect.arrayContaining(["deal origin deck", "deal origin green"]));
    expect(guardDealSource(stage.replace("w: 24, h: 36", "w: 30, h: 36"), pool, POOL_CARD_PX)).toContain("DEAL_BACK width 30");
    expect(guardDealSource(stage.replace('className: "bg-card-red"', 'className: "rounded-md border border-card-red-text bg-card-red"'), pool, POOL_CARD_PX)).toEqual(expect.arrayContaining(["border/radius class rounded-md", "border/radius class border", "deal back is solid bg-card-red alone"]));
    expect(guardDealSource(stage.replace('className: "bg-card-red"', 'className: "bg-card-red rounded-lg"'), pool, POOL_CARD_PX)).toEqual(expect.arrayContaining(["new class rounded-lg", "border/radius class rounded-lg", "deal back is solid bg-card-red alone"]));
    expect(guardDealSource(stage.replace('className: "bg-card-red"', 'className: "absolute"'), pool, POOL_CARD_PX)).toEqual(expect.arrayContaining(["new class absolute", "deal back lacks bg-card-red"]));
  });
});

describe("stage in place motions", () => {
  test("a fade animates the screen wrapper's opacity in, and a seat fade the seat's", () => {
    const seat = el(`<li data-seat-id="p_a"></li>`);
    playPlan([{ step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }, { kind: "seatFade", id: "p_a", delay: 0, duration: 250, easing: "ease-out" }] }], deps());
    expect(calls.map((c) => c.el)).toEqual([root.querySelector("[data-screen-wrap]")!, seat]);
    expect(calls.every((c) => c.keyframes[0]!["opacity"] === 0 && c.keyframes[1]!["opacity"] === 1 && c.options.fill === "backwards")).toBe(true);
  });

  test("a glide moves a seat from its previous box to its place, and skips a seat that did not move or has no previous box", () => {
    const a = el(`<li data-seat-id="p_a"></li>`);
    const b = el(`<li data-seat-id="p_b"></li>`);
    el(`<li data-seat-id="p_c"></li>`);
    boxes.set(a, { left: 100, top: 100, width: 90, height: 120 });
    boxes.set(b, { left: 50, top: 60, width: 90, height: 120 });
    const glide = (id: string): Motion => ({ kind: "glide", id, delay: 0, duration: 250, easing: "ease-out" });
    playPlan([{ step: "scene", motions: [glide("p_a"), glide("p_b"), glide("p_c")] }], deps({ before: new Map([["p_a", { left: 160, top: 130, width: 90, height: 120 }], ["p_b", { left: 50, top: 60, width: 90, height: 120 }]]) }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.el).toBe(a);
    expect(calls[0]!.keyframes.map((k) => k["transform"])).toEqual(["translate(60px, 30px)", "translate(0px, 0px)"]);
  });

  test("a meter motion animates the fill's scaleX between the two ratios", () => {
    const seat = el(`<li data-seat-id="p_a"><div data-meter-fill></div></li>`);
    playPlan([{ step: "scene", motions: [{ kind: "meter", id: "p_a", from: 0.2, to: 0.5, delay: 0, duration: 200, easing: "ease-out" }] }], deps());
    expect(calls[0]!.el).toBe(seat.querySelector("[data-meter-fill]")!);
    // React's inline width is already `to`, so the scale is relative to it: from/to -> 1, never from -> to (a double scale).
    expect(calls[0]!.keyframes.map((k) => k["transform"])).toEqual(["scaleX(0.4)", "scaleX(1)"]);
    expect(calls[0]!.keyframes.some((k) => "width" in k)).toBe(false);
  });

  test("a green flip needs the felt's green box; with none it plays nothing", () => {
    root.querySelector("[data-area='green']")!.remove();
    playPlan([{ step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] }], deps());
    expect(calls).toHaveLength(0);
    expect(layer.children).toHaveLength(0);
  });

  // Review 4943634014 (#190): the green flip's decorative overlay matches the rendered mini card's density radii, never the
  // old fixed 26 px pill shape on a 56 px card.
  test("the green flip overlay uses the density card's proportional radius, never the fixed 26 px pill", () => {
    const green = root.querySelector("[data-area='green']")!;
    const cases = [
      { box: { left: 150, top: 300, width: 56, height: 68 }, radii: ["8px", "8px", "4px", "4px"] },
      { box: { left: 150, top: 300, width: 80, height: 112 }, radii: ["11px", "11px", "6px", "6px"] },
    ];
    for (const c of cases) {
      boxes.set(green, c.box);
      playPlan([{ step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] }], deps());
      const node = layer.lastElementChild as HTMLElement;
      expect(node.dataset["motion"]).toBe("green-flip");
      expect([node.style.borderTopLeftRadius, node.style.borderTopRightRadius, node.style.borderBottomLeftRadius, node.style.borderBottomRightRadius]).toEqual(c.radii);
      expect(node.className).toContain("bg-card-green");
      // #231: the flip overlay carries the rendered card's 3 px dark card-edge frame so the end frame matches without a snap.
      const edgeTokens = (el: Element) => ["border-[3px]", "border-card-edge"].filter((name) => !el.classList.contains(name));
      expect(edgeTokens(node)).toEqual([]);
      const planted = document.createElement("div");
      planted.className = "absolute bg-card-green";
      expect(edgeTokens(planted)).toEqual(["border-[3px]", "border-card-edge"]);
      expect(node.className).not.toContain("rounded-t-[26px]");
      expect(node.className).not.toContain("rounded-b-lg");
    }
  });

  // #168 V3/V4: a talk pop tweens the seat's bubble with transform and opacity only; missing target and reduced motion play nothing.
  test("a talk pop animates that seat's bubble with transform and opacity over 200 ms", () => {
    el(`<li data-seat-id="p_a"><span data-talk>Nice</span></li>`);
    const bubble = root.querySelector("[data-talk]")!;
    const motion: Motion = { kind: "talkPop", id: "p_a", delay: 0, duration: 200, easing: "ease-out" };
    playPlan([{ step: "scene", motions: [motion] }], deps());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.el).toBe(bubble);
    expect(calls[0]!.options.duration).toBe(200);
    expect(calls[0]!.options.fill).toBe("backwards");
    for (const frame of calls[0]!.keyframes) {
      for (const key of Object.keys(frame)) expect(["transform", "opacity"]).toContain(key);
    }
    expect(calls[0]!.keyframes.some((frame) => "transform" in frame)).toBe(true);
    expect(calls[0]!.keyframes.some((frame) => "opacity" in frame)).toBe(true);
  });

  test("a talk pop with no bubble target plays nothing, and reduced motion never calls animate", () => {
    playPlan([{ step: "scene", motions: [{ kind: "talkPop", id: "p_gone", delay: 0, duration: 200, easing: "ease-out" }] }], deps());
    expect(calls).toHaveLength(0);
    el(`<li data-seat-id="p_a"><span data-talk>Nice</span></li>`);
    playPlan([{ step: "scene", motions: [{ kind: "talkPop", id: "p_a", delay: 0, duration: 200, easing: "ease-out" }] }], deps({ reduced: true }));
    expect(calls).toHaveLength(0);
  });
});

// A5 (#166; LLD 7 section 7.1a, Motion and Skip): every scripted tween animates only `transform` and `opacity`, never a
// layout property, and every box is read before the first animation is scheduled, so one plan cannot interleave reads and
// writes (layout thrash). Reduced motion draws nothing (above).
describe("stage motion properties and read/write order (A5)", () => {
  function fullScene() {
    const felt = el(`<div data-felt><div data-felt-surface></div></div>`);
    const surface = felt.querySelector("[data-felt-surface]")!;
    const green = el(`<div data-area="green"></div>`);
    const pool = el(`<div data-area="pool"></div>`);
    const card = el(`<button data-card-id="c0"></button>`);
    const poolCard = el(`<div data-pool-card="" data-pool-facedown></div>`, pool);
    const revealCard = el(`<div data-pool-card="c_s0"></div>`, pool);
    const result = el(`<div data-result-card="c_w"></div>`);
    el(`<p data-winner-owner>Winning card by Name2</p>`);
    el(`<div data-result-row="p_a"><span data-score>Score 1</span></div>`);
    const list = el(`<ol data-seat-list></ol>`);
    const a = el(`<li data-seat data-seat-id="p_a"><span data-avatar-fade></span><span data-outline></span><span data-score></span></li>`);
    const b = el(`<li data-seat data-seat-id="p_b"><span data-avatar-fade></span><div data-meter-fill></div></li>`);
    const c = el(`<li data-seat data-seat-id="p_c"><span data-avatar-fade></span></li>`);
    const gone = el(`<li data-seat data-seat-id="p_d" data-departed><span data-avatar-fade></span></li>`);
    const boxesIn: Array<[Element, Box]> = [
      [felt, { left: 10, top: 10, width: 300, height: 300 }],
      [surface, { left: 10, top: 10, width: 300, height: 300 }],
      [green, { left: 150, top: 100, width: 80, height: 112 }],
      [pool, { left: 140, top: 300, width: 120, height: 60 }],
      [card, { left: 20, top: 600, width: 300, height: 90 }],
      [poolCard, { left: 160, top: 320, width: 24, height: 34 }],
      [revealCard, { left: 200, top: 320, width: 24, height: 34 }],
      [result, { left: 0, top: 0, width: 300, height: 90 }],
      [list, { left: 0, top: 0, width: 390, height: 390 }],
      [a, { left: 20, top: 500, width: 90, height: 120 }],
      [b, { left: 200, top: 500, width: 90, height: 120 }],
      [c, { left: 300, top: 500, width: 90, height: 120 }],
    ];
    for (const [node, box] of boxesIn) boxes.set(node, box);
    return { a, b, c, felt, surface, gone };
  }
  const t = { delay: 0, duration: 200, easing: "ease-out" } as const;
  const fullPlan = (): Plan => [
    { step: "departure", motions: [{ kind: "departFade", id: "p_c", ...t }, { kind: "dissolve", ...t }] },
    { step: "scene", motions: [{ kind: "fade", ...t }, { kind: "seatFade", id: "p_b", ...t }, { kind: "dim", on: true, ...t }, { kind: "glide", id: "p_a", ...t }, { kind: "meter", id: "p_b", from: 0.2, to: 0.5, ...t }] },
    { step: "result", motions: [{ kind: "winnerLift", submissionId: "c_w", ...t }, { kind: "winnerOwner", ...t }, { kind: "winnerBurst", submissionId: "c_w", ...t }, { kind: "scoreTick", id: "p_a", ...t }] },
    { step: "green", motions: [{ kind: "greenFlip", ...t }] },
    { step: "deal", motions: [deal(0)] },
    { step: "pool", motions: [{ kind: "poolArrive", id: "p_a", index: 0, ...t }] },
    { step: "reveal", motions: [{ kind: "revealFlip", submissionId: "c_s0", index: 0, ...t }] },
  ];

  test("every keyframe of a full plan names only transform and opacity", () => {
    fullScene();
    playPlan(fullPlan(), deps());
    expect(calls.length).toBeGreaterThan(8);
    for (const call of calls) {
      for (const frame of call.keyframes) expect(Object.keys(frame).filter((k) => k !== "offset" && k !== "easing")).toEqual(Object.keys(frame).filter((k) => k === "transform" || k === "opacity"));
    }
  });

  test("every box is read before the first animation is scheduled", () => {
    const { a } = fullScene();
    const log: string[] = [];
    const reading = (el2: Element): Box => {
      log.push("rect");
      return boxes.get(el2) ?? { left: 0, top: 0, width: 0, height: 0 };
    };
    const writing = (el2: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Anim => {
      log.push("animate");
      return animate(el2, keyframes, options);
    };
    const plan: Plan = [
      { step: "scene", motions: [{ kind: "glide", id: "p_a", ...t }, { kind: "fade", ...t }] },
      { step: "green", motions: [{ kind: "greenFlip", ...t }] },
      { step: "deal", motions: [deal(0)] },
      { step: "pool", motions: [{ kind: "poolArrive", id: "p_a", index: 0, ...t }] },
      { step: "reveal", motions: [{ kind: "revealFlip", submissionId: "c_s0", index: 0, ...t }] },
      { step: "result", motions: [{ kind: "scoreTick", id: "p_a", ...t }, { kind: "winnerBurst", submissionId: "c_w", ...t }] },
    ];
    boxes.set(a, { left: 20, top: 500, width: 90, height: 120 });
    playPlan(plan, { ...deps(), rect: reading, animate: writing, before: new Map([["p_a", { left: 40, top: 500, width: 90, height: 120 }]]) });
    expect(log.filter((x) => x === "rect").length).toBeGreaterThan(2);
    expect(log.indexOf("animate")).toBeGreaterThan(log.lastIndexOf("rect"));
  });

  test("a pause dims the felt surface, every present avatar and every played outline, and never the seat list or a departure", () => {
    const { a, b, c, felt, surface, gone } = fullScene();
    playPlan([{ step: "scene", motions: [{ kind: "dim", on: true, ...t }] }], deps());
    const targets = calls.map((call) => call.el);
    for (const el2 of [surface, a.querySelector("[data-avatar-fade]"), b.querySelector("[data-avatar-fade]"), c.querySelector("[data-avatar-fade]"), a.querySelector("[data-outline]")]) expect(targets).toContain(el2!);
    // The felt wrapper holds the green card and the text-free pool shapes (#197): it is not a dim target. A departing avatar owns its own
    // committed fade, so the dim skips it rather than suppressing the departure tween.
    expect(targets).not.toContain(felt);
    expect(targets).not.toContain(gone.querySelector("[data-avatar-fade]"));
    expect(targets).not.toContain(root.querySelector("[data-seat-list]"));
    expect(calls.every((call) => call.keyframes.every((frame) => Object.keys(frame).every((k) => k === "opacity")))).toBe(true);
  });
});

// #192 (R2, V4): the FINISHED result scene decorates the in-scene presentation: the winner lift, owner naming, pixel
// burst and result-row score tick, all transform/opacity only, burst nodes decorative and empty, removed on finish, and
// nothing at all under reduced motion (the final-frame DOM text stays).
describe("result scene motion (V4, R2)", () => {
  const owner = () => root.querySelector("[data-winner-owner]")!;
  const resultCard = () => root.querySelector("[data-result-card='c_w']")!;
  const burstNodes = () => [...layer.querySelectorAll<HTMLElement>("[data-motion='winner-burst']")];
  beforeEach(() => {
    root.setAttribute("data-base", "over");
    el(`<div data-result-scene data-phase="finished"></div>`);
    el(`<p data-winner-owner>Winning card by Name2</p>`);
    el(`<div data-result-card="c_w"><span>Winning 2</span></div>`);
    el(`<div data-result-row="p_a"><span data-score>Score 1</span></div>`);
    boxes.set(resultCard(), { left: 40, top: 20, width: 200, height: 90 });
  });

  test("owner naming rises and fades in the 250 ms slot on ResultScene or the felt caption, transform and opacity only; missing target skips it", () => {
    playPlan([{ step: "result", motions: [{ kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" }] }], deps());
    const call = calls.find((c) => c.el === owner())!;
    expect(call).toBeDefined();
    expect(call.options.delay).toBe(250);
    expect(call.options.duration).toBe(250);
    expect(call.options.fill).toBe("backwards");
    for (const frame of call.keyframes) for (const key of Object.keys(frame)) expect(["transform", "opacity"]).toContain(key);
    expect(call.keyframes.some((frame) => "transform" in frame)).toBe(true);
    expect(call.keyframes.some((frame) => "opacity" in frame)).toBe(true);
    calls.length = 0;
    owner().remove();
    playPlan([{ step: "result", motions: [{ kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" }] }], deps());
    expect(calls).toHaveLength(0);
    // #226: the live felt result names its owner with [data-result-owner]; winnerOwner targets that hook too.
    const alive = el(`<span data-result-owner>Kit played this</span>`);
    playPlan([{ step: "result", motions: [{ kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" }] }], deps());
    const feltCall = calls.find((c) => c.el === alive)!;
    expect(feltCall).toBeDefined();
    expect(feltCall.options.delay).toBe(250);
    expect(feltCall.keyframes.some((frame) => "transform" in frame) && feltCall.keyframes.some((frame) => "opacity" in frame)).toBe(true);
  });

  test("the pixel burst draws 7 coloured 6 px sparkles around the measured result card, never named after a seat or card, and removes them on finish/end", () => {
    const handle = playPlan([{ step: "result", motions: [{ kind: "winnerBurst", submissionId: "c_w", delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    const nodes = burstNodes();
    const COLOURS = ["bg-result-gold", "bg-card-red", "bg-card-green", "bg-sparkle-blue"];
    const burstProblems = (list: HTMLElement[]): string[] => {
      const problems: string[] = [];
      if (list.length !== 7) problems.push(`count:${list.length}`);
      const seen = new Set<string>();
      for (const node of list) {
        if (node.textContent !== "") problems.push("text");
        if (node.closest("[aria-hidden='true']") !== layer) problems.push("aria");
        if (node.getAttribute("data-motion") !== "winner-burst") problems.push("hook");
        if (node.getAttributeNames().filter((a) => /seat|player|owner|submission|card/i.test(a)).length > 0) problems.push("leak");
        if (node.getAttributeNames().some((a) => !["class", "data-motion", "style"].includes(a))) problems.push("extra-attr");
        const classes = node.className.split(/\s+/);
        const colour = COLOURS.filter((c) => classes.includes(c));
        if (colour.length !== 1) problems.push(`colour:${colour.join(",")}`);
        else seen.add(colour[0]!);
        if (parseFloat(node.style.width) !== 6 || parseFloat(node.style.height) !== 6) problems.push("size");
        const box = { left: parseFloat(node.style.left), top: parseFloat(node.style.top) };
        if (!Number.isFinite(box.left) || !Number.isFinite(box.top)) problems.push("pos");
        if (box.left + 6 <= 0) problems.push("off");
      }
      for (const c of COLOURS) if (!seen.has(c)) problems.push(`missing:${c}`);
      return problems;
    };
    expect(burstProblems(nodes)).toEqual([]);
    const cardBox = { left: 40, top: 20, width: 200, height: 90 };
    expect(nodes, "burst node order follows the shared sparkle table").toHaveLength(RESULT_SPARKLES.length);
    for (const [i, node] of nodes.entries()) {
      const [leftPct, topPct] = [RESULT_SPARKLES[i]!.leftPct, RESULT_SPARKLES[i]!.topPct];
      expect(parseFloat(node.style.left) + 3, `sparkle ${i} x from card box`).toBeCloseTo(cardBox.left + (leftPct / 100) * cardBox.width, 5);
      expect(parseFloat(node.style.top) + 3, `sparkle ${i} y from card box`).toBeCloseTo(cardBox.top + (topPct / 100) * cardBox.height, 5);
    }
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    for (const node of nodes) {
      const call = calls.find((c) => c.el === node)!;
      expect(call.options.duration).toBe(300);
      expect(call.options.fill).toBe("backwards");
      for (const frame of call.keyframes) for (const key of Object.keys(frame)) expect(["transform", "opacity"]).toContain(key);
    }
    // One node removes itself when its animation ends; finish() cancels every animation and removes the rest, safely repeated.
    calls.find((c) => c.el === nodes[0])!.anim.onfinish!();
    expect(burstNodes()).toHaveLength(nodes.length - 1);
    handle.finish();
    handle.finish();
    expect(burstNodes()).toHaveLength(0);
    expect(calls.every((c) => c.anim.cancelled)).toBe(true);
    // Planted control: the old grey 4x4 burst fails the same helper.
    const planted = nodes[0]!.cloneNode(true) as HTMLElement;
    planted.className = "absolute rounded-[1px] bg-fg";
    planted.style.width = "4px";
    planted.style.height = "4px";
    planted.setAttribute("data-motion", "winner-burst");
    layer.append(planted);
    expect(burstProblems([planted])).toEqual(expect.arrayContaining(["count:1", "colour:", "size"]));
    planted.remove();
  });

  test("a burst on a missing or zero-box result card draws nothing", () => {
    playPlan([{ step: "result", motions: [{ kind: "winnerBurst", submissionId: "c_gone", delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    expect(burstNodes()).toHaveLength(0);
    boxes.set(resultCard(), { left: 0, top: 0, width: 0, height: 0 });
    playPlan([{ step: "result", motions: [{ kind: "winnerBurst", submissionId: "c_w", delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    expect(burstNodes()).toHaveLength(0);
  });

  test("score tick pops the result row's score on the over base (no seat present), and reduced motion does nothing", () => {
    playPlan([{ step: "result", motions: [{ kind: "scoreTick", id: "p_a", delay: 500, duration: 250, easing: "ease-out" }] }], deps());
    const tick = calls.find((c) => c.el === root.querySelector("[data-result-row='p_a'] [data-score]"))!;
    expect(tick).toBeDefined();
    expect(tick.keyframes.map((k) => k["transform"])).toEqual(["scale(1)", "scale(1.2)", "scale(1)"]);
    expect(tick.options.delay).toBe(500);
    const before = calls.length;
    playPlan([{ step: "result", motions: [
      { kind: "winnerLift", submissionId: "c_w", delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: "c_w", delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: "p_a", delay: 500, duration: 250, easing: "ease-out" },
    ] }], deps({ reduced: true }));
    expect(calls).toHaveLength(before);
    expect(burstNodes()).toHaveLength(0);
    // The final-frame DOM still carries the owner and card text.
    expect(owner().textContent).toBe("Winning card by Name2");
    expect(resultCard().textContent).toBe("Winning 2");
  });
});

describe("stage plays, reveal and result", () => {
  const seat = (id: string, box: Box) => {
    const node = el(`<li data-seat data-seat-id="${id}"><div data-avatar-fade></div><div><span data-score>Score 3</span></div></li>`);
    boxes.set(node, box);
    return node;
  };
  const pool = (id: string, box: Box) => {
    const node = el(`<div data-pool-card="${id}"${id === "" ? " data-pool-facedown" : ""}></div>`, root.querySelector("[data-area='pool']") ?? el(`<div data-area="pool"></div>`));
    boxes.set(node, box);
    return node;
  };
  const poolArea = () => boxes.set(root.querySelector("[data-area='pool']") ?? el(`<div data-area="pool"></div>`), { left: 150, top: 320, width: 100, height: 60 });

  test("a seat-to-pool flight is drawn over the pool card, from the seat's centre, with no seat attribute and no text", () => {
    const s = seat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    pool("", { left: 160, top: 320, width: 24, height: 34 });
    const motion: Motion = { kind: "poolArrive", id: "p_a", index: 0, delay: 60, duration: 300, easing: "ease-out" };
    playPlan([{ step: "pool", motions: [motion] }], deps());
    const node = layer.querySelector<HTMLElement>("[data-flight='pool']")!;
    expect(node).not.toBeNull();
    expect([node.style.left, node.style.top, node.style.width, node.style.height]).toEqual(["160px", "320px", "24px", "34px"]);
    expect(node.textContent).toBe("");
    expect(node.getAttributeNames().filter((a) => /seat|player|owner/.test(a))).toEqual([]);
    expect(node.closest("[data-seat]")).toBeNull();
    expect(node).not.toBe(s);
    const call = calls.find((c) => c.el === node)!;
    expect(call.options.delay).toBe(60);
    expect(call.options.duration).toBe(300);
    // From the seat's centre (65, 660) to the card's centre (172, 337): the first keyframe is that offset.
    expect(call.keyframes[0]!["transform"]).toContain("translate(-107px, 323px)");
    call.anim.onfinish!();
    expect(layer.querySelectorAll("[data-flight='pool']")).toHaveLength(0);
  });

  test("a card or seat with no box gets no flight", () => {
    playPlan([{ step: "pool", motions: [{ kind: "poolArrive", id: "p_gone", index: 0, delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    expect(layer.children).toHaveLength(0);
  });

  // Review 4908998307: a face-up reveal card at the arrival slot must never receive a seat flight (WC5); the pool rebuild
  // replaces the face-down cards, so a flight over one would pair a seat with a card before pickWinner.
  test("a pool arrival ignores a face-up card at that slot, so a race cannot pair a seat with a revealed card", () => {
    seat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    pool("c_s0", { left: 160, top: 320, width: 24, height: 34 });
    playPlan([{ step: "pool", motions: [{ kind: "poolArrive", id: "p_a", index: 0, delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    expect(layer.children).toHaveLength(0);
  });

  // #253: the viewer's own play is an ordinary face-down back at its submittedBy slot, so a pool arrival targets it like any
  // other back; no special own face-up slot exists and the face-up skip above remains the only skip.
  test("#253 a pool arrival treats the viewer's own submittedBy slot as an ordinary back and targets it like any other face-down slot", () => {
    const seatA = seat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    const seatC = seat("p_c", { left: 220, top: 600, width: 90, height: 120 });
    const back0 = pool("", { left: 100, top: 320, width: 24, height: 36 });
    const back1 = pool("", { left: 130, top: 320, width: 24, height: 36 });
    const back2 = pool("", { left: 160, top: 320, width: 24, height: 36 });
    const motions: Motion[] = [
      { kind: "poolArrive", id: "p_c", index: 2, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "poolArrive", id: "p_a", index: 0, delay: 60, duration: 300, easing: "ease-out" },
      { kind: "poolArrive", id: "p_c", index: 1, delay: 120, duration: 300, easing: "ease-out" },
    ];
    playPlan([{ step: "pool", motions }], deps());
    const flights = layer.querySelectorAll<HTMLElement>("[data-flight='pool']");
    expect(flights).toHaveLength(3);
    expect([...flights].map((f) => [f.style.left, f.style.top])).toEqual([["160px", "320px"], ["100px", "320px"], ["130px", "320px"]]);
    expect(seatA).not.toBe(seatC);
    expect(back1).not.toBe(back0);
    expect(back1).not.toBe(back2);
    // Planted face-up control: a reveal card at the queried slot is still skipped, never drawn over.
    for (const child of [...root.children]) if (child !== layer) child.remove();
    layer.innerHTML = "";
    const onlyPool = el(`<div data-area="pool"></div>`);
    const revealCard = el(`<div data-pool-card="c_s0"></div>`, onlyPool);
    boxes.set(revealCard, { left: 130, top: 320, width: 24, height: 36 });
    seat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    playPlan([{ step: "pool", motions: [{ kind: "poolArrive", id: "p_a", index: 0, delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    expect(layer.querySelectorAll("[data-flight='pool']")).toHaveLength(0);
  });

  test("a reveal flip is drawn over the pool card keyed by its submission id, never by its index, 300 ms ease-in-out", () => {
    pool("c_s9", { left: 40, top: 330, width: 24, height: 34 });
    pool("c_s0", { left: 120, top: 330, width: 24, height: 34 });
    playPlan([{ step: "reveal", motions: [{ kind: "revealFlip", submissionId: "c_s0", index: 0, delay: 120, duration: 300, easing: "ease-in-out" }] }], deps());
    const node = layer.querySelector<HTMLElement>("[data-motion='reveal-flip']")!;
    expect([node.style.left, node.style.top]).toEqual(["120px", "330px"]);
    const call = calls.find((c) => c.el === node)!;
    expect(call.options.easing).toBe("ease-in-out");
    expect(call.options.delay).toBe(120);
    expect(String(call.keyframes[0]!["transform"])).toContain("rotateY(90deg)");
    call.anim.onfinish!();
    expect(layer.children).toHaveLength(0);
  });

  test("a winner lift tweens the result card up into place; a score tick pops the rising seat's score only", () => {
    const result = el(`<div data-result-card="c_w"></div>`, root);
    const rising = seat("p_a", { left: 0, top: 0, width: 90, height: 120 });
    const falling = seat("p_b", { left: 0, top: 0, width: 90, height: 120 });
    playPlan([{ step: "result", motions: [
      { kind: "winnerLift", submissionId: "c_w", delay: 0, duration: 500, easing: "ease-out" },
      { kind: "scoreTick", id: "p_a", delay: 500, duration: 250, easing: "ease-out" },
    ] }], deps());
    const lift = calls.find((c) => c.el === result)!;
    expect(lift.options.duration).toBe(500);
    expect(String(lift.keyframes[0]!["transform"])).toContain("translateY(28px)");
    const tick = calls.filter((c) => c.el === rising.querySelector("[data-score]") || c.el === falling.querySelector("[data-score]"));
    expect(tick.map((c) => c.el)).toEqual([rising.querySelector("[data-score]")!]);
    expect(tick[0]!.keyframes.map((k) => k["transform"])).toEqual(["scale(1)", "scale(1.2)", "scale(1)"]);
    expect(tick[0]!.options.delay).toBe(500);
    expect(tick[0]!.options.duration).toBe(250);
  });

  test("winnerLift composes the card's inline tilt/lift into both keyframes so it rises tilted and never snaps; a plain card lifts 28 px", () => {
    const framed = el(`<div data-result-card="c_framed" style="transform: translateY(-2px) rotate(-3deg)"></div>`, root);
    playPlan([{ step: "result", motions: [{ kind: "winnerLift", submissionId: "c_framed", delay: 0, duration: 500, easing: "ease-out" }] }], deps());
    const call = calls.find((c) => c.el === framed)!;
    expect(call.keyframes.map((k) => k["transform"])).toEqual([
      "translateY(26px) rotate(-3deg) scale(0.92)",
      "translateY(-2px) rotate(-3deg) scale(1)",
    ]);
    expect(String(call.keyframes.at(-1)!["transform"])).toContain(framed.style.transform);
    calls.length = 0;
    const compact = el(`<div data-result-card="c_compact" style="transform: translateY(-4px) rotate(-3deg)"></div>`, root);
    playPlan([{ step: "result", motions: [{ kind: "winnerLift", submissionId: "c_compact", delay: 0, duration: 500, easing: "ease-out" }] }], deps());
    expect(calls.find((c) => c.el === compact)!.keyframes.map((k) => k["transform"])).toEqual([
      "translateY(24px) rotate(-3deg) scale(0.92)",
      "translateY(-4px) rotate(-3deg) scale(1)",
    ]);
    calls.length = 0;
    const plain = el(`<div data-result-card="c_plain"></div>`, root);
    playPlan([{ step: "result", motions: [{ kind: "winnerLift", submissionId: "c_plain", delay: 0, duration: 500, easing: "ease-out" }] }], deps());
    expect(calls.find((c) => c.el === plain)!.keyframes.map((k) => k["transform"])).toEqual([
      "translateY(28px) rotate(0deg) scale(0.92)",
      "translateY(0px) rotate(0deg) scale(1)",
    ]);
  });

  test("a departure fades the avatar's opacity into the committed grey and a withdrawn card dissolves in the pool, never toward a seat", () => {
    const gone = seat("p_c", { left: 0, top: 0, width: 90, height: 120 });
    poolArea();
    playPlan([{ step: "departure", motions: [
      { kind: "departFade", id: "p_c", delay: 0, duration: 250, easing: "ease-out" },
      { kind: "dissolve", delay: 0, duration: 250, easing: "ease-out" },
    ] }], deps());
    const fade = calls.find((c) => c.el === gone.querySelector("[data-avatar-fade]"))!;
    expect(fade.keyframes).toEqual([{ opacity: 1 }, { opacity: 0.6 }]);
    const node = layer.querySelector<HTMLElement>("[data-motion='dissolve']")!;
    expect([node.style.left, node.style.top]).toEqual(["150px", "320px"]);
    expect(node.getAttributeNames().filter((a) => /seat|player|owner/.test(a))).toEqual([]);
    expect(String(calls.find((c) => c.el === node)!.keyframes[0]!["transform"] ?? "")).toBe("");
    expect(layer.children).toHaveLength(1);
  });
});

// V5, S3 (#181; LLD 7 section 7.1a): the avatar's toss pose is a CSS class added by the lazy stage in the existing
// poolArrive path, on the same absolute delay and duration as the single face-down flight; never a second WAAPI flight or
// a scripted animation targeting [data-avatar]; no toss when the flight is skipped. #277 review: the stage also exposes the
// toss as `data-loop="toss"` while the flight runs and restores the avatar's prior data-loop (or removes it if absent).
describe("avatar toss coordinated with pool arrival (#181)", () => {
  const avatarSeat = (id: string, box: Box, loop: string | null = "idle") => {
    const loopAttr = loop === null ? "" : ` data-loop="${loop}"`;
    const node = el(`<li data-seat data-seat-id="${id}"><span data-avatar-fade><span data-avatar="cat"${loopAttr} class="avatar-tile avatar-idle"></span></span></li>`);
    boxes.set(node, box);
    return node;
  };
  const poolCard = (box: Box, faceDown = true) => {
    if (root.querySelector("[data-area='pool']") === null) el(`<div data-area="pool"></div>`);
    const poolArea = root.querySelector("[data-area='pool']")!;
    boxes.set(poolArea, { left: 150, top: 320, width: 100, height: 60 });
    const node = el(`<div data-pool-card=""${faceDown ? " data-pool-facedown" : ""}></div>`, poolArea);
    boxes.set(node, box);
    return node;
  };
  const arrive = (delay = 60, duration = 300): Motion => ({ kind: "poolArrive", id: "p_a", index: 0, delay, duration, easing: "ease-out" });

  test("adds avatar-toss and data-loop=toss to the origin seat's tile with the flight's absolute delay and duration, one flight, no WAAPI target on the avatar", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const plan: Plan = [
      { step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] },
      { step: "pool", motions: [arrive(60, 300)] },
    ];
    playPlan(plan, deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(true);
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    expect(avatar.style.getPropertyValue("--avatar-toss-delay")).toBe("310ms");
    expect(avatar.style.getPropertyValue("--avatar-toss-duration")).toBe("300ms");
    expect(calls.some((c) => c.el === avatar || (c.el instanceof Element && c.el.closest("[data-avatar]") !== null))).toBe(false);
    expect(layer.querySelectorAll("[data-flight='pool']")).toHaveLength(1);
    expect(layer.querySelectorAll("[data-flight],[data-motion]")).toHaveLength(1);
    const node = layer.querySelector<HTMLElement>("[data-flight='pool']")!;
    expect(node.textContent).toBe("");
    expect(node.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a))).toEqual([]);
    expect([...avatar.classList].filter((c) => /p_|Name|seat|player|owner|slot/i.test(c))).toEqual([]);
    calls.find((c) => c.el === node)!.anim.onfinish!();
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    expect(layer.querySelectorAll("[data-flight='pool']")).toHaveLength(0);
  });

  test("finish() removes the toss class and restores data-loop with the flight and is safe to repeat", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const handle = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(true);
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    handle.finish();
    handle.finish();
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    expect(layer.children).toHaveLength(0);
  });

  test("finish() leaves a newer React-owned data-loop untouched and drops the stale prior", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 }, "idle");
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const first = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    avatar.setAttribute("data-loop", "writing");
    first.finish();
    expect(avatar.getAttribute("data-loop")).toBe("writing");
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    const second = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    calls.filter((c) => c.el === layer.querySelector("[data-flight='pool']")).at(-1)!.anim.onfinish!();
    expect(avatar.getAttribute("data-loop")).toBe("writing");
  });

  test("onfinish leaves a newer React-owned data-loop untouched", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 }, "idle");
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    avatar.setAttribute("data-loop", "still");
    calls.find((c) => c.el === layer.querySelector("[data-flight='pool']"))!.anim.onfinish!();
    expect(avatar.getAttribute("data-loop")).toBe("still");
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
  });

  test("restores the prior data-loop value on done and finish, and clears the attribute when the avatar had none", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 }, "writing");
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const first = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    calls.find((c) => c.el === layer.querySelector("[data-flight='pool']"))!.anim.onfinish!();
    expect(avatar.getAttribute("data-loop")).toBe("writing");
    first.finish();
    const second = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    second.finish();
    expect(avatar.getAttribute("data-loop")).toBe("writing");
    avatar.removeAttribute("data-loop");
    const third = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.getAttribute("data-loop")).toBe("toss");
    third.finish();
    expect(avatar.hasAttribute("data-loop")).toBe(false);
  });

  test("no toss when the flight is skipped: missing card, face-up card, missing box, reduced motion or no arrival motion", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    // Missing card.
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    // Face-up card at the arrival slot (a race must pair no seat with a reveal card).
    root.querySelector("[data-area='pool']")?.remove();
    poolCard({ left: 160, top: 320, width: 24, height: 34 }, false);
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    // Missing box.
    root.querySelector("[data-area='pool']")?.remove();
    const card = poolCard({ left: 160, top: 320, width: 24, height: 34 });
    boxes.delete(card);
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    // Reduced motion.
    boxes.set(card, { left: 160, top: 320, width: 24, height: 34 });
    playPlan([{ step: "pool", motions: [arrive()] }], deps({ reduced: true }));
    expect(calls).toHaveLength(0);
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
    // No arrival motion (a coalesced view plans no poolArrive): a fade-only plan never touches the avatar.
    playPlan([{ step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] }], deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(avatar.getAttribute("data-loop")).toBe("idle");
  });
});

// #226 supersedes #211's motion-layer +1/highlight: scoreTick keeps only the score scale tween (the felt Seat draws the one decorative +1 bubble).
describe("score tick scale only (#226 supersedes #211)", () => {
  const tick: Motion = { kind: "scoreTick", id: "p_a", delay: 500, duration: 250, easing: "ease-out" };
  const SCORE_BOX: Box = { left: 40, top: 700, width: 30, height: 14 };
  const liveSeat = (id: string, box: Box | null) => {
    const seat = el(`<li data-seat data-seat-id="${id}"><span data-score>Score 3</span></li>`);
    const score = seat.querySelector("[data-score]")!;
    if (box !== null) boxes.set(score, box);
    return { seat, score };
  };
  const markers = () => [...layer.querySelectorAll<HTMLElement>("[data-motion='score-plus'], [data-motion='score-glow']")];
  const play = (plan: Plan = [{ step: "result", motions: [tick] }], extra: Partial<Parameters<typeof playPlan>[1]> = {}) => playPlan(plan, deps(extra));

  test("a scoreTick scales the live seat's score and draws no +1 or glow node on the motion layer", () => {
    const { score } = liveSeat("p_a", SCORE_BOX);
    play();
    const call = calls.find((c) => c.el === score)!;
    expect(call).toBeDefined();
    expect(call.keyframes.map((k) => k["transform"])).toEqual(["scale(1)", "scale(1.2)", "scale(1)"]);
    expect(call.options.delay).toBe(500);
    expect(call.options.duration).toBe(250);
    expect(layer.children).toHaveLength(0);
    expect(markers()).toHaveLength(0);
  });

  test("only the ticked seat is scaled, with no marker for either seat; reduced motion never calls animate", () => {
    const a = liveSeat("p_a", SCORE_BOX);
    const b = liveSeat("p_b", { left: 140, top: 700, width: 30, height: 14 });
    play();
    expect(calls.map((c) => c.el)).toEqual([a.score]);
    expect(calls.some((c) => c.el === b.score)).toBe(false);
    expect(markers()).toHaveLength(0);
    const before = calls.length;
    const handle = play(undefined, { reduced: true });
    expect(calls).toHaveLength(before);
    expect(markers()).toHaveLength(0);
    handle.finish();
  });

  test("the motion layer stays empty after finish, and scoreTick schedules only the score scale tween", () => {
    const { score } = liveSeat("p_a", SCORE_BOX);
    const handle = play([{ step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] }, { step: "result", motions: [tick] }]);
    expect(calls.map((c) => c.el)).toEqual([root.querySelector("[data-screen-wrap]")!, score]);
    expect(layer.children).toHaveLength(0);
    handle.finish();
    expect(layer.children).toHaveLength(0);
  });

  test("an over result row keeps the scale tick and gets no marker; a capped plan rescales the tick", () => {
    const row = el(`<div data-result-row="p_row"><span data-score>Score 1</span></div>`);
    boxes.set(row.querySelector("[data-score]")!, SCORE_BOX);
    play([{ step: "result", motions: [{ ...tick, id: "p_row" }] }]);
    expect(calls.find((c) => c.el === row.querySelector("[data-score]"))).toBeDefined();
    expect(layer.children).toHaveLength(0);
    const { score } = liveSeat("p_a", SCORE_BOX);
    const raw: Plan = [
      { step: "scene", motions: [{ kind: "fade", delay: 0, duration: 800, easing: "ease-out" }] },
      { step: "result", motions: [{ ...tick, delay: 900, duration: 600 }] },
      { step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 900, easing: "ease-in-out" }] },
    ];
    const capped = capPlan(raw);
    expect(capped).not.toEqual(raw);
    play(capped);
    const scoreTween = calls.find((c) => c.el === score)!;
    expect([scoreTween.options.delay, scoreTween.options.duration]).toEqual([(800 + 900) * (1800 / 3200), 600 * (1800 / 3200)]);
  });
});
