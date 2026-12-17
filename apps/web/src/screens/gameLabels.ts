import type { MessageKey } from "../i18n/en";
import { t } from "../i18n/t";
import type { GameRecord } from "../session/registry";

const PHASE: Record<string, MessageKey> = { LOBBY: "phase.lobby", WRITING: "phase.writing", PLAYING: "phase.playing", FINISHED: "phase.finished", ENDED: "phase.ended" };
export const playerCount = (n: number): string => t(n === 1 ? "players.one" : "players.other", { n });

/** One row of the host's list; a phase this client does not know is left out. */
export function hostGameLabel(g: { roomCode: string | null; phase: string; playerCount: number }): string {
  const phase = PHASE[g.phase];
  return [g.roomCode ? t("host.room", { code: g.roomCode }) : t("host.game"), ...(phase ? [t(phase)] : []), playerCount(g.playerCount)].join(" · ");
}

/** A finished game is one whose phase is FINISHED or ENDED (#178). */
export const isFinalPhase = (phase: string): boolean => phase === "FINISHED" || phase === "ENDED";

/** What this device remembers of a game, without the phase. */
export const rememberedLabel = (g: GameRecord): string => (g.role === "host" ? t("home.hostGame") : g.name ? t("home.playingAs", { name: g.name }) : t("home.seatGame"));
