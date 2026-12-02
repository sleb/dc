/** The seam over IndexedDB: tests use an in-memory fake, only `idbKv` touches `indexedDB`. */
export type KeyValueStore = {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
};
export type KvName = "seats" | "games" | "meta";
export function idbKv(_name: KvName): KeyValueStore {
  throw new Error("not implemented");
}
