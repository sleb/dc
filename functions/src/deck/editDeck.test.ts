import { describe, expect, test } from "bun:test";
import { MAX_DECKS } from "@dc/contracts";
import type { DeckId, Uid } from "@dc/contracts";
import { RejectionError } from "../api/reject";
import { editDeckWrite, storedCount } from "./editDeck";
import type { EditDeckBody } from "./editDeck";
import { deckPath } from "./refs";

// U2 (LLD 8 sections 2 and 4, #265 review): editDeck create's MAX_DECKS cap must hold under optimistic contention, where
// a collection query does not conflict with a concurrent phantom insert. The fake Firestore models production optimistic
// transactions: it conflicts on documents read and written, never on a queried collection gaining a new document. A
// per-host guard/counter document read and written with the new deck serializes creates and keeps the count exact across
// deletes.

const UID = "host-sentinel-review" as Uid;
const NOW = 1_000;
const GUARD_PATH = `hosts/${UID}/deckMeta/count`;
const seededDecks = (n: number): DeckId[] => Array.from({ length: n }, (_, i) => `seedDeck${String(i).padStart(12, "0")}` as DeckId);

type Target = { kind: "doc"; path: string } | { kind: "collection"; path: string };
type Write = { op: "set"; path: string; data: Record<string, unknown> } | { op: "delete"; path: string };

class OptimisticDb {
  readonly store = new Map<string, Record<string, unknown>>();
  private readonly versions = new Map<string, number>();
  private seq = 0;

  constructor(initialDecks: number, guard?: unknown) {
    for (const id of seededDecks(initialDecks)) {
      this.store.set(deckPath(UID, id), { name: `seeded-${id}`, cards: [], createdAt: 1, updatedAt: 1 });
    }
    if (guard !== undefined) this.store.set(GUARD_PATH, { count: guard });
  }

  doc(path: string): Target {
    return { kind: "doc", path };
  }

  collection(path: string) {
    return {
      kind: "collection" as const,
      path,
      doc: (): Target & { id: string } => {
        const id = `autoDeck${String(++this.seq).padStart(12, "0")}` as DeckId;
        return { kind: "doc" as const, path: `${path}/${id}`, id };
      },
    };
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reads = new Map<string, number>();
      const writes: Write[] = [];
      const tx = {
        get: (target: Target) => {
          if (target.kind === "doc") {
            reads.set(target.path, this.versions.get(target.path) ?? 0);
            return Promise.resolve({ exists: this.store.has(target.path), data: () => this.store.get(target.path) });
          }
          // Query reads see the current documents but, like production optimistic transactions, do not conflict with a
          // concurrent insert into the matched collection (the phantom not returned by the snapshot).
          const prefix = `${target.path}/`;
          const docs = [...this.store.entries()]
            .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
            .map(([path, data]) => ({ id: path.slice(prefix.length), exists: true, data: () => data }));
          return Promise.resolve({ size: docs.length, docs });
        },
        set: (ref: Target, data: Record<string, unknown>) => void writes.push({ op: "set", path: ref.path, data }),
        delete: (ref: Target) => void writes.push({ op: "delete", path: ref.path }),
      };
      const out = await fn(tx);
      if ([...reads].some(([path, version]) => (this.versions.get(path) ?? 0) !== version)) continue;
      for (const w of writes) {
        this.versions.set(w.path, (this.versions.get(w.path) ?? 0) + 1);
        if (w.op === "set") this.store.set(w.path, w.data);
        else this.store.delete(w.path);
      }
      return out;
    }
    throw new Error("ABORTED: too much contention");
  }

  decks(uid: Uid = UID): string[] {
    const prefix = `hosts/${uid}/decks/`;
    return [...this.store.keys()].filter((path) => path.startsWith(prefix));
  }
}

describe("U2 editDeck create guard and counter", () => {
  test("storedCount accepts only a non-negative safe integer count and rejects malformed bodies", () => {
    expect(storedCount({ count: 0 })).toBe(0);
    expect(storedCount({ count: 20 })).toBe(20);
    for (const body of [undefined, null, 1, "x", [], {}, { count: -1 }, { count: 1.5 }, { count: "2" }, { count: Number.NaN }, { count: Infinity }, { count: null }]) {
      expect(storedCount(body)).toBeNull();
    }
  });

  test("delete of a seeded deck with no counter seeds the counter from the collection", async () => {
    const db = new OptimisticDb(3);
    const id = seededDecks(3)[0];
    if (id === undefined) throw new Error("expected a seeded deck");
    expect(await editDeckWrite(db as never, UID, { type: "delete", deckId: id }, NOW)).toEqual({ ok: true });
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 2 });
    expect(db.decks()).toHaveLength(2);
  });

  test("a malformed counter is seeded from the collection on create and delete", async () => {
    const createDb = new OptimisticDb(2, "oops");
    const created = await editDeckWrite(createDb as never, UID, { type: "create", name: "DECK-SENTINEL-counter" }, NOW);
    expect(created.ok).toBe(true);
    expect(createDb.store.get(GUARD_PATH)).toEqual({ count: 3 });

    const deleteDb = new OptimisticDb(3, -1);
    const id = seededDecks(3)[0];
    if (id === undefined) throw new Error("expected a seeded deck");
    expect(await editDeckWrite(deleteDb as never, UID, { type: "delete", deckId: id }, NOW)).toEqual({ ok: true });
    expect(deleteDb.store.get(GUARD_PATH)).toEqual({ count: 2 });
    expect(deleteDb.decks()).toHaveLength(2);
  });

  test("two concurrent creates at MAX_DECKS - 1 cannot exceed the cap: one wins, one INVALID_ARGUMENT, guard count is MAX_DECKS", async () => {
    const db = new OptimisticDb(MAX_DECKS - 1);
    const results = await Promise.allSettled([
      editDeckWrite(db as never, UID, { type: "create", name: "DECK-SENTINEL-a" }, NOW),
      editDeckWrite(db as never, UID, { type: "create", name: "DECK-SENTINEL-b" }, NOW),
    ]);
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<EditDeckBody> => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RejectionError);
    expect((rejected[0]?.reason as RejectionError).reason).toBe("INVALID_ARGUMENT");
    expect(db.decks()).toHaveLength(MAX_DECKS);
    expect(db.store.get(GUARD_PATH)).toEqual({ count: MAX_DECKS });
  });

  test("create seeds an absent counter from the existing decks and delete decrements it to zero without going negative", async () => {
    const db = new OptimisticDb(2);
    const created = await editDeckWrite(db as never, UID, { type: "create", name: "DECK-SENTINEL-new" }, NOW);
    expect(created.ok).toBe(true);
    if (!created.ok || !("deckId" in created)) throw new Error("create did not return a deck id");
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 3 });

    const [first, second] = seededDecks(2);
    if (first === undefined || second === undefined) throw new Error("expected two seeded decks");
    expect(await editDeckWrite(db as never, UID, { type: "delete", deckId: first }, NOW)).toEqual({ ok: true });
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 2 });
    expect(await editDeckWrite(db as never, UID, { type: "delete", deckId: second }, NOW)).toEqual({ ok: true });
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 1 });
    expect(await editDeckWrite(db as never, UID, { type: "delete", deckId: created.deckId }, NOW)).toEqual({ ok: true });
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 0 });

    const again = await editDeckWrite(db as never, UID, { type: "create", name: "DECK-SENTINEL-again" }, NOW);
    expect(again.ok).toBe(true);
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 1 });
    expect(db.decks()).toHaveLength(1);
  });

  test("a missing deck delete is NOT_FOUND and leaves the guard untouched", async () => {
    const db = new OptimisticDb(1, 1);
    const missing = "z".repeat(20) as DeckId;
    const failure = await editDeckWrite(db as never, UID, { type: "delete", deckId: missing }, NOW).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(RejectionError);
    expect((failure as RejectionError).reason).toBe("NOT_FOUND");
    expect(db.store.get(GUARD_PATH)).toEqual({ count: 1 });
  });
});
