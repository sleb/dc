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
  const poolArea = d.root.querySelector("[data-area='pool']");
  const poolBox = poolArea === null ? null : d.rect(poolArea);
  // The pool in DOM order: face-down cards while submitting, then the reveal cards in reveal order. The arrival index below is
  // a pool slot, never a seat.
  const poolCards = [...d.root.querySelectorAll<HTMLElement>("[data-pool-card]")];

  let offset = 0;
  for (const step of plan) {
    for (const m of step.motions) {
      if (m.kind === "fade") fadeIn(d.root.querySelector("[data-screen-wrap]"), offset, m);
      else if (m.kind === "dim") {
        // Opacity on the felt, each avatar and each played outline (Scene pause, ruling 1): no layout, no glide, and no text
        // node dims, so a paused seat's name, score and caption keep their contrast.
        const [a, b] = m.on ? [1, 0.5] : [0.5, 1];
        for (const el of d.root.querySelectorAll("[data-felt], [data-avatar-fade], [data-outline]")) tween(el, [{ opacity: a }, { opacity: b }], offset, m);
      } else if (m.kind === "fold") {
        // The felt collapses (Scene over): React draws it hidden on the over base, so the fold is the last thing the table does.
        const felt = d.root.querySelector("[data-felt]");
        const box = felt === null ? null : d.rect(felt);
        if (felt === null || box === null || !SHOWN(box)) continue;
        tween(felt, [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.9)" }], offset, m);
      } else if (m.kind === "seatFade") fadeIn(d.root.querySelector(q("data-seat-id", m.id)), offset, m);
      else if (m.kind === "departFade") {
        // Into the committed grey of a departed seat (the avatar keeps `opacity-60 grayscale`): the end state is React's.
        const avatar = d.root.querySelector(`${q("data-seat-id", m.id)} [data-avatar-fade]`);
        if (avatar !== null) tween(avatar, [{ opacity: 1, filter: "grayscale(0)" }, { opacity: 0.6, filter: "grayscale(1)" }], offset, m);
      } else if (m.kind === "dissolve") {
        // In place over the pool, never toward a seat: a withdrawn card leaving the pool takes no author with it.
        if (poolBox === null || !SHOWN(poolBox)) continue;
        const node = flight("motion", "dissolve", poolBox, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ opacity: 1 }, { opacity: 0 }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "meter") {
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
      } else if (m.kind === "poolArrive") {
        // Face down from the seat to its pool slot: the drawn node is over the slot and carries no seat attribute, and the seat is
        // only the flight's origin, read here and never written anywhere.
        const [seat, card] = [d.root.querySelector(q("data-seat-id", m.id)), poolCards[m.index] ?? null];
        const box = card === null ? null : d.rect(card);
        // Only an empty face-down slot may receive a flight: a face-up reveal card at that index would pair a seat with a card.
        if (seat === null || card === null || box === null || !SHOWN(box) || !card.hasAttribute("data-pool-facedown")) continue;
        const [from, to] = [centre(d.rect(seat)), centre(box)];
        const node = flight("flight", "pool", box, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(0.4)` }, { transform: "translate(0px, 0px) scale(1)" }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "revealFlip") {
        // Keyed by submissionId only, over the pool card the pool rebuild put there in reveal order.
        const card = d.root.querySelector(q("data-pool-card", m.submissionId));
        const box = card === null ? null : d.rect(card);
        if (box === null || !SHOWN(box)) continue;
        const node = flight("motion", "reveal-flip", box, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ transform: "perspective(400px) rotateY(90deg)" }, { transform: "perspective(400px) rotateY(0deg)" }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "winnerLift") {
        const card = d.root.querySelector(q("data-result-card", m.submissionId));
        if (card !== null) tween(card, [{ transform: "translateY(28px) scale(0.92)" }, { transform: "translateY(0) scale(1)" }], offset, m);
      } else if (m.kind === "scoreTick") {
        const score = d.root.querySelector(`${q("data-seat-id", m.id)} [data-score]`);
        if (score !== null) tween(score, [{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], offset, m);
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
