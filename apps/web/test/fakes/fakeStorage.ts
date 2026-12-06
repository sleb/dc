import type { SafeStorage } from "../../src/lib/storage";

export function memoryStorage(): SafeStorage & { dump(): string } {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
    keys: () => [...m.keys()],
    dump: () => JSON.stringify([...m]),
  };
}
