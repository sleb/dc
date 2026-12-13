import { beforeEach, describe, expect, test } from "bun:test";
import { playPlan, type Anim, type Box } from "./stage";
import type { Motion, Plan } from "./plan";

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
    expect(dealCalls.every((c) => c.options.duration === 240 && c.options.fill === "backwards")).toBe(true);
    expect(calls.find((c) => c.el === root.querySelector("[data-screen-wrap]"))!.options.delay).toBe(0);
    expect(layer.querySelectorAll("[data-motion='green-flip']")).toHaveLength(1);
    expect(calls.find((c) => (c.el as HTMLElement).dataset["motion"] === "green-flip")!.options.delay).toBe(250);
  });

  test("MO10 flights sit on the viewer's card boxes, carry no text or seat id, and live outside any seat", () => {
    el(`<li data-seat data-seat-id="p_x"></li>`);
    playPlan([{ step: "deal", motions: [deal(0), deal(2)] }], deps());
    const nodes = flights() as HTMLElement[];
    expect(nodes.map((n) => [n.style.left, n.style.top, n.style.width, n.style.height])).toEqual([["20px", "600px", "300px", "90px"], ["20px", "800px", "300px", "90px"]]);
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

  test("a meter motion animates the fill's width between the two ratios", () => {
    const seat = el(`<li data-seat-id="p_a"><div data-meter-fill></div></li>`);
    playPlan([{ step: "scene", motions: [{ kind: "meter", id: "p_a", from: 0.2, to: 0.5, delay: 0, duration: 200, easing: "ease-out" }] }], deps());
    expect(calls[0]!.el).toBe(seat.querySelector("[data-meter-fill]")!);
    expect(calls[0]!.keyframes.map((k) => k["width"])).toEqual(["20%", "50%"]);
  });

  test("a green flip needs the felt's green box; with none it plays nothing", () => {
    root.querySelector("[data-area='green']")!.remove();
    playPlan([{ step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] }], deps());
    expect(calls).toHaveLength(0);
    expect(layer.children).toHaveLength(0);
  });
});
