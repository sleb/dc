import { useSyncExternalStore } from "react";

export type Store<S> = {
  get(): S;
  set(patch: Partial<S> | ((s: S) => S)): void;
  subscribe(listener: () => void): () => void;
};

/** A tiny external store (LLD 7 section 2.3): no library, `useStore` reads it with a selector. */
export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      state = typeof patch === "function" ? patch(state) : { ...state, ...patch };
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export function useStore<S, T>(store: Pick<Store<S>, "get" | "subscribe">, select: (s: S) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
