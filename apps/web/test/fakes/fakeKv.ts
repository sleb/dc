import type { KeyValueStore } from "../../src/lib/kv";

export function memoryKv(): KeyValueStore & { keys(): string[]; dump(): string } {
  const m = new Map<string, unknown>();
  return {
    get: async <T,>(k: string) => m.get(k) as T | undefined,
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    entries: async <T,>() => [...m] as [string, T][],
    keys: () => [...m.keys()],
    dump: () => JSON.stringify([...m]),
  };
}
