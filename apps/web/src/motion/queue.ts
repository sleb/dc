// The motion queue (LLD 7 section 7.1a, Timing; #163). Pure: it orders views by (`version`, `viewsRev`) lexicographically, keeps the
// previous view, and asks `play` to start the plan for a newer one. One plan at a time and no backlog: a newer view finishes the
// running plan first, a lower pair is dropped and an equal one plays nothing — except a round doc arriving later for the same
// resolved rise, which emits the deferred full result step once (#198 review); finish() clears any pending deferred step.
import type { GameViewLoose, RoundDocLoose } from "@dc/contracts";
import type { ConnState } from "../game/viewReducer";
import { capPlan, lateResultMotion, planMotion, type Plan } from "./plan";

export type Offer = { view: GameViewLoose | null; viewsRev: number; confirmed: boolean; conn: ConnState; roundDoc?: RoundDocLoose | null };
export type Handle = { finish(): void };

/**
 * A baseline plays nothing: a view not yet confirmed by the server, a cached "Saved copy", and the first view after `confirmed`
 * turns true (the server's answer to a cached snapshot is what the viewer was already looking at).
 */
export const isBaseline = (prev: Offer | null, next: Offer): boolean => !next.confirmed || next.conn === "saved" || (prev !== null && !prev.confirmed);

export function createMotionQueue(play: (plan: Plan) => Handle) {
  let last: Offer | null = null;
  let running: Handle | null = null;
  // A raised view whose round doc has not arrived yet: kept so the doc's equal-pair offer can emit its deferred result step.
  // finish() clears it, so a skip/reduced-motion/unmount before the doc cannot resurrect the motion; internal offer() re-records
  // it for a newer view after finish().
  let deferred: { prev: GameViewLoose; next: GameViewLoose } | null = null;
  const finish = () => {
    const current = running;
    running = null;
    deferred = null;
    current?.finish();
  };
  return {
    /** The plan started for this offer, empty when nothing plays. */
    offer(offer: Offer): Plan {
      const { view } = offer;
      if (view === null) return [];
      if (last?.view != null) {
        const [v, r, lv, lr] = [view.version, offer.viewsRev, last.view.version, last.viewsRev];
        if (v < lv || (v === lv && r < lr)) return [];
        if (v === lv && r === lr) {
          // Deferred result step (#198 review): the raised view arrived first with roundDoc null; this equal-pair offer
          // brings the doc. Emit the full result step (lift, tick, owner/burst on FINISHED) for that same resolved rise, once.
          if (offer.roundDoc != null && last.roundDoc == null && deferred !== null && deferred.next === last.view) {
            const plan = capPlan(lateResultMotion(deferred.prev, deferred.next, offer.roundDoc));
            last = { ...last, roundDoc: offer.roundDoc, confirmed: offer.confirmed, conn: offer.conn };
            deferred = null;
            if (plan.length > 0) {
              finish();
              running = play(plan);
            }
            return plan;
          }
          // An equal pair is the same content: it plays nothing, but a confirm or a connection change is remembered, so the next change is not a baseline.
          last = { ...last, confirmed: offer.confirmed, conn: offer.conn };
          return [];
        }
      }
      finish();
      const prev = last;
      const baseline = prev === null || prev.view === null || isBaseline(prev, offer);
      const plan = baseline ? [] : capPlan(planMotion((prev as Offer & { view: GameViewLoose }).view, view, offer.roundDoc));
      last = offer;
      deferred = !baseline && prev !== null && prev.view !== null && offer.roundDoc == null ? { prev: prev.view, next: view } : null;
      if (plan.length > 0) running = play(plan);
      return plan;
    },
    finish,
  };
}
