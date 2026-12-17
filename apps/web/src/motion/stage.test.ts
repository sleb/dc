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

  test("owner naming rises and fades in the 250 ms slot, transform and opacity only; missing target skips it", () => {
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
  });

  test("the pixel burst draws empty aria-hidden nodes around the measured result card, never named after a seat or card, and removes them on finish/end", () => {
    const handle = playPlan([{ step: "result", motions: [{ kind: "winnerBurst", submissionId: "c_w", delay: 0, duration: 300, easing: "ease-out" }] }], deps());
    const nodes = burstNodes();
    expect(nodes.length).toBeGreaterThanOrEqual(4);
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    for (const node of nodes) {
      expect(node.textContent).toBe("");
      expect(node.closest("[aria-hidden='true']")).toBe(layer);
      expect(node.getAttribute("data-motion")).toBe("winner-burst");
      expect(node.getAttributeNames().filter((a) => /seat|player|owner|submission|card/i.test(a))).toEqual([]);
      const call = calls.find((c) => c.el === node)!;
      expect(call.options.duration).toBe(300);
      expect(call.options.fill).toBe("backwards");
      for (const frame of call.keyframes) for (const key of Object.keys(frame)) expect(["transform", "opacity"]).toContain(key);
      const box = { left: parseFloat(node.style.left), top: parseFloat(node.style.top) };
      expect(Number.isFinite(box.left) && Number.isFinite(box.top)).toBe(true);
      expect(box.left + parseFloat(node.style.width)).toBeGreaterThan(0);
    }
    // One node removes itself when its animation ends; finish() cancels every animation and removes the rest, safely repeated.
    calls.find((c) => c.el === nodes[0])!.anim.onfinish!();
    expect(burstNodes()).toHaveLength(nodes.length - 1);
    handle.finish();
    handle.finish();
    expect(burstNodes()).toHaveLength(0);
    expect(calls.every((c) => c.anim.cancelled)).toBe(true);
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
// a scripted animation targeting [data-avatar]; no toss when the flight is skipped.
describe("avatar toss coordinated with pool arrival (#181)", () => {
  const avatarSeat = (id: string, box: Box) => {
    const node = el(`<li data-seat data-seat-id="${id}"><span data-avatar-fade><span data-avatar="cat" class="avatar-tile avatar-idle"></span></span></li>`);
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

  test("adds avatar-toss to the origin seat's tile with the flight's absolute delay and duration, one flight, no WAAPI target on the avatar", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const plan: Plan = [
      { step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] },
      { step: "pool", motions: [arrive(60, 300)] },
    ];
    playPlan(plan, deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(true);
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
    expect(layer.querySelectorAll("[data-flight='pool']")).toHaveLength(0);
  });

  test("finish() removes the toss class with the flight and is safe to repeat", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    poolCard({ left: 160, top: 320, width: 24, height: 34 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    const handle = playPlan([{ step: "pool", motions: [arrive(0, 300)] }], deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(true);
    handle.finish();
    handle.finish();
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    expect(layer.children).toHaveLength(0);
  });

  test("no toss when the flight is skipped: missing card, face-up card, missing box, reduced motion or no arrival motion", () => {
    const seatNode = avatarSeat("p_a", { left: 20, top: 600, width: 90, height: 120 });
    const avatar = seatNode.querySelector<HTMLElement>("[data-avatar]")!;
    // Missing card.
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    // Face-up card at the arrival slot (a race must pair no seat with a reveal card).
    root.querySelector("[data-area='pool']")?.remove();
    poolCard({ left: 160, top: 320, width: 24, height: 34 }, false);
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    // Missing box.
    root.querySelector("[data-area='pool']")?.remove();
    const card = poolCard({ left: 160, top: 320, width: 24, height: 34 });
    boxes.delete(card);
    playPlan([{ step: "pool", motions: [arrive()] }], deps());
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    // Reduced motion.
    boxes.set(card, { left: 160, top: 320, width: 24, height: 34 });
    playPlan([{ step: "pool", motions: [arrive()] }], deps({ reduced: true }));
    expect(calls).toHaveLength(0);
    expect(layer.children).toHaveLength(0);
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
    // No arrival motion (a coalesced view plans no poolArrive): a fade-only plan never touches the avatar.
    playPlan([{ step: "scene", motions: [{ kind: "fade", delay: 0, duration: 250, easing: "ease-out" }] }], deps());
    expect(avatar.classList.contains("avatar-toss")).toBe(false);
  });
});
