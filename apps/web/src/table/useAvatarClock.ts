// The avatar waiting clock (#181; LLD 7 section 7.1a): one scheduled timeout at the next pose boundary, driven by the pure
// `avatarTiming` map. The clock and scheduler are injectable for tests. With `still` (reduced motion or pause) no timer is
// scheduled, and unmount or a pose change cancels the pending one.
import { useEffect, useMemo, useRef, useState } from "react";
import { avatarTiming, type AvatarTable, type Pose, type Sightings } from "./avatarState";

export type AvatarClockDeps = { now: () => number; set: (fn: () => void, ms: number) => number; clear: (id: number) => void };
const DEFAULT: AvatarClockDeps = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clear: (id) => clearTimeout(id),
};

export function useAvatarClock(table: AvatarTable | null, still: boolean, deps: AvatarClockDeps = DEFAULT): Map<string, Pose> | null {
  const [tick, setTick] = useState(0);
  const sightings = useRef<Sightings>({});
  const result = useMemo(() => {
    if (table === null) return null;
    const now = deps.now();
    const timing = avatarTiming(table, still, now, sightings.current);
    sightings.current = timing.sightings;
    return { ...timing, delay: timing.nextAt === null ? null : Math.max(0, timing.nextAt - now) };
  }, [table, still, tick, deps]);
  useEffect(() => {
    if (result === null || still || result.delay === null) return;
    const id = deps.set(() => setTick((n) => n + 1), result.delay);
    return () => deps.clear(id);
  }, [result, still, deps]);
  return result?.loops ?? null;
}
