// The motion queue (LLD 7 section 7.1a, Timing; #163). Pure: it orders views by (`version`, `viewsRev`) lexicographically, keeps the
// previous view, and asks `play` to start the plan for a newer one. One plan at a time and no backlog: a newer view finishes the
// running plan first, a lower pair is dropped and an equal one plays nothing.
import type { GameViewLoose, RoundDocLoose } from "@dc/contracts";
import type { ConnState } from "../game/viewReducer";
import { capPlan, planMotion, type Plan } from "./plan";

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
  const finish = () => {
    const current = running;
    running = null;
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
        // An equal pair is the same content: it plays nothing, but a confirm or a connection change is remembered, so the next change is not a baseline.
        if (v === lv && r === lr) {
          last = { ...last, confirmed: offer.confirmed, conn: offer.conn };
          return [];
        }
      }
      finish();
      const plan = last === null || last.view === null || isBaseline(last, offer) ? [] : capPlan(planMotion(last.view, view, offer.roundDoc));
      last = offer;
      if (plan.length > 0) running = play(plan);
      return plan;
    },
    finish,
  };
}
