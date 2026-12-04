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
