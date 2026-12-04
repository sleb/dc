// The web client's Firestore document paths under one game. The data layer keeps strings, so these are the one place the
// `games/{id}` layout (LLD 3 section 2.1) is written on the client.

export const gamePath = (gameId: string): string => `games/${gameId}`;
export const viewPath = (gameId: string, docId: string): string => `${gamePath(gameId)}/views/${docId}`;
export const roundPath = (gameId: string, n: number): string => `${gamePath(gameId)}/rounds/${n}`;
