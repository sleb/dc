import { beforeEach, describe, expect, test } from "bun:test";
import { fakeGameDeps, flush, missing, snap } from "../../test/fakes/fakeGameDeps";
import { roundDoc, variant } from "../../test/fixtures";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { GameSession } from "./GameSession";

const G = "AbCdEfGhIjKlMnOpQrSt";
const APP = `game-${G}`;
const NAME = "judging__player-submitter";
beforeEach(resetSessions);

async function start(resolved: number) {
  const f = fakeGameDeps();
  sessionStore.set((r) => ({ ...r, sessions: { [G]: { status: "live", kind: "seat", gameId: G, appName: APP } } }));
  const game = new GameSession({ gameId: G, kind: "seat", appName: APP }, f.deps);
  await flush();
  f.listener().next(snap(variant(NAME, { resolved, version: 9 })));
  await flush();
  const rounds = () => f.listens.filter((l) => l.path.includes("/rounds/"));
  const openRounds = () => rounds().filter((l) => !l.closed).map((l) => l.path);
  const roundReads = () => f.reads.filter((r) => r.path.includes("/rounds/"));
  return { f, game, rounds, openRounds, roundReads };
}
const path = (n: number) => `games/${G}/rounds/${n}`;

describe("rounds (LLD 7 section 4.1, F6')", () => {
  test("T12 no listener until a round is resolved; it then moves with `resolved`, from a snapshot or a command", async () => {
    const r = await start(0);
    expect(r.rounds()).toHaveLength(0);
    r.f.listener().next(snap(variant(NAME, { resolved: 1, version: 10 })));
    expect(r.openRounds()).toEqual([path(1)]);
    r.f.listener().next(snap(variant(NAME, { resolved: 1, version: 11 })));
    expect(r.rounds()).toHaveLength(1);
    r.game.applyCommandResult({ view: variant(NAME, { resolved: 2, version: 12 }).view!, version: 12 });
    expect(r.openRounds()).toEqual([path(2)]);
  });

  test("T12 the delivered doc lands in the store and its redacted rewrite replaces it", async () => {
    const r = await start(1);
    r.f.listener("rounds").next(snap(roundDoc(1)));
    expect(r.game.store.get().rounds.get(1)).toEqual(roundDoc(1));
    r.f.listener("rounds").next(snap({ ...roundDoc(1), redacted: true }));
    expect(r.game.store.get().rounds.get(1)?.redacted).toBe(true);
    await r.f.advance(20_000);
    expect(r.roundReads()).toHaveLength(0);
  });

  test("T12 a missing doc is read from the server at 3 s and 10 s", async () => {
    const r = await start(1);
    r.f.listener("rounds").next(missing(true));
    await r.f.advance(2999);
    expect(r.roundReads()).toHaveLength(0);
    r.f.readResult = (p) => (p === path(1) ? missing() : new Error("view"));
    await r.f.advance(60_000);
    expect(r.roundReads().map((x) => x.at)).toEqual([3000, 10_000]);
    const second = await start(1);
    second.f.readResult = () => snap(roundDoc(1));
    await second.f.advance(3000);
    expect(second.game.store.get().rounds.get(1)).toEqual(roundDoc(1));
    await second.f.advance(60_000);
    expect(second.roundReads()).toHaveLength(1);
  });

  test("T12 a re-read the listener overtook is dropped, not applied over the newer doc", async () => {
    const r = await start(1);
    let answer!: (s: ReturnType<typeof snap>) => void;
    r.f.readResult = () => new Promise<ReturnType<typeof snap>>((resolve) => (answer = resolve)) as never;
    await r.f.advance(3000);
    r.f.listener("rounds").next(snap({ ...roundDoc(1), redacted: true }));
    answer(snap(roundDoc(1)));
    await flush();
    expect(r.game.store.get().rounds.get(1)?.redacted).toBe(true);
  });

  test("T12 a newer round schema blocks; an unreadable round sets updateNeeded; a failed listener is retried", async () => {
    const r = await start(1);
    r.f.listener("rounds").next(snap({ schema: 1 }));
    expect(r.game.store.get().updateNeeded).toBe(true);
    r.f.listener("rounds").next(snap({ schema: 2 }));
    expect(sessionStore.get().blocked).toBe("schema");
    r.f.listener("rounds").error(new Error("unavailable"));
    r.f.listener().next(snap(variant(NAME, { resolved: 1, version: 10 })));
    expect(r.rounds()).toHaveLength(2);
  });

  test("T12 dispose stops the round listener and its re-reads", async () => {
    const r = await start(1);
    r.game.dispose();
    await r.f.advance(60_000);
    expect([r.openRounds().length, r.roundReads().length]).toEqual([0, 0]);
  });
});
