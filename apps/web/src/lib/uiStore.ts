import { createStore, useStore } from "./store";

/** The sheet over a game screen: the share sheet after a create, the save-your-link sheet after a join. */
export type Sheet = { kind: "share"; gameId: string; roomCode: string } | { kind: "saveLink"; gameId: string; link?: string };

export const uiStore = createStore<{ sheet: Sheet | null }>({ sheet: null });
export const openSheet = (sheet: Sheet): void => uiStore.set({ sheet });
export const closeSheet = (): void => uiStore.set({ sheet: null });
export const resetUi = closeSheet;
export const useSheet = (): Sheet | null => useStore(uiStore, (s) => s.sheet);
