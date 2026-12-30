import { beforeEach, describe, expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { StrictMode } from "react";
import { coded, denied, fakeGameDeps, flush, missing, snap } from "../../test/fakes/fakeGameDeps";
import { parsed, raw, roundDoc, variant } from "../../test/fixtures";
import { markNeedsLink, resetSessions, sessionStore, type SessionState } from "../session/sessionStore";
import { createGameHolds, GameContext, GameSession, useGame, useGameSession } from "./GameSession";

const G = "AbCdEfGhIjKlMnOpQrSt";
const APP = `game-${G}`;
type Kind = "seat" | "host" | "spectator";
const state = () => sessionStore.get().sessions[G];
const blocked = () => sessionStore.get().blocked;
const live = (kind: Kind, secret?: string): SessionState => ({ status: "live", kind, gameId: G, appName: kind === "host" ? "[DEFAULT]" : APP, ...(secret !== undefined && { secret }) });
const seed = (s: SessionState) => sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: s } }));
beforeEach(resetSessions);

async function start(kind: Kind = "seat", setup?: (f: ReturnType<typeof fakeGameDeps>) => void, secret?: string) {
  const f = fakeGameDeps();
  setup?.(f);
  seed(live(kind, secret));
  const game = new GameSession({ gameId: G, kind, appName: kind === "host" ? "[DEFAULT]" : APP, ...(secret !== undefined && { secret }) }, f.deps);
  await flush();
  const view = () => game.store.get();
  const push = async (data: unknown, fromCache = false) => {
    f.listener().next(snap(data, fromCache));
    await flush();
  };
  const fail = async (e: unknown = coded("unavailable")) => {
    f.listener().error(e);
    await flush();
  };
  return { f, game, view, push, fail };
}
const NAME = "judging__player-submitter";

describe("listeners (LLD 7 section 4.1)", () => {
  test("T8 the listener waits for Auth, then attaches on the right app and doc id per kind", async () => {
    let restore!: () => void;
    const r = await start("seat", (f) => void (f.uidGate = new Promise<void>((done) => (restore = done))));
    expect(r.f.listens).toHaveLength(0);
    expect(r.f.refreshes).toBe(0); // a probe before Auth restores would read as a revoked seat
    restore();
    await flush();
    expect(r.f.listens.map((l) => [l.appName, l.path])).toEqual([[APP, `games/${G}/views/uid-1`]]);
    r.game.dispose();
    const host = await start("host");
    expect(host.f.listens.map((l) => [l.appName, l.path])).toEqual([["[DEFAULT]", `games/${G}/views/uid-1`]]);
    host.game.dispose();
    const watcher = await start("spectator", (f) => (f.uidValue = "anon"));
    expect(watcher.f.listens.map((l) => [l.appName, l.path])).toEqual([[APP, `games/${G}/views/spectator`]]);
  });

  test("T6 a newer schema blocks without parsing; an unreadable doc sets updateNeeded and keeps the view", async () => {
    const r = await start();
    await r.push(raw(NAME));
    await r.push({ schema: 1, nonsense: true });
    expect(r.view().updateNeeded).toBe(true);
    expect(r.view().view).toEqual(parsed(NAME).view);
    expect(blocked()).toBeNull();
    await r.push({ schema: 2, nonsense: true });
    expect(blocked()).toBe("schema");
  });

  test("T7 missing from cache waits; missing from the server is gone, and a probe cannot override it", async () => {
    const r = await start();
    r.f.listener().next(missing(true));
    expect(state()?.status).toBe("live");
    r.f.listener().next(missing(false));
    expect(state()).toEqual({ status: "gone", gameId: G });
    markNeedsLink(G, "revoked");
    expect(state()?.status).toBe("gone");
  });

  test("T7 a departed view is applied, marks the session departed, and a probe cannot override it", async () => {
    for (const [name, reason] of [["departed__removed", "removed"], ["departed__left", "left"], ["departed__gone", "gone"]] as const) {
      resetSessions();
      const r = await start();
      await r.push(raw(name));
      expect(r.view().view?.audience).toBe("departed");
      expect(state()).toEqual({ status: "departed", gameId: G, reason });
      markNeedsLink(G, "revoked");
      expect(state()?.status).toBe("departed");
      expect(r.game.signal.aborted).toBe(true);
    }
  });
});

describe("the all-rounds query (R13, LLD 7 section 4.1)", () => {
  test("T17 Over follows the collection once, merges by round, tolerates parse errors and detaches on dispose", async () => {
    const r = await start();
    await r.push(raw(NAME));
    expect(r.view().allRounds.size).toBe(0);

    r.game.followAllRounds();
    r.game.followAllRounds(); // once, however many Over mounts ask
    expect(r.f.roundListens).toHaveLength(1);
    const listener = r.f.allRoundsListener();
    expect([listener.appName, listener.path]).toEqual([APP, `games/${G}/rounds`]);

    listener.next({ docs: [snap(roundDoc(1)), snap(roundDoc(2, { redacted: true }))], fromCache: false });
    await flush();
    expect([...r.view().allRounds.entries()]).toEqual([[1, roundDoc(1)], [2, roundDoc(2, { redacted: true })]]);

    listener.next({ docs: [snap(roundDoc(1, { redacted: true }))], fromCache: false });
    await flush();
    expect(r.view().allRounds.get(1)?.redacted).toBe(true);
    expect(r.view().allRounds.has(2)).toBe(false); // a query snapshot is the whole set

    listener.next({ docs: [snap({ schema: 1, nonsense: true })], fromCache: false });
    await flush();
    expect(r.view().updateNeeded).toBe(true);
    expect([...r.view().allRounds.keys()]).toEqual([1]); // keeps the last good map

    listener.error(denied());
    await flush();
    expect(blocked()).toBeNull(); // a query error does not block Over
    expect(r.f.reads.filter((x) => x.path.includes("/rounds"))).toHaveLength(0); // no per-round one-shot read

    r.game.dispose();
    expect(listener.closed).toBe(true);
  });
});

describe("confirmation and polling (LLD 7 sections 4.1, 4.3, WC14)", () => {
  test("T9 a cached snapshot stays unconfirmed; after 8 s a server read is made and its failure is offline", async () => {
    const r = await start();
    expect(r.view().conn).toBe("connecting");
    await r.push(raw(NAME), true);
    expect([r.view().confirmed, r.view().conn]).toEqual([false, "saved"]);
    const before = r.f.reads.length;
    await r.f.advance(8000);
    expect(r.f.reads.slice(before).map((x) => x.at)).toEqual([8000]);
    expect([r.view().confirmed, r.view().conn]).toEqual([false, "offline"]);
    await r.push(raw(NAME));
    expect([r.view().confirmed, r.view().conn]).toEqual([true, "live"]);
  });

  test("T9 no 8 s read once a server snapshot arrived", async () => {
    const r = await start();
    await r.push(raw(NAME));
    const before = r.f.reads.length;
    await r.f.advance(8000);
    expect(r.f.reads).toHaveLength(before);
  });

  test("T9 a tab hidden at 8 s is confirmed once it is visible", async () => {
    const r = await start("seat", (f) => (f.isVisible = false));
    await r.push(raw(NAME), true);
    await r.f.advance(60_000);
    expect([r.f.reads.length, r.view().conn]).toEqual([0, "saved"]);
    r.f.isVisible = true;
    r.f.emit("visibility");
    await r.f.advance(8000);
    expect(r.view().conn).toBe("offline");
  });

  test("T9 with Auth slower than 8 s, the 8 s run from the listener being attached", async () => {
    let restore!: () => void;
    const r = await start("seat", (f) => void (f.uidGate = new Promise<void>((done) => (restore = done))));
    await r.f.advance(20_000);
    restore();
    await flush();
    await r.push(raw(NAME), true);
    await r.f.advance(7999);
    expect(r.view().conn).toBe("saved");
    await r.f.advance(1);
    expect(r.view().conn).toBe("offline");
  });

  test("T10 polls on mount, visible, pageshow, online and after 120 s idle, through the envelope check", async () => {
    const r = await start();
    expect(r.f.reads.map((x) => x.path)).toEqual([`games/${G}/views/uid-1`]);
    await r.push(raw(NAME));
    for (const event of ["visibility", "pageshow", "online"] as const) {
      const before = r.f.reads.length;
      r.f.emit(event);
      await flush();
      expect(r.f.reads.length - before).toBe(1);
    }
    r.f.reads.length = 0;
    await r.f.advance(119_999);
    expect(r.f.reads).toHaveLength(0);
    await r.f.advance(1);
    expect(r.f.reads).toHaveLength(1);
    r.f.readResult = () => snap(variant(NAME, { version: 11 }));
    await r.f.advance(120_000);
    expect(r.view().view?.version).toBe(11);
    r.f.readResult = () => snap({ schema: 2 });
    await r.game.resync();
    expect(blocked()).toBe("schema");
  });

  test("T10 a hidden tab does not poll; resync never rejects", async () => {
    const r = await start("seat", (f) => (f.isVisible = false));
    await r.push(raw(NAME), true);
    for (const event of ["visibility", "pageshow", "online"] as const) r.f.emit(event);
    await r.f.advance(400_000);
    expect(r.f.reads).toHaveLength(0);
    expect(r.f.open()).toHaveLength(1); // the listener stays
    r.f.readResult = () => denied();
    await r.game.resync();
  });

  test("T9 the chip follows the browser going offline and back", async () => {
    const r = await start();
    await r.push(raw(NAME));
    r.f.isOnline = false;
    r.f.emit("offline");
    expect(r.view().conn).toBe("offline");
    r.f.isOnline = true;
    r.f.emit("online");
    expect(r.view().conn).toBe("live");
  });

  test("T11 a listener error re-attaches at 1, 2, 4, 8, 16, 30, 30 s, polls every 30 s and resets on recovery", async () => {
    const r = await start();
    await r.push(raw(NAME));
    const waits: number[] = [];
    r.f.reads.length = 0;
    for (let i = 0; i < 7; i++) {
      await r.fail();
      expect(r.view().conn).toBe("reconnecting");
      const [failedAt, count] = [r.f.now(), r.f.listens.length];
      while (r.f.listens.length === count) await r.f.advance(1000);
      waits.push((r.f.listener().at - failedAt) / 1000);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30]);
    expect(r.f.reads.map((x) => x.at)).toEqual([30_000, 60_000, 90_000]);
    expect(r.f.open()).toHaveLength(1);
    await r.push(raw(NAME));
    expect(r.view().conn).toBe("live");
    await r.fail();
    const failedAt = r.f.now();
    await r.f.advance(1000);
    expect(r.f.listener().at - failedAt).toBe(1000);
  });
});

describe("seat probe and denials (LLD 7 sections 3.1, 3.3)", () => {
  test("T13 a seat watches its token and stops on dispose; host and spectator never probe", async () => {
    const seat = await start("seat");
    expect(seat.f.refreshes).toBe(1);
    seat.f.emit("visibility");
    await flush();
    expect(seat.f.refreshes).toBe(2);
    seat.game.dispose();
    seat.f.emit("visibility");
    expect(seat.f.refreshes).toBe(2);
    for (const kind of ["host", "spectator"] as const) {
      const r = await start(kind);
      r.f.emit("visibility");
      await r.fail(denied());
      expect(r.f.refreshes).toBe(0);
      r.game.dispose();
    }
  });

  test("T14 denied with App Check failing blocks the app and skips the seat probe", async () => {
    const r = await start();
    r.f.appCheckError = new Error("blocked");
    const before = r.f.refreshes;
    await r.fail(denied());
    await r.f.advance(60_000);
    expect(blocked()).toBe("appcheck");
    expect(r.f.refreshes).toBe(before);
    expect(r.f.listens).toHaveLength(1);
  });

  test("T14 denied seat: a revoked token needs a link", async () => {
    const r = await start();
    r.f.refreshError = coded("auth/user-token-expired");
    await r.fail(denied());
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "revoked" });
    expect(r.game.signal.aborted).toBe(true);
  });

  test("T14 denied seat that refreshes, or fails transiently, re-attaches and is not revoked", async () => {
    for (const error of [null, coded("auth/network-request-failed")]) {
      resetSessions();
      const r = await start();
      r.f.refreshError = error;
      await r.push(raw(NAME));
      await r.fail(denied());
      expect([state()?.status, r.view().conn]).toEqual(["live", "reconnecting"]);
      await r.f.advance(1000);
      expect(r.f.listens).toHaveLength(2);
      expect(r.f.appCheckProbes).toBe(1);
      r.game.dispose();
    }
  });

  test("T14 a denied listener stays reconnecting past the 8 s confirm: the server did answer", async () => {
    const r = await start();
    await r.push(raw(NAME), true);
    r.f.readResult = () => denied();
    await r.fail(denied());
    await r.f.advance(9000);
    expect(r.view().conn).toBe("reconnecting");
  });

  test("T14 disposed while the App Check probe is pending: no seat probe, no retry, no block", async () => {
    for (const error of [null, new Error("blocked")]) {
      resetSessions();
      const r = await start();
      let answer!: () => void;
      r.f.appCheckGate = new Promise<void>((done) => (answer = done));
      r.f.appCheckError = error;
      await r.fail(denied());
      r.game.dispose();
      const refreshes = r.f.refreshes;
      answer();
      await flush();
      expect([r.f.refreshes, r.f.timerCount(), blocked()]).toEqual([refreshes, 0, null]);
    }
  });

  test("T14 denied spectator shows unavailable and backs off", async () => {
    const r = await start("spectator");
    await r.fail(denied());
    expect(r.view().spectatorUnavailable).toBe(true);
    await r.f.advance(1000);
    expect(r.f.listens).toHaveLength(2);
  });
});

describe("dispose (LLD 7 section 2.3)", () => {
  test("T15 removes every listener and timer, aborts the signal and ignores late callbacks", async () => {
    for (const end of ["dispose", "status"] as const) {
      resetSessions();
      const r = await start();
      await r.push(variant(NAME, { resolved: 2 }));
      await r.fail();
      const listener = r.f.listener();
      if (end === "dispose") r.game.dispose();
      else markNeedsLink(G, "revoked");
      expect(r.game.signal.aborted).toBe(true);
      expect([r.f.open().length, r.f.timerCount(), r.f.handlerCount()]).toEqual([0, 0, 0]);
      const before = r.view();
      listener.next(snap(variant(NAME, { version: 20 })));
      listener.error(denied());
      r.game.applyCommandResult({ view: variant(NAME, { version: 21 }).view!, version: 21 });
      await r.game.resync();
      expect(r.view()).toBe(before);
      expect(r.f.open()).toHaveLength(0);
    }
  });

  test("T15 disposed while Auth is still restoring: nothing is ever attached", async () => {
    let restore!: () => void;
    const r = await start("seat", (f) => void (f.uidGate = new Promise<void>((done) => (restore = done))));
    r.game.dispose();
    restore();
    await flush();
    expect([r.f.listens.length, r.f.refreshes, r.f.timerCount()]).toEqual([0, 0, 0]);
  });
});

describe("hold (LLD 7 section 3.1)", () => {
  const holds = (status: SessionState | null = live("seat")) => {
    const f = fakeGameDeps();
    if (status) seed(status);
    return { f, h: createGameHolds(f.deps) };
  };

  test("T16 the app is deleted 30 s after the last release; a re-hold keeps session and app", async () => {
    const { f, h } = holds();
    const first = h.hold(G);
    const second = h.hold(G);
    const game = h.get(G)!;
    await flush();
    first();
    await f.advance(60_000);
    expect(f.dropped).toEqual([]);
    second();
    await f.advance(29_999);
    const again = h.hold(G);
    await f.advance(60_000);
    expect([f.dropped.length, h.get(G) === game, game.signal.aborted]).toEqual([0, true, false]);
    again();
    await f.advance(30_000);
    expect(f.dropped).toEqual([G]);
    expect([h.get(G), game.signal.aborted, f.open().length]).toEqual([null, true, 0]);
  });

  test("T16 the session appears when the status goes live, and a fresh one after it leaves and returns", async () => {
    const { h } = holds(null);
    h.hold(G);
    expect(h.get(G)).toBeNull();
    seed(live("host"));
    const first = h.get(G)!;
    expect([first.kind, first.appName]).toEqual(["host", "[DEFAULT]"]);
    markNeedsLink(G, "revoked");
    expect(first.signal.aborted).toBe(true);
    seed(live("seat"));
    expect(h.get(G)).not.toBe(first);
    expect(h.get(G)!.signal.aborted).toBe(false);
  });

  test("T16 a host hold drops only the game app", async () => {
    const { f, h } = holds(live("host"));
    h.hold(G)();
    await f.advance(30_000);
    expect(f.dropped).toEqual([G]);
  });

  test("T16 a confirmed seat switch while the status stays live replaces the held session", async () => {
    const seat = (playerId: string): SessionState => ({ status: "live", kind: "seat", gameId: G, appName: APP, playerId });
    const { h } = holds(seat("p_aaaaaaaa"));
    h.hold(G);
    const first = h.get(G)!;
    await flush();
    seed(seat("p_bbbbbbbb"));
    expect(h.get(G)).not.toBe(first);
    expect(first.signal.aborted).toBe(true);
    expect(h.get(G)!.signal.aborted).toBe(false);
  });

  test("T16 useGame and useGameSession read the held session, under StrictMode", async () => {
    const { f, h } = holds();
    h.hold(G);
    const game = h.get(G)!;
    await flush();
    const Probe = () => <p>{`${useGameSession().gameId} ${useGame((s) => s.view?.version ?? 0)}`}</p>;
    const v = render(<StrictMode><GameContext value={game}><Probe /></GameContext></StrictMode>);
    expect(v.container.textContent).toBe(`${G} 0`);
    await act(async () => {
      f.listener().next(snap(raw(NAME)));
      await flush();
    });
    expect(v.container.textContent).toBe(`${G} 9`);
  });
});

describe("game-local cleanup (C1, WC15, LLD 7 section 10.2)", () => {
  test("C1 a revoked seat captures the name, clears the game, and a transient probe clears nothing", async () => {
    const revoked = await start("seat", undefined, "old-secret");
    await revoked.push(raw("submitting__player-unsubmitted"));
    revoked.f.refreshError = coded("auth/user-token-expired");
    await revoked.fail(denied());
    expect(state()).toMatchObject({ status: "needsLink", gameId: G, reason: "revoked", name: "Name4" });
    expect(revoked.f.cleaned).toEqual([G]);
    expect(revoked.f.cleanupOpts).toEqual([{ revoked: true, secret: "old-secret" }]);

    const transient = await start();
    await transient.push(raw("submitting__player-unsubmitted"));
    transient.f.refreshError = coded("auth/network-request-failed");
    await transient.fail(denied());
    expect(state()?.status).toBe("live");
    expect(transient.f.cleaned).toEqual([]);
  });

  test("C1 a departed view and a missing server doc each clean once; a cached absence and a plain dispose do not", async () => {
    const departed = await start();
    await departed.push(raw("departed__left"));
    expect(departed.f.cleaned).toEqual([G]);
    departed.game.dispose();
    expect(departed.f.cleaned).toEqual([G]);

    const cached = await start();
    cached.f.listener().next(missing(true));
    await flush();
    expect(cached.f.cleaned).toEqual([]);
    cached.f.listener().next(missing(false));
    await flush();
    expect(cached.f.cleaned).toEqual([G]);

    const disposed = await start();
    disposed.game.dispose();
    expect(disposed.f.cleaned).toEqual([]);
  });
});

describe("own-doc seam (10.6 V2/V3)", () => {
  test("ownerUid waits for Auth and returns the session app's uid", async () => {
    let restore!: () => void;
    const r = await start("seat", (f) => void (f.uidGate = new Promise<void>((done) => (restore = done))));
    let settled = false;
    const pending = r.game.ownerUid().then((uid) => {
      settled = true;
      return uid;
    });
    await flush();
    expect(settled).toBe(false);
    restore();
    expect(await pending).toBe("uid-1");
    r.game.dispose();
  });

  test("listen attaches on the session app, closes on detach and on dispose, and is a no-op after dispose", async () => {
    const r = await start("seat");
    const snaps: unknown[] = [];
    const off = r.game.listen("games/x/saves/u", (s) => snaps.push(s), () => {});
    const listener = r.f.listens.at(-1)!;
    expect([listener.appName, listener.path, listener.closed]).toEqual([APP, "games/x/saves/u", false]);
    listener.next(snap({ cards: [] }));
    expect(snaps).toHaveLength(1);
    off();
    expect(listener.closed).toBe(true);
    off();
    expect(listener.closed).toBe(true);
    const off2 = r.game.listen("games/x/saves/u2", () => {}, () => {});
    const second = r.f.listens.at(-1)!;
    r.game.dispose();
    expect(second.closed).toBe(true);
    expect(typeof off2).toBe("function");
    const before = r.f.listens.length;
    r.game.listen("games/x/saves/u3", () => {}, () => {})();
    expect(r.f.listens.length).toBe(before);
  });

  test("saveCard calls the seam on the session app", async () => {
    const r = await start("host");
    const pending = r.game.saveCard({ gameId: G, text: "Card", saved: true });
    const call = r.f.saveCalls.at(-1)!;
    expect([call.appName, call.request]).toEqual(["[DEFAULT]", { gameId: G, text: "Card", saved: true }]);
    call.reply({ ok: true, sv: 1 });
    expect(await pending).toEqual({ ok: true, sv: 1 });
    r.game.dispose();
  });
});

test("own-doc timer seam: after fires on the injected clock, removes its abort listener naturally, and cancels on detach or dispose", async () => {
  const r = await start("seat");
  const signal = r.game.signal;
  const added: unknown[] = [];
  const removed: unknown[] = [];
  const realAdd = signal.addEventListener.bind(signal);
  const realRemove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type === "abort") added.push(fn);
    return realAdd(type, fn, opts);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
    if (type === "abort") removed.push(fn);
    return realRemove(type, fn, opts);
  }) as typeof signal.removeEventListener;

  const baselineTimers = r.f.timerCount();
  const allCleared = () => {
    expect(added.filter((fn) => !removed.includes(fn))).toEqual([]);
    expect([...new Set(removed)].filter((fn) => !added.includes(fn))).toEqual([]);
  };
  let fired = 0;
  const cancel = r.game.after(1000, () => fired++);
  await r.f.advance(999);
  expect(fired).toBe(0);
  await r.f.advance(1);
  expect(fired).toBe(1);
  allCleared(); // natural fire removed the abort listener
  expect(typeof cancel).toBe("function");

  let cancelled = 0;
  const cancel2 = r.game.after(1000, () => cancelled++);
  cancel2();
  cancel2();
  await r.f.advance(1000);
  expect(cancelled).toBe(0);
  allCleared();
  expect(r.f.timerCount()).toBe(baselineTimers);

  let disposed = 0;
  r.game.after(1000, () => disposed++);
  r.game.dispose();
  await r.f.advance(1000);
  expect(disposed).toBe(0);
  allCleared();
});
