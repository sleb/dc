import { createStore } from "./store";

/** The sheet over a game screen: the share sheet after a create, the save-your-link sheet after a join. The lazy Sheets
 * chunk owns its close/read helpers; this entry module holds only the shared store and the entry's openSheet. */
export type Sheet = { kind: "share"; gameId: string; roomCode: string } | { kind: "saveLink"; gameId: string; link?: string };

export const uiStore = createStore<{ sheet: Sheet | null }>({ sheet: null });
export const openSheet = (sheet: Sheet): void => uiStore.set({ sheet });
export const resetUi = (): void => uiStore.set({ sheet: null });
