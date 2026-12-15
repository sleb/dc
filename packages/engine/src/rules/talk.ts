// #167: table-talk clear helper (LLD 1 8.3, 8.5): talk is a live-round field only, removed from the stored player record.
import type { Player } from "../types";

/** Drop every seat's `talk` key (absent means null in the projector; no `undefined` value is ever stored). */
export const clearTalk = (players: readonly Player[]): Player[] => players.map(({ talk: _talk, ...p }) => p);
