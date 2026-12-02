export type SafeStorage = { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };
export const safeLocal: SafeStorage = {
  get: () => { throw new Error("not implemented"); },
  set: () => { throw new Error("not implemented"); },
  remove: () => { throw new Error("not implemented"); },
};
export const safeSession: SafeStorage = safeLocal;
/** One builder per LLD 7 section 6.1 key, so no later step hand-writes a key string. */
export const keys = {
  hostEmail: "dc.hostEmail",
  theme: "dc.theme",
  joinPending: "dc.join.pending",
  draft: (_gameId: string): string => { throw new Error("not implemented"); },
  votes: (_gameId: string): string => { throw new Error("not implemented"); },
  selection: (_gameId: string, _round: number): string => { throw new Error("not implemented"); },
  intent: (_gameId: string, _slot: string): string => { throw new Error("not implemented"); },
};
