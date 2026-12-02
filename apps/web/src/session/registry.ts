import type { KeyValueStore } from "../lib/kv";
export type Role = "host" | "seat" | "spectator";
export type SeatRecord = { secret: string; playerId: string };
export type GameRecord = { role: Role; name?: string; lastOpenedAt: number; lastSeenResolved: number; lastWaitingOnMe: boolean; lastSeenAt: number };
export type Registry = {
  getSeat(gameId: string): Promise<SeatRecord | undefined>;
  putSeat(gameId: string, seat: SeatRecord): Promise<void>;
  deleteSeat(gameId: string): Promise<void>;
  getGame(gameId: string): Promise<GameRecord | undefined>;
  putGame(gameId: string, game: GameRecord): Promise<void>;
  deleteGame(gameId: string): Promise<void>;
};
export function createRegistry(_seats: KeyValueStore, _games: KeyValueStore): Registry {
  throw new Error("not implemented");
}
