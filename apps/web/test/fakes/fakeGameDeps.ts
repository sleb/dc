// A manual clock, an event bus and recorded Firestore traffic: no test waits for real time or touches the SDK.
import type { CommandResponseLoose } from "@dc/contracts";
import type { GameDeps, GameEvent, RoundListSnap, Snap } from "../../src/game/GameSession";

export const flush = () => new Promise((r) => setTimeout(r, 0));
export const snap = (data: unknown, fromCache = false): Snap => ({ exists: true, data, fromCache });
export const missing = (fromCache = false): Snap => ({ exists: false, data: undefined, fromCache });
export const coded = (code: string) => Object.assign(new Error(code), { code });
export const denied = () => coded("permission-denied");

export type CommandRequest = Parameters<GameDeps["command"]>[1];
/** One `command` call; unanswered until `reply` or `fail`, unless `commandResult` is set. */
export type Call = { appName: string; request: CommandRequest; at: number; reply(r: CommandResponseLoose): void; fail(e: unknown): void };

export type Listen = { appName: string; path: string; at: number; next(s: Snap): void; error(e: unknown): void; closed: boolean };
export type RoundListListen = { appName: string; path: string; at: number; next(s: RoundListSnap): void; error(e: unknown): void; closed: boolean };
export type SaveCall = {
  appName: string;
  request: Parameters<GameDeps["saveCard"]>[1];
  at: number;
  reply(r: Awaited<ReturnType<GameDeps["saveCard"]>>): void;
  fail(e: unknown): void;
};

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
    roundListens: [] as RoundListListen[],
    reads: [] as { path: string; at: number }[],
    refreshes: 0,
    appCheckProbes: 0,
    dropped: [] as string[],
    cleaned: [] as string[],
    cleanupOpts: [] as ({ revoked?: boolean; secret?: string } | undefined)[],
    calls: [] as Call[],
    saveCalls: [] as SaveCall[],
    commandResult: null as null | (() => CommandResponseLoose | Error),
    tokenRefreshes: 0,
    /** When set, `refreshTokens` waits for it. */
    refreshGate: null as Promise<void> | null,
    randomValue: 1,
    /** The tab's `sessionStorage`. */
    stored: new Map<string, string>(),
    uuids: 0,
    now: () => now,
    emit: (event: GameEvent) => [...(handlers.get(event) ?? [])].forEach((cb) => cb()),
    handlerCount: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
    timerCount: () => timers.size,
    open: () => fake.listens.filter((l) => !l.closed),
    listener: (kind: "views" | "rounds" | "saves" = "views") => fake.listens.filter((l) => l.path.includes(`/${kind}/`)).at(-1)!,
    allRoundsListener: () => fake.roundListens.at(-1)!,
    openAllRounds: () => fake.roundListens.filter((l) => !l.closed),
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
    listenRounds(appName, gameId, next, error) {
      const l: RoundListListen = { appName, path: `games/${gameId}/rounds`, at: now, next, error, closed: false };
      fake.roundListens.push(l);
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
    cleanup: async (gameId, options) => {
      fake.cleaned.push(gameId);
      fake.cleanupOpts.push(options);
    },
    command: (appName, request) =>
      new Promise((resolve, reject) => {
        fake.calls.push({ appName, request, at: now, reply: resolve, fail: reject });
        const r = fake.commandResult?.();
        if (r instanceof Error) reject(r);
        else if (r) resolve(r);
      }),
    saveCard: (appName, request) =>
      new Promise((resolve, reject) => {
        fake.saveCalls.push({ appName, request, at: now, reply: resolve, fail: reject });
      }),
    refreshTokens: async () => {
      fake.tokenRefreshes++;
      await fake.refreshGate;
    },
    uuid: () => `00000000-0000-4000-8000-${String(++fake.uuids).padStart(12, "0")}`,
    random: () => fake.randomValue,
    now: () => now,
    session: {
      get: (k) => fake.stored.get(k) ?? null,
      set: (k, v) => void fake.stored.set(k, v),
      remove: (k) => void fake.stored.delete(k),
      keys: () => [...fake.stored.keys()],
    },
  };
  return fake;
}
