import { describe, expect, test } from "bun:test";
import type { Firestore } from "firebase-admin/firestore";
import { ensureHostProfile } from "./host";

// H4 (LLD 4 section 3.2): `ensureHostProfile` creates `hosts/{uid}` once — also concurrently — and never overwrites it.
// `create()` is the only writer, so a second call reads the first's `createdAt`; the shape is `{schema: 1, createdAt}`
// with no email copied. H9 proves the same against the Firestore emulator; this unit half runs without one.

interface Fake {
  db: Firestore;
  docs: Map<string, Record<string, unknown>>;
  creates: number;
}

function fakeDb(): Fake {
  const docs = new Map<string, Record<string, unknown>>();
  let creates = 0;
  const doc = (path: string) => ({
    async create(data: Record<string, unknown>): Promise<void> {
      if (docs.has(path)) throw Object.assign(new Error(`ALREADY_EXISTS: ${path}`), { code: 6 });
      docs.set(path, { ...data });
      creates += 1;
    },
    async get() {
      return { exists: docs.has(path), data: () => docs.get(path) };
    },
  });
  return { db: { doc } as unknown as Firestore, docs, get creates() { return creates; } };
}

describe("H4 ensureHostProfile", () => {
  test("H4 creates hosts/{uid} once as {schema, createdAt} and never copies an email", async () => {
    const f = fakeDb();
    expect(await ensureHostProfile(f.db, "host-1", 100)).toEqual({ hostId: "host-1", createdAt: 100 });
    expect(f.creates).toBe(1);
    expect(f.docs.get("hosts/host-1")).toEqual({ schema: 1, createdAt: 100 });
    // A later call returns the original stamp and does not rewrite the document.
    expect(await ensureHostProfile(f.db, "host-1", 200)).toEqual({ hostId: "host-1", createdAt: 100 });
    expect(f.creates).toBe(1);
    expect(f.docs.get("hosts/host-1")).toEqual({ schema: 1, createdAt: 100 });
  });

  test("H4 concurrent first calls create exactly one document and agree on createdAt", async () => {
    const f = fakeDb();
    const out = await Promise.all([ensureHostProfile(f.db, "host-2", 300), ensureHostProfile(f.db, "host-2", 300), ensureHostProfile(f.db, "host-2", 300)]);
    expect(out).toEqual([
      { hostId: "host-2", createdAt: 300 },
      { hostId: "host-2", createdAt: 300 },
      { hostId: "host-2", createdAt: 300 },
    ]);
    expect(f.creates).toBe(1);
    expect([...f.docs.keys()]).toEqual(["hosts/host-2"]);
  });

  test("H4 distinct hosts get distinct documents", async () => {
    const f = fakeDb();
    await ensureHostProfile(f.db, "host-a", 1);
    await ensureHostProfile(f.db, "host-b", 2);
    expect([...f.docs.keys()].sort()).toEqual(["hosts/host-a", "hosts/host-b"]);
  });
});
