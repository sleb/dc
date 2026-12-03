import type { Draft, GameViewLoose, RoundDocLoose, ViewDocLoose } from "@dc/contracts";

export type ConnState = "connecting" | "live" | "saved" | "offline" | "reconnecting";
export type DraftRegion = { seq: number; draft: Draft | null };
export type GameState = {
  view: GameViewLoose | null;
  viewsRev: number;
  draftRegion: DraftRegion;
  rounds: ReadonlyMap<number, RoundDocLoose>;
  confirmed: boolean;
  conn: ConnState;
  updateNeeded: boolean;
  spectatorUnavailable: boolean;
};
export const initialGameState: GameState = {
  view: null, viewsRev: 0, draftRegion: { seq: 0, draft: null }, rounds: new Map(), confirmed: false, conn: "connecting", updateNeeded: false, spectatorUnavailable: false,
};
export type ViewSource = "cache" | "server" | "poll";
export const applyViewDoc = (s: GameState, _d: ViewDocLoose, _src: ViewSource): GameState => s;
export const applyCommandResult = (s: GameState, _r: { view: GameViewLoose; version: number }): GameState => s;
export type ConnFacts = { online: boolean; confirmFailed: boolean; errored: boolean; hasView: boolean; fromCache: boolean };
export const connState = (_f: ConnFacts): ConnState => "connecting";
