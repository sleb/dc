import type { MessageKey } from "../i18n/en";
import { t } from "../i18n/t";
import type { GameRecord } from "../session/registry";

const PHASE: Record<string, MessageKey> = { LOBBY: "phase.lobby", WRITING: "phase.writing", PLAYING: "phase.playing", FINISHED: "phase.finished", ENDED: "phase.ended" };
const PACK: Record<string, MessageKey> = { family: "settings.packFamily", adult: "settings.packAdult" };

export const playerCount = (n: number): string => t(n === 1 ? "players.one" : "players.other", { n });

/** The pack's display name; a pack id this client does not know is neutral, never mislabelled as Family. */
export const packLabel = (pack: string): string => t(PACK[pack] ?? "settings.packUnknown");

/** The one read-only pack line on the lobby and the console's lobby settings. */
export const packLine = (pack: string): string => t("settings.packLine", { pack: packLabel(pack) });

/** One row of the host's list; a phase this client does not know is left out. */
export function hostGameLabel(g: { roomCode: string | null; phase: string; playerCount: number }): string {
  const phase = PHASE[g.phase];
  return [g.roomCode ? t("host.room", { code: g.roomCode }) : t("host.game"), ...(phase ? [t(phase)] : []), playerCount(g.playerCount)].join(" · ");
}

/** A finished game is one whose phase is FINISHED or ENDED (#178). */
export const isFinalPhase = (phase: string | undefined): boolean => phase === "FINISHED" || phase === "ENDED";

/** What this device remembers of a game, without the phase. */
export const rememberedLabel = (g: GameRecord): string => (g.role === "host" ? t("home.hostGame") : g.name ? t("home.playingAs", { name: g.name }) : t("home.seatGame"));
