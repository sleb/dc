import type { KeyValueStore } from "../lib/kv";
export type Role = "host" | "seat" | "spectator";
export type SeatRecord = { secret: string; playerId: string };
/** LLD 7 section 6.1: cosmetic; the host list is rebuilt by `listGamesByHost`. */
export type GameRecord = { role: Role; name?: string; lastOpenedAt: number; lastSeenResolved: number; lastWaitingOnMe: boolean; lastSeenAt: number };
export type Registry = {
  getSeat(gameId: string): Promise<SeatRecord | undefined>;
  putSeat(gameId: string, seat: SeatRecord): Promise<void>;
  deleteSeat(gameId: string): Promise<void>;
  /** Deletes the seat only while it holds `secret` (a read then a delete, not one transaction). */
  forgetSecret(gameId: string, secret: string): Promise<void>;
  getGame(gameId: string): Promise<GameRecord | undefined>;
  putGame(gameId: string, game: GameRecord): Promise<void>;
  deleteGame(gameId: string): Promise<void>;
  /** Advances an existing record's seen resolved round; never creates a record and never moves it back. */
  markSeenResolved(gameId: string, resolved: number): Promise<void>;
  /** Every remembered game, most recently opened first. */
  listGames(): Promise<(GameRecord & { gameId: string })[]>;
};
export function createRegistry(seats: KeyValueStore, games: KeyValueStore): Registry {
  return {
    getSeat: (id) => seats.get<SeatRecord>(id),
    putSeat: (id, seat) => seats.set(id, seat),
    deleteSeat: (id) => seats.delete(id),
    forgetSecret: async (id, secret) => {
      if ((await seats.get<SeatRecord>(id))?.secret === secret) await seats.delete(id);
    },
    getGame: (id) => games.get<GameRecord>(id),
    putGame: (id, game) => games.set(id, game),
    deleteGame: (id) => games.delete(id),
    markSeenResolved: async (id, resolved) => {
      const game = await games.get<GameRecord>(id);
      if (!game || game.lastSeenResolved >= resolved) return;
      await games.set(id, { ...game, lastSeenResolved: resolved });
    },
    listGames: async () => (await games.entries<GameRecord>()).map(([gameId, g]) => ({ ...g, gameId })).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
  };
}
