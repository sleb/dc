import type { GameViewLoose } from "@dc/contracts";
import { createContext } from "react";
import type { ProbeDeps } from "../session/seatProbe";
import { createStore, type Store } from "../lib/store";
import { initialGameState, type GameState } from "./viewReducer";

export type Snap = { exists: boolean; data: unknown; fromCache: boolean };
export type GameEvent = "visibility" | "pageshow" | "online" | "offline";
/** Everything the data layer touches outside the process; `game/live.ts` binds it. */
export type GameDeps = {
  /** The signed-in uid on the named app, after Auth has restored. */
  uid(appName: string): Promise<string | null>;
  listen(appName: string, path: string, next: (s: Snap) => void, error: (e: unknown) => void): () => void;
  /** A read that must come from the server. */
  read(appName: string, path: string): Promise<Snap>;
  appCheckToken(appName: string): Promise<unknown>;
  probe: ProbeDeps;
  after(ms: number, cb: () => void): () => void;
  visible(): boolean;
  online(): boolean;
  on(event: GameEvent, cb: () => void): () => void;
  /** Deletes `game-{gameId}`, if it exists. */
  dropApp(gameId: string): Promise<void>;
};
export type GameTarget = { gameId: string; kind: "seat" | "host" | "spectator"; appName: string };

export class GameSession {
  readonly gameId: string;
  readonly kind: GameTarget["kind"];
  readonly appName: string;
  readonly store: Pick<Store<GameState>, "get" | "subscribe"> = createStore(initialGameState);
  readonly signal: AbortSignal = new AbortController().signal;
  constructor(target: GameTarget, _deps: GameDeps) {
    this.gameId = target.gameId;
    this.kind = target.kind;
    this.appName = target.appName;
  }
  applyCommandResult(_r: { view: GameViewLoose; version: number }): void {}
  resync(): Promise<void> {
    return Promise.resolve();
  }
  dispose(): void {}
}

export type GameHolds = { hold(gameId: string): () => void; get(gameId: string): GameSession | null; subscribe(listener: () => void): () => void };
export const createGameHolds = (_deps: GameDeps): GameHolds => ({ hold: () => () => {}, get: () => null, subscribe: () => () => {} });
export const GameHoldsContext = createContext<GameHolds | null>(null);
export const GameContext = createContext<GameSession | null>(null);
export function useGameSession(): GameSession {
  throw new Error("not built");
}
export function useGame<T>(_select: (s: GameState) => T): T {
  throw new Error("not built");
}
