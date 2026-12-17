// The motion driver (LLD 7 section 7.1a; #163): the one place that reads the game store for motion. After React commits a new view
// it offers it to the queue, which plays the plan on the stage, and it exposes the skip handlers for the scene root. Reduced motion
// (the `useReducedMotion` hook, the only reader of the media query and the setting) finishes everything at once.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { RoundDocLoose } from "@dc/contracts";
import { useGame } from "../game/GameSession";
import { useReducedMotion } from "../table/useReducedMotion";
import type { createMotionQueue, Offer } from "./queue";
import type { Plan } from "./plan";
import type * as Stage from "./stage";
import type { Anim, Animate, Box } from "./stage";

// The stage, queue and plan (WAAPI tweens, flights and the pure diff) are decoration, so they load on first use as one chunk
// (LLD 7 sections 7.1a and 10.1) and keep the entry under budget (#181). A plan offered before it has loaded plays nothing:
// React has already rendered the end state, which is all a skipped plan leaves.
let stage: typeof Stage | null = null;
let stageLoading: Promise<void> | null = null;
// A failed chunk import is swallowed here (every call site would otherwise leave an unhandled rejection) and retried by the next plan.
// `stageSeam` is the test seam: the import and the loaded state.
export const stageSeam = {
  import: (): Promise<typeof Stage> => import("./stage"),
  reset: () => void (stage = null, stageLoading = null),
  loaded: () => stage !== null,
};
const loadStage = () => {
  if (stage !== null) return Promise.resolve();
  stageLoading ??= stageSeam.import().then((m) => void (stage = m), () => {}).finally(() => void (stageLoading = null));
  return stageLoading;
};

export type MotionDeps = { animate: Animate; rect: (el: Element) => Box };
/** Tests inject `animate` and `rect` (happy-dom has neither WAAPI nor layout); in the app this is absent and the browser's own are used. */
export const MotionDepsContext = createContext<Partial<MotionDeps> | null>(null);

const browserRect = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};
const browserAnimate: Animate | null = typeof Element !== "undefined" && typeof Element.prototype.animate === "function" ? (el, keyframes, options) => {
  const animation = el.animate(keyframes, options);
  // A cancelled animation rejects `finished` (an AbortError); nobody awaits it, so mark it handled.
  animation.finished?.catch(() => {});
  const anim: Anim = { cancel: () => animation.cancel(), onfinish: null };
  animation.onfinish = () => anim.onfinish?.();
  return anim;
} : null;

const seatBoxes = (root: HTMLElement, rect: (el: Element) => Box): Map<string, Box> =>
  new Map([...root.querySelectorAll<HTMLElement>("[data-seat-id]")].map((el) => [el.dataset["seatId"]!, rect(el)]));

export function useMotion(root: RefObject<HTMLElement | null>, layer: RefObject<HTMLElement | null>) {
  const view = useGame((s) => s.view);
  const viewsRev = useGame((s) => s.viewsRev);
  const confirmed = useGame((s) => s.confirmed);
  const conn = useGame((s) => s.conn);
  // The resolved round doc, for the winner lift (LLD 7 section 7.1a, Scene result); it arrives after the view in the real flow,
  // so the queue keeps the raised view's transition and plays the deferred lift/owner/burst when the doc's equal-pair offer comes.
  const resolved = useGame((s) => (s.view !== null && s.view.kind === "live" ? s.view.resolved : 0));
  const roundDoc = useGame((s): RoundDocLoose | null => (resolved === 0 ? null : s.rounds.get(resolved) ?? null));
  const reduced = useReducedMotion();
  const injected = useContext(MotionDepsContext);
  const latest = useRef({ reduced, injected });
  latest.current = { reduced, injected };
  const before = useRef<ReadonlyMap<string, Box>>(new Map());
  const queue = useRef<ReturnType<typeof createMotionQueue> | null>(null);
  const pending = useRef<Offer | null>(null);
  const play = (plan: Plan) => {
    const [r, l] = [root.current, layer.current];
    const animate = latest.current.injected?.animate ?? browserAnimate;
    if (r === null || l === null || animate === null) return { finish() {} };
    if (stage === null) return { finish() {} };
    return stage.playPlan(plan, { root: r, layer: l, animate, rect: latest.current.injected?.rect ?? browserRect, reduced: latest.current.reduced, before: before.current });
  };
  const ready = () => {
    if (stage === null || queue.current !== null) return;
    const q = stage.createMotionQueue(play);
    queue.current = q;
    if (pending.current !== null) {
      q.offer(pending.current);
      pending.current = null;
    }
  };
  const ensure = () => {
    if (stage !== null) ready();
    else void loadStage().then(ready);
  };

  // After the commit (so the DOM is in its end state), before paint: offer the view, then remember where the seats are. A running glide
  // is finished first and the seats measured before the next plan starts, so `before` holds final boxes, never a glide's first keyframe.
  // A listener snapshot can replace the view object at the same (version, viewsRev): that is an equal-pair re-delivery, not a new
  // view, so it must not finish the running plan or clear a deferred late result step (the queue owns pair ordering).
  const offered = useRef<string | null>(null);
  useLayoutEffect(() => {
    const rect = latest.current.injected?.rect ?? browserRect;
    const viewKey = view === null ? null : `${view.version}:${viewsRev}`;
    const changed = offered.current !== viewKey;
    offered.current = viewKey;
    if (changed) queue.current?.finish();
    const boxes = root.current !== null && changed ? seatBoxes(root.current, rect) : null;
    const offer: Offer = { view, viewsRev, confirmed, conn, roundDoc };
    if (queue.current !== null) queue.current.offer(offer);
    else {
      pending.current = offer;
      ensure();
    }
    if (boxes !== null) before.current = boxes;
  }, [view, viewsRev, confirmed, conn, roundDoc]);
  useEffect(() => {
    if (reduced) queue.current?.finish();
  }, [reduced]);
  useEffect(() => {
    let alive = true;
    void loadStage().then(() => alive && ready());
    return () => {
      alive = false;
      queue.current?.finish();
    };
  }, []);

  // Skip (LLD 7 Skip): a tap or key finishes the plan and is never prevented or stopped, so the click still lands where the finger was.
  // The header slot (the standings strip and the talk trigger with its sheet, #204) does not skip, by pointer or key, and a
  // keydown a hand card's roving already prevented is the hand's own.
  const inHeader = (e: { target: EventTarget }) => e.target instanceof Element && e.target.closest("[data-scene-header]") !== null;
  return {
    onPointerDownCapture: (e: PointerEvent<HTMLElement>) => {
      if (!inHeader(e)) queue.current?.finish();
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (!e.defaultPrevented && !inHeader(e)) queue.current?.finish();
    },
  };
}
