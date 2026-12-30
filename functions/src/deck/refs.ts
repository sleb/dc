// Path helpers for the deck library (LLD 8 section 2; #265 M10 10.4): games/{gameId}/saves/{uid},
// hosts/{uid}/decks/{deckId} and the server-only per-host deck counter guard. Pure strings; the handlers and 10.5's
// claim callables share them.
import type { DeckId, GameId, Uid } from "@dc/contracts";

export const savesCollectionPath = (gameId: GameId): string => `games/${gameId}/saves`;
export const savesPath = (gameId: GameId, uid: Uid): string => `${savesCollectionPath(gameId)}/${uid}`;
export const decksCollectionPath = (uid: Uid): string => `hosts/${uid}/decks`;
export const deckPath = (uid: Uid, deckId: DeckId): string => `${decksCollectionPath(uid)}/${deckId}`;
export const deckCountPath = (uid: Uid): string => `hosts/${uid}/deckMeta/count`;
