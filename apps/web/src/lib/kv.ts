/** The seam over IndexedDB: tests use an in-memory fake, only `idbKv` touches `indexedDB` (proven by the end-to-end specs). */
export type KeyValueStore = {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  entries<T>(): Promise<[string, T][]>;
};
export type KvName = "seats" | "games" | "meta";
const NAMES: KvName[] = ["seats", "games", "meta"];

let opened: Promise<IDBDatabase> | undefined;
const open = () =>
  (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("dc", 1);
    req.onupgradeneeded = () => NAMES.forEach((n) => req.result.createObjectStore(n));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  }));

async function run<T>(name: KvName, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const req = op(tx.objectStore(name));
    // Settle on the transaction, not the request: a write can still abort at commit (over quota).
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error ?? new Error("indexedDB transaction aborted"));
  });
}

export function idbKv(name: KvName): KeyValueStore {
  return {
    get: <T,>(key: string) => run<T | undefined>(name, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>),
    set: async (key, value) => void (await run(name, "readwrite", (s) => s.put(value, key))),
    delete: async (key) => void (await run(name, "readwrite", (s) => s.delete(key))),
    entries: async <T,>() => {
      // A cursor reads keys and values in one transaction.
      const out: [string, T][] = [];
      await run(name, "readonly", (s) => {
        const req = s.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) (out.push([String(cursor.key), cursor.value as T]), cursor.continue());
        };
        return req;
      });
      return out;
    },
  };
}
