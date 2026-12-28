// The stage (LLD 7 section 7.1a, Timing and Skip; #163, #192, #199, #231): turns a plan into Web Animations on the DOM that React has
// already rendered in its end state. In-place motions (fades, the writing meter, the seat glide, the winner lift, owner naming
// and the score tick's scale) tween an element from its previous look to its final one; deal flights, the green flip, reveal flips and the
// winner coloured sparkle burst (#226: 7 6 px pixels with no text node; the decorative +1 lives on the Seat result state) are
// faceless, text-free shapes on the `aria-hidden` layer, drawn above boxes that are already in their final places, so a tap never lands on a moving target. #199/#231 deal flights start as the 24x36 px borderless solid-red face-down back
// centred in the measured deck box (above-card fallback when the deck is missing or has no shown box) and grow transform-only to
// cover the measured hand-card box; the scaled node carries `bg-card-red` with no border/rounded classes (Q2 amended in review, so
// end-scale distortion is gone), and because nodes are created at plan start with `fill: "backwards"`, they sit small over the
// deck through the ~650 ms from plan start (250 ms scene fade + 400 ms green flip; visible from plan start, 250 ms before the flip starts; Q3 accepted).
// Every tween uses `fill: "backwards"` and an absolute delay (the step offset plus the motion's own), so a cancelled or finished
// animation always leaves the element as React drew it. `finish()` is a cancel. `animate` and `rect` are injected: happy-dom
// has neither WAAPI nor layout. This file rides the lazy `stage` chunk and reuses existing class tokens, so it adds nothing to the entry.
import { feltGreenRadius, RESULT_SPARKLES, type ResultSparkleColour } from "../ui/Sheets";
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
const round3 = (n: number) => Math.round(n * 1000) / 1000;
/** #199: the deal flight's first frame is a 24x36 solid-red (`bg-card-red`, Pool.tsx CARD's fill and w-6 h-9 size) text-free back; no border/rounded classes sit on the scaled node (Q2 amended in review) so the non-uniform end scale cannot distort them. */
const DEAL_BACK = { w: 24, h: 36, className: "bg-card-red" } as const;
/** The one place an id reaches a selector; ids are `p_` and card ids `c_` plus base-32, so the attribute value needs no escaping beyond quotes. */
const q = (attr: string, id: string) => `[${attr}="${id.replaceAll('"', "")}"]`;

export function playPlan(plan: Plan, d: StageDeps): Stage {
  const anims: Anim[] = [];
  const nodes: HTMLElement[] = [];
  const tossing = new Map<HTMLElement, string | null>();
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
  /** #277: the toss hook exposes the scripted one-shot as `data-loop="toss"` alongside `avatar-toss`, restoring the
   *  avatar's prior loop value (or clearing the attribute when absent) only if `data-loop` is still `"toss"` when the
   *  flight ends, is skipped or is cancelled; a newer React-owned loop value is left untouched. */
  const releaseToss = (avatar: HTMLElement): void => {
    avatar.classList.remove("avatar-toss");
    avatar.style.removeProperty("--avatar-toss-delay");
    avatar.style.removeProperty("--avatar-toss-duration");
    if (!tossing.has(avatar)) return;
    const prior = tossing.get(avatar) ?? null;
    tossing.delete(avatar);
    if (avatar.getAttribute("data-loop") !== "toss") return;
    if (prior === null) avatar.removeAttribute("data-loop");
    else avatar.setAttribute("data-loop", prior);
  };
  const green = d.root.querySelector("[data-area='green']");
  const greenBox = green === null ? null : d.rect(green);
  const deck = d.root.querySelector("[data-area='deck']");
  const deckBox = deck === null ? null : d.rect(deck);
  const poolArea = d.root.querySelector("[data-area='pool']");
  const poolBox = poolArea === null ? null : d.rect(poolArea);
  // The pool in DOM order: face-down cards while submitting, then the reveal cards in reveal order. The arrival index below is
  // a pool slot, never a seat.
  const poolCards = [...d.root.querySelectorAll<HTMLElement>("[data-pool-card]")];

  // Every layout read happens before the first animation is scheduled (A5), so one plan cannot interleave reads and writes and
  // force a synchronous layout per motion. The DOM is already React's end state, so the boxes are final here.
  const boxOf = (el: Element | null): Box | null => (el === null ? null : d.rect(el));
  const measured = new Map<Motion, Array<Box | null>>();
  for (const step of plan) for (const m of step.motions) {
    if (m.kind === "glide") measured.set(m, [boxOf(d.root.querySelector(q("data-seat-id", m.id)))]);
    else if (m.kind === "deal") measured.set(m, [boxOf(d.root.querySelector(q("data-card-id", m.cardId)))]);
    else if (m.kind === "poolArrive") measured.set(m, [boxOf(d.root.querySelector(q("data-seat-id", m.id))), boxOf(poolCards[m.index] ?? null)]);
    else if (m.kind === "revealFlip") measured.set(m, [boxOf(d.root.querySelector(q("data-pool-card", m.submissionId)))]);
    else if (m.kind === "winnerBurst") measured.set(m, [boxOf(d.root.querySelector(q("data-result-card", m.submissionId)))]);
  }

  const boxAt = (m: Motion, i = 0): Box | null => measured.get(m)?.[i] ?? null;

  let offset = 0;
  for (const step of plan) {
    for (const m of step.motions) {
      if (m.kind === "fade") fadeIn(d.root.querySelector("[data-screen-wrap]"), offset, m);
      else if (m.kind === "dim") {
        // Opacity on the decorative felt surface, each present avatar and each played outline (Scene pause, ruling 1). The felt
        // wrapper is skipped because it holds the green card (and the text-free pool shapes); a departing avatar is skipped because the
        // departure step already owns its opacity, and a dim with `fill: "backwards"` would hold it at 1 and suppress the fade.
        const [a, b] = m.on ? [1, 0.5] : [0.5, 1];
        const targets = [...d.root.querySelectorAll("[data-felt-surface], [data-avatar-fade], [data-outline]")]
          .filter((el) => el.hasAttribute("data-felt-surface") || el.hasAttribute("data-outline") || el.closest("[data-departed]") === null);
        for (const el of targets) tween(el, [{ opacity: a }, { opacity: b }], offset, m);
      } else if (m.kind === "seatFade") fadeIn(d.root.querySelector(q("data-seat-id", m.id)), offset, m);
      else if (m.kind === "departFade") {
        // Into the committed grey of a departed seat (React already draws `opacity-60 grayscale`): only the fade to that state
        // is animated, so the transform is the end state and no filter tween runs.
        const avatar = d.root.querySelector(`${q("data-seat-id", m.id)} [data-avatar-fade]`);
        if (avatar !== null) tween(avatar, [{ opacity: 1 }, { opacity: 0.6 }], offset, m);
      } else if (m.kind === "dissolve") {
        // In place over the pool, never toward a seat: a withdrawn card leaving the pool takes no author with it.
        if (poolBox === null || !SHOWN(poolBox)) continue;
        const node = flight("motion", "dissolve", poolBox, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ opacity: 1 }, { opacity: 0 }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "meter") {
        // `scaleX` on the fill (transform only). React's inline width is already `to`, so the start frame is the old ratio
        // relative to that width (from / to) and the end is 1; `scaleX(from) -> scaleX(to)` would render from×to -> to².
        const fill = d.root.querySelector(`${q("data-seat-id", m.id)} [data-meter-fill]`);
        const start = m.to === 0 ? 1 : m.from / m.to;
        if (fill !== null) tween(fill, [{ transform: `scaleX(${start})` }, { transform: "scaleX(1)" }], offset, m);
      } else if (m.kind === "talkPop") {
        // #168: the seat bubble pops with transform and opacity only; React has already drawn the static end state.
        const bubble = d.root.querySelector(`${q("data-seat-id", m.id)} [data-talk]`);
        if (bubble !== null) tween(bubble, [{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "scale(1)" }], offset, m);
      } else if (m.kind === "glide") {
        const seat = d.root.querySelector(q("data-seat-id", m.id));
        const now = boxAt(m);
        const was = d.before?.get(m.id);
        if (seat === null || now === null || was === undefined) continue;
        const [dx, dy] = [was.left - now.left, was.top - now.top];
        if (dx !== 0 || dy !== 0) tween(seat, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], offset, m);
      } else if (m.kind === "greenFlip") {
        if (greenBox === null || !SHOWN(greenBox)) continue;
        // Same density-proportionate rule as the rendered mini card (#190), from the green area's measured width.
        const radius = feltGreenRadius(greenBox.width);
        const node = flight("motion", "green-flip", greenBox, "bg-card-green border-[3px] border-card-edge");
        node.style.borderRadius = `${radius.top}px ${radius.top}px ${radius.bottom}px ${radius.bottom}px`;
        tween(node, [{ transform: "perspective(400px) rotateY(90deg)" }, { transform: "perspective(400px) rotateY(0deg)" }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "deal") {
        const box = boxAt(m);
        if (box === null || !SHOWN(box)) continue;
        // #199/#231: the node is the 24x36 face-down pool-card back centred in the measured deck box (or just above the card
        // when the deck is missing or has no box), then grows transform-only to cover the measured hand-card box. It sits
        // small over the deck through the ~650 ms before the deal step (250 ms scene fade + 400 ms green flip; visible from
        // plan start) during its backwards fill (Q3 accepted). No layout property is tweened (A5).
        const from = deckBox !== null && SHOWN(deckBox) ? centre(deckBox) : { x: centre(box).x, y: box.top - 80 };
        const to = centre(box);
        const node = flight("flight", "deal", { left: from.x - DEAL_BACK.w / 2, top: from.y - DEAL_BACK.h / 2, width: DEAL_BACK.w, height: DEAL_BACK.h }, DEAL_BACK.className);
        const grow = `translate(${round3(to.x - from.x)}px, ${round3(to.y - from.y)}px) scale(${round3(box.width / DEAL_BACK.w)}, ${round3(box.height / DEAL_BACK.h)})`;
        tween(node, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: grow }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "poolArrive") {
        // Face down from the seat to its pool slot: the drawn node is over the slot and carries no seat attribute, and the seat is
        // only the flight's origin, read here and never written anywhere. The avatar's toss pose is the same flight's CSS class
        // (#181): same delay and duration, no second flight and no scripted animation targeting [data-avatar].
        const [seat, card] = [d.root.querySelector(q("data-seat-id", m.id)), poolCards[m.index] ?? null];
        const [seatBox, box] = [boxAt(m, 0), boxAt(m, 1)];
        // Only an empty face-down slot may receive a flight: a face-up reveal card at that index would pair a seat with a card.
        if (seat === null || card === null || seatBox === null || box === null || !SHOWN(box) || !card.hasAttribute("data-pool-facedown")) continue;
        const [from, to] = [centre(seatBox), centre(box)];
        const node = flight("flight", "pool", box, "rounded-lg border border-card-red-text bg-card-red");
        const avatar = seat.querySelector<HTMLElement>("[data-avatar]");
        if (avatar !== null) {
          avatar.classList.add("avatar-toss");
          avatar.style.setProperty("--avatar-toss-delay", `${offset + m.delay}ms`);
          avatar.style.setProperty("--avatar-toss-duration", `${m.duration}ms`);
          if (!tossing.has(avatar)) tossing.set(avatar, avatar.getAttribute("data-loop"));
          avatar.setAttribute("data-loop", "toss");
        }
        const done = () => {
          node.remove();
          if (avatar !== null) releaseToss(avatar);
        };
        tween(node, [{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(0.4)` }, { transform: "translate(0px, 0px) scale(1)" }], offset, m).onfinish = done;
      } else if (m.kind === "revealFlip") {
        // Keyed by submissionId only, over the pool card the pool rebuild put there in reveal order.
        const box = boxAt(m);
        if (box === null || !SHOWN(box)) continue;
        const node = flight("motion", "reveal-flip", box, "rounded-lg border border-card-red-text bg-card-red");
        tween(node, [{ transform: "perspective(400px) rotateY(90deg)" }, { transform: "perspective(400px) rotateY(0deg)" }], offset, m).onfinish = () => node.remove();
      } else if (m.kind === "winnerLift") {
        const card = d.root.querySelector(q("data-result-card", m.submissionId));
        if (card !== null) {
          // #226 review: compose the card's inline RESULT_LAYOUT tilt/lift into both keyframes so the framed card rises
          // tilted and lifted and the end frame matches its inline transform without a snap; a plain over card uses 0/0.
          const base = /translateY\((-?[\d.]+)px\)\s*rotate\((-?[\d.]+)deg\)/.exec((card as HTMLElement).style.transform);
          const [lift, tilt] = base === null ? [0, 0] : [Number(base[1]), Number(base[2])];
          tween(card, [
            { transform: `translateY(${round3(lift + 28)}px) rotate(${tilt}deg) scale(0.92)` },
            { transform: `translateY(${round3(lift)}px) rotate(${tilt}deg) scale(1)` },
          ], offset, m);
        }
      } else if (m.kind === "winnerOwner") {
        // #192/#226: the owner line rises and fades in on the felt caption or ResultScene; its text is always in the DOM.
        const owner = d.root.querySelector("[data-result-owner], [data-winner-owner]");
        if (owner !== null) tween(owner, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }], offset, m);
      } else if (m.kind === "winnerBurst") {
        // #226: seven coloured 6 px pixel sparkles around the measured winning-card box on the aria-hidden layer (no ids, no text).
        const box = boxAt(m);
        if (box === null || !SHOWN(box)) continue;
        const SPARKLE_COLOUR: Record<ResultSparkleColour, string> = { gold: "bg-result-gold", red: "bg-card-red", green: "bg-card-green", blue: "bg-sparkle-blue" };
        for (const s of RESULT_SPARKLES) {
          const node = flight("motion", "winner-burst", { left: box.left + (s.leftPct / 100) * box.width - 3, top: box.top + (s.topPct / 100) * box.height - 3, width: 6, height: 6 }, SPARKLE_COLOUR[s.colour]);
          const dx = Math.round((s.leftPct - 50) * 0.16);
          const dy = Math.round((s.topPct - 50) * 0.16);
          tween(node, [{ opacity: 1, transform: "translate(0px, 0px) scale(1)" }, { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(0.6)` }], offset, m).onfinish = () => node.remove();
        }
      } else if (m.kind === "scoreTick") {
        // The live seat plate's score, or the over result row's score (#192): scale only; the decorative +1 is a Seat bubble (#226).
        const score = d.root.querySelector(`${q("data-seat-id", m.id)} [data-score], ${q("data-result-row", m.id)} [data-score]`);
        if (score !== null) tween(score, [{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], offset, m);
      }
    }
    offset += stepMs(step);
  }
  return {
    finish() {
      for (const a of anims.splice(0)) a.cancel();
      for (const n of nodes.splice(0)) n.remove();
      for (const avatar of [...tossing.keys()]) releaseToss(avatar);
      tossing.clear();
    },
  };
}

/** The motion queue and plan ride the lazy stage chunk too (#181 budget: entry only holds the driver). */
export { createMotionQueue } from "./queue";
