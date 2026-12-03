import { expect, test } from "bun:test";
import type { FirebaseApp } from "firebase/app";
import { defaultApp, gameApp, type AppsDeps } from "./apps";

function rig() {
  const apps = new Map<string, FirebaseApp>();
  const log: string[] = [];
  const deps: AppsDeps = {
    find: (n) => apps.get(n),
    create: (n) => (log.push(`create ${n}`), apps.set(n, { name: n } as FirebaseApp), apps.get(n)!),
    appCheck: (a) => void log.push(`appCheck ${a.name}`),
    firestore: (a) => void log.push(`firestore ${a.name}`),
  };
  return { deps, log };
}

test("T22 gameApp creates game-{id} once, App Check before Firestore, and returns the same app after", () => {
  const r = rig();
  const a = gameApp("g1", r.deps);
  expect(r.log).toEqual(["create game-g1", "appCheck game-g1", "firestore game-g1"]);
  expect(gameApp("g1", r.deps)).toBe(a);
  expect(r.log).toHaveLength(3);
  expect(gameApp("g2", r.deps)).not.toBe(a);
});

test("T23 the default app is separate: App Check only, and no game session ever creates or touches it", () => {
  const r = rig();
  gameApp("g1", r.deps);
  expect(r.log.some((l) => l.includes("[DEFAULT]"))).toBe(false);
  const d = defaultApp(r.deps);
  expect(d.name).toBe("[DEFAULT]");
  expect(r.log.slice(3)).toEqual(["create [DEFAULT]", "appCheck [DEFAULT]"]);
  expect(defaultApp(r.deps)).toBe(d);
});
