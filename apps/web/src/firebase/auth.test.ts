import { expect, test } from "bun:test";
import type { FirebaseApp } from "firebase/app";
import { browserLocalPersistence, browserSessionPersistence, indexedDBLocalPersistence, type initializeAuth } from "firebase/auth";
import { authOf } from "./auth";

test("authOf initializes Auth once per app with getAuth's persistence order and no popup or redirect resolver", () => {
  const calls: { app: FirebaseApp; options: Record<string, unknown> }[] = [];
  const init = ((app: FirebaseApp, options: Record<string, unknown>) => (calls.push({ app, options }), { app })) as unknown as typeof initializeAuth;
  const a = { name: "a" } as FirebaseApp;
  const auth = authOf(a, init);
  expect(authOf(a, init)).toBe(auth);
  expect(authOf({ name: "b" } as FirebaseApp, init)).not.toBe(auth);
  expect(calls.map((c) => c.app.name)).toEqual(["a", "b"]);
  expect(Object.keys(calls[0]!.options)).toEqual(["persistence"]);
  const persistence = calls[0]!.options["persistence"] as unknown[];
  const expected = [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence];
  expect(persistence).toHaveLength(3);
  expected.forEach((p, i) => expect(persistence[i]).toBe(p));
});
