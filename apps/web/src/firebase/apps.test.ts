import { expect, test } from "bun:test";
import type { FirebaseApp } from "firebase/app";
import { defaultApp, deleteGameApp, gameApp, type AppsDeps } from "./apps";

function rig() {
  const apps = new Map<string, FirebaseApp>();
  const log: string[] = [];
  /** What `delete` resolves with: set it to hold a deletion pending. */
  const gate = { deleted: Promise.resolve() };
  const deps: AppsDeps = {
    find: (n) => apps.get(n),
    create: (n) => (log.push(`create ${n}`), apps.set(n, { name: n } as FirebaseApp), apps.get(n)!),
    appCheck: (a) => void log.push(`appCheck ${a.name}`),
    firestore: (a) => void log.push(`firestore ${a.name}`),
    connect: (a) => void log.push(`connect ${a.name}`),
    delete: (a) => (apps.delete(a.name), log.push(`delete ${a.name}`), gate.deleted),
    removeNode: (id) => void log.push(`removeNode ${id}`),
  };
  return { deps, log, gate };
}

test("T22 gameApp creates game-{id} once, App Check before Firestore, and returns the same app after", () => {
  const r = rig();
  const a = gameApp("g1", r.deps);
  expect(r.log).toEqual(["create game-g1", "appCheck game-g1", "firestore game-g1", "connect game-g1"]);
  expect(gameApp("g1", r.deps)).toBe(a);
  expect(r.log).toHaveLength(4);
  expect(gameApp("g2", r.deps)).not.toBe(a);
});

test("T17 the default app is separate, with its own App Check then persistent cache, once", () => {
  const r = rig();
  gameApp("g1", r.deps);
  expect(r.log.some((l) => l.includes("[DEFAULT]"))).toBe(false);
  const d = defaultApp(r.deps);
  expect(d.name).toBe("[DEFAULT]");
  expect(r.log.slice(4)).toEqual(["create [DEFAULT]", "appCheck [DEFAULT]", "firestore [DEFAULT]", "connect [DEFAULT]"]);
  expect(defaultApp(r.deps)).toBe(d);
  expect(r.log).toHaveLength(8);
});

test("T16 deleting a game app removes it and its App Check div, never the default app; with no app it does nothing", async () => {
  const r = rig();
  await deleteGameApp("g1", r.deps);
  expect(r.log).toEqual([]);
  defaultApp(r.deps);
  const first = gameApp("g1", r.deps);
  r.log.length = 0;
  let finish!: () => void;
  r.gate.deleted = new Promise<void>((done) => (finish = done));
  const deleting = deleteGameApp("g1", r.deps);
  // Before the deletion settles: a re-created app adds its own div, which must not be the one removed.
  expect(r.log).toEqual(["delete game-g1", "removeNode fire_app_check_game-g1"]);
  expect(gameApp("g1", r.deps)).not.toBe(first);
  finish();
  await deleting;
  expect(r.log.filter((l) => l.startsWith("removeNode"))).toHaveLength(1);
});
