// The one leader rule (LLD 7 section 7.1a, #159), shared by the standings block and the seat plates: the top score among
// the seats, and a seat leads when it holds it. Nobody leads before anyone has scored. Reads `score` alone.
type Scored = { score: number };

/** The highest score, or 0: nobody is a leader before anyone has scored. */
export const topScore = (players: readonly Scored[]): number => players.reduce((max, p) => Math.max(max, p.score), 0);

/** Every seat at a non-zero top score leads, ties included. */
export const isLeader = (player: Scored, top: number): boolean => top > 0 && player.score === top;
