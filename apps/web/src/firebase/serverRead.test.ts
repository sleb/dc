import { expect, test } from "bun:test";
import type { DocumentReference, Firestore } from "firebase/firestore";
import { serverGet } from "./serverRead";

// What matters is the path taken: `getDocFromServer` is answered by an active listener without a round trip, a
// transaction read is not (emulator probe on issue #46; 5.4 repeats it end to end).
test("T10 a server read is a transaction get on the document's own Firestore", async () => {
  const firestore = {} as Firestore;
  const ref = { firestore } as DocumentReference;
  const seen: unknown[] = [];
  const run = (async (db, update) => {
    seen.push(db);
    return update({ get: async (r: unknown) => (seen.push(r), "snapshot") } as never);
  }) as Parameters<typeof serverGet>[1];
  expect((await serverGet(ref, run)) as unknown).toBe("snapshot");
  expect(seen[0]).toBe(firestore);
  expect(seen[1]).toBe(ref);
});

// The SDK commits whenever the callback resolves, and that commit verifies each read document: one that changed since
// the read fails it with a logged 400 (#284).
test("T10 a server read never reaches the commit step", async () => {
  const ref = { firestore: {} } as DocumentReference;
  let commits = 0;
  const run = (async (_db, update) => {
    const result = await update({ get: async () => "snapshot" } as never);
    commits++;
    return result;
  }) as Parameters<typeof serverGet>[1];
  expect((await serverGet(ref, run)) as unknown).toBe("snapshot");
  expect(commits).toBe(0);
});

test("T10 a failed server read rejects with the error it got", async () => {
  const ref = { firestore: {} } as DocumentReference;
  const failure = new Error("permission-denied");
  const run = (async (_db, update) => update({ get: async () => Promise.reject(failure) } as never)) as Parameters<typeof serverGet>[1];
  await expect(serverGet(ref, run)).rejects.toBe(failure);
});
