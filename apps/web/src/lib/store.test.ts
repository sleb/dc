import { expect, test } from "bun:test";
import { createStore } from "./store";

test("store: get, patch and updater set, subscribe notifies, unsubscribe stops it", () => {
  const s = createStore({ a: 1, b: 2 });
  let n = 0;
  const off = s.subscribe(() => n++);
  s.set({ a: 5 });
  expect(s.get()).toEqual({ a: 5, b: 2 });
  s.set((x) => ({ ...x, b: x.b + 1 }));
  expect(s.get()).toEqual({ a: 5, b: 3 });
  expect(n).toBe(2);
  off();
  s.set({ a: 9 });
  expect(n).toBe(2);
});
