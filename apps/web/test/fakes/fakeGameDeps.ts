// A manual clock, an event bus and recorded Firestore traffic: no test waits for real time or touches the SDK.
import type { GameDeps, GameEvent, Snap } from "../../src/game/GameSession";

export const flush = () => new Promise((r) => setTimeout(r, 0));
export const snap = (data: unknown, fromCache = false): Snap => ({ exists: true, data, fromCache });
export const missing = (fromCache = false): Snap => ({ exists: false, data: undefined, fromCache });
export const coded = (code: string) => Object.assign(new Error(code), { code });
export const denied = () => coded("permission-denied");

export type Listen = { appName: string; path: string; at: number; next(s: Snap): void; error(e: unknown): void; closed: boolean };

export function fakeGameDeps() {
  let now = 0;
  const timers = new Set<{ at: number; cb: () => void }>();
  const handlers = new Map<GameEvent, Set<() => void>>();
  const on = (event: GameEvent, cb: () => void) => {
    const set = handlers.get(event) ?? new Set();
    handlers.set(event, set.add(cb));
    return () => void set.delete(cb);
  };
  const fake = {
    uidValue: "uid-1" as string | null,
    /** When set, `uid` waits for it: Auth not restored yet. */
    uidGate: null as Promise<void> | null,
    isVisible: true,
    isOnline: true,
    readResult: (_path: string): Snap | Error => coded("unavailable"),
    appCheckError: null as Error | null,
    /** When set, `appCheckToken` waits for it. */
    appCheckGate: null as Promise<void> | null,
    refreshError: null as Error | null,
    listens: [] as Listen[],
    reads: [] as { path: string; at: number }[],
    refreshes: 0,
    appCheckProbes: 0,
    dropped: [] as string[],
    now: () => now,
    emit: (event: GameEvent) => [...(handlers.get(event) ?? [])].forEach((cb) => cb()),
    handlerCount: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
    timerCount: () => timers.size,
    open: () => fake.listens.filter((l) => !l.closed),
    listener: (kind: "views" | "rounds" = "views") => fake.listens.filter((l) => l.path.includes(`/${kind}/`)).at(-1)!,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = due.at;
        due.cb();
      }
      now = end;
      await flush();
    },
    deps: undefined as unknown as GameDeps,
  };
  fake.deps = {
    uid: async () => {
      await fake.uidGate;
      return fake.uidValue;
    },
    listen(appName, path, next, error) {
      const l: Listen = { appName, path, at: now, next, error, closed: false };
      fake.listens.push(l);
      return () => void (l.closed = true);
    },
    read: async (_appName, path) => {
      fake.reads.push({ path, at: now });
      const r = fake.readResult(path);
      if (r instanceof Error) throw r;
      return r;
    },
    appCheckToken: async () => {
      fake.appCheckProbes++;
      await fake.appCheckGate;
      if (fake.appCheckError) throw fake.appCheckError;
    },
    probe: {
      forceRefresh: async () => {
        fake.refreshes++;
        if (fake.refreshError) throw fake.refreshError;
      },
      onVisible: (cb) => on("visibility", cb),
      onOnline: (cb) => on("online", cb),
    },
    after(ms, cb) {
      const t = { at: now + ms, cb };
      timers.add(t);
      return () => void timers.delete(t);
    },
    visible: () => fake.isVisible,
    online: () => fake.isOnline,
    on,
    dropApp: async (gameId) => void fake.dropped.push(gameId),
  };
  return fake;
}
