// The single-document listener on `rounds/{resolved}` and its two server re-reads (LLD 7 section 4.1, F6').
import type { GameDeps, Snap } from "./GameSession";
import { roundPath } from "./paths";

const REREAD_MS = [3_000, 10_000];

export function createRoundWatcher(deps: Pick<GameDeps, "listen" | "read" | "after">, appName: string, gameId: string, receive: (s: Snap) => void) {
  let current = 0;
  let generation = 0;
  let offs: (() => void)[] = [];
  const stop = (): void => {
    generation++;
    offs.forEach((off) => off());
    offs = [];
    current = 0;
  };
  return {
    stop,
    /** Watches round `n`; 0 is "none resolved yet". A no-op while it already does. */
    follow(n: number): void {
      if (n === current) return;
      stop();
      if (n === 0) return;
      current = n;
      const mine = generation;
      const path = roundPath(gameId, n);
      let delivered = false;
      const deliver = (s: Snap): void => {
        if (mine !== generation || !s.exists) return;
        delivered = true;
        receive(s);
      };
      // A failed listener is attached again by the next view that arrives.
      offs.push(deps.listen(appName, path, deliver, () => mine === generation && (current = 0)));
      for (const ms of REREAD_MS) {
        // Checked again when the read answers: a doc the listener delivered meanwhile is newer than the read's.
        offs.push(deps.after(ms, () => void (delivered || deps.read(appName, path).then((s) => delivered || deliver(s), () => {}))));
      }
    },
  };
}
