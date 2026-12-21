import { h, type LazyKey } from "../i18n/lazyCopy";
import type { GameRecord } from "../session/registry";

const PHASE: Record<string, LazyKey> = { LOBBY: "phase.lobby", WRITING: "phase.writing", PLAYING: "phase.playing", FINISHED: "phase.finished", ENDED: "phase.ended" };
export const playerCount = (n: number): string => h(n === 1 ? "players.one" : "players.other", { n });

/** One row of the host's list; a phase this client does not know is left out. */
export function hostGameLabel(g: { roomCode: string | null; phase: string; playerCount: number }): string {
  const phase = PHASE[g.phase];
  return [g.roomCode ? h("host.room", { code: g.roomCode }) : h("host.game"), ...(phase ? [h(phase)] : []), playerCount(g.playerCount)].join(" · ");
}

/** A finished game is one whose phase is FINISHED or ENDED (#178). */
export const isFinalPhase = (phase: string): boolean => phase === "FINISHED" || phase === "ENDED";

/** What this device remembers of a game, without the phase. */
export const rememberedLabel = (g: GameRecord): string => (g.role === "host" ? h("home.hostGame") : g.name ? h("home.playingAs", { name: g.name }) : h("home.seatGame"));
