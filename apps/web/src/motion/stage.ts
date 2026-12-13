// The stage (LLD 7 section 7.1a, Timing and Skip; #163): turns a plan into Web Animations on the DOM that React has already
// rendered in its end state. In-place motions (fades, the writing meter, the seat glide) tween an element from its previous look to
// its final one; deal flights and the green flip are faceless, text-free shapes on the `aria-hidden` layer, drawn above cards that are
// already in their final boxes, so a tap never lands on a moving target. Every tween uses `fill: "backwards"` and an absolute delay
// (the step offset plus the motion's own), so a cancelled or finished animation always leaves the element as React drew it.
// `finish()` is a cancel. `animate` and `rect` are injected: happy-dom has neither WAAPI nor layout.
import { stepMs, type Easing, type Motion, type Plan } from "./plan";

export type Box = { left: number; top: number; width: number; height: number };
export type Anim = { cancel(): void; onfinish: (() => void) | null };
export type Animate = (el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => Anim;
export type StageDeps = {
  /** The scene root: hand cards, seats, the felt and the screen wrapper are found inside it. */
  root: HTMLElement;
  /** The `aria-hidden`, `pointer-events-none` layer that flights are drawn on. */
  layer: HTMLElement;
  animate: Animate;
  rect: (el: Element) => Box;
  /** Reduced motion: nothing is drawn and `animate` is never called. */
  reduced: boolean;
  /** The seat boxes of the previous commit, by seat id (for the glide). */
  before?: ReadonlyMap<string, Box>;
};
export type Stage = { finish(): void };

const CURVE: Record<Easing, string> = { "ease-out": "cubic-bezier(.2,.7,.2,1)", "ease-in-out": "ease-in-out" };
const SHOWN = (b: Box) => b.width > 0 && b.height > 0;
const centre = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
const px = (n: number) => `${n}px`;
/** The one place an id reaches a selector; ids are `p_` and card ids `c_` plus base-32, so the attribute value needs no escaping beyond quotes. */
const q = (attr: string, id: string) => `[${attr}="${id.replaceAll('"', "")}"]`;

export function playPlan(plan: Plan, d: StageDeps): Stage {
  const anims: Anim[] = [];
  const nodes: HTMLElement[] = [];
  if (d.reduced) return { finish() {} };

  const tween = (el: Element, keyframes: Keyframe[], offset: number, m: Motion): Anim => {
    const anim = d.animate(el, keyframes, { duration: m.duration, delay: offset + m.delay, easing: CURVE[m.easing], fill: "backwards" });
    anims.push(anim);
    return anim;
  };
  /** A decoration node on the layer that removes itself when its animation ends. */
  const flight = (kind: "flight" | "motion", value: string, box: Box, className: string): HTMLElement => {
    const node = document.createElement("div");
    node.setAttribute(`data-${kind}`, value);
    node.className = `absolute ${className}`;
    Object.assign(node.style, { left: px(box.left), top: px(box.top), width: px(box.width), height: px(box.height) });
    d.layer.append(node);
    nodes.push(node);
    return node;
  };
  const fadeIn = (el: Element | null, offset: number, m: Motion) => {
    if (el !== null) tween(el, [{ opacity: 0 }, { opacity: 1 }], offset, m);
  };
  const green = d.root.querySelector("[data-area='green']");
  const greenBox = green === null ? null : d.rect(green);

  let offset = 0;
  for (const step of plan) {
    for (const m of step.motions) {
      if (m.kind === "fade") fadeIn(d.root.querySelector("[data-screen-wrap]"), offset, m);
      else if (m.kind === "seatFade") fadeIn(d.root.querySelector(q("data-seat-id", m.id)), offset, m);
      else if (m.kind === "meter") {
        const fill = d.root.querySelector(`${q("data-seat-id", m.id)} [data-meter-fill]`);
        if (fill !== null) tween(fill, [{ width: `${m.from * 100}%` }, { width: `${m.to * 100}%` }], offset, m);
      } else if (m.kind === "glide") {
        const seat = d.root.querySelector(q("data-seat-id", m.id));
        const was = d.before?.get(m.id);
        if (seat === null || was === undefined) continue;
        const [dx, dy] = [was.left - d.rect(seat).left, was.top - d.rect(seat).top];
        if (dx !== 0 || dy !== 0) tween(seat, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], offset, m);
      } else if (m.kind === "greenFlip") {
        if (greenBox === null || !SHOWN(greenBox)) continue;
        const node = flight("motion", "green-flip", greenBox, "rounded-t-[26px] rounded-b-lg bg-card-green");
        tween(node, [{ transform: "perspective(400px) rotateY(90deg)" }, { transform: "perspective(400px) rotateY(0deg)" }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "deal") {
        const card = d.root.querySelector(q("data-card-id", m.cardId));
        const box = card === null ? null : d.rect(card);
        if (box === null || !SHOWN(box)) continue;
        // From the felt's green area when it has a box, else from just above the card.
        const [from, to] = [greenBox !== null && SHOWN(greenBox) ? centre(greenBox) : { x: centre(box).x, y: box.top - 80 }, centre(box)];
        const node = flight("flight", "deal", box, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(0.4)` }, { transform: "translate(0px, 0px) scale(1)" }], offset, m).onfinish = () => node.remove();
      }
    }
    offset += stepMs(step);
  }
  return {
    finish() {
      for (const a of anims.splice(0)) a.cancel();
      for (const n of nodes.splice(0)) n.remove();
    },
  };
}
