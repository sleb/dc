// Path helpers for the deck library (LLD 8 section 2; #265 M10 10.4, #266 M10 10.5):
// games/{gameId}/saves/{uid}, hosts/{uid}/decks/{deckId}, the server-only per-host deck counter guard and the
// server-only claim document claims/{sha256(ticket)}. Pure strings; the handlers share them.
import type { DeckId, GameId, Uid } from "@dc/contracts";

export const savesCollectionPath = (gameId: GameId): string => `games/${gameId}/saves`;
export const savesPath = (gameId: GameId, uid: Uid): string => `${savesCollectionPath(gameId)}/${uid}`;
export const decksCollectionPath = (uid: Uid): string => `hosts/${uid}/decks`;
export const deckPath = (uid: Uid, deckId: DeckId): string => `${decksCollectionPath(uid)}/${deckId}`;
export const deckCountPath = (uid: Uid): string => `hosts/${uid}/deckMeta/count`;
export const claimPath = (hash: string): string => `claims/${hash}`;
