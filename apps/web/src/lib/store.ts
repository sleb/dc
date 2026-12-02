export type Store<S> = {
  get(): S;
  set(patch: Partial<S> | ((s: S) => S)): void;
  subscribe(listener: () => void): () => void;
};
export function createStore<S extends object>(_initial: S): Store<S> {
  throw new Error("not implemented");
}
export function useStore<S, T>(_store: Store<S>, _select: (s: S) => T): T {
  throw new Error("not implemented");
}
