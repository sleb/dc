// The brief view for an agent seat (issue #131): `bun scripts/playtest.ts view --brief` prints these lines instead of the
// view JSON. Pure: a loose-parsed view and the resolved rounds the CLI read in, to plain text lines. The CLI prints them
// through its redaction. Fields added after a doc was stored (`departure` #126, `pause` #129, `progress` #132) are read
// with `?? null`, so an older doc formats too. Where the web says the same thing, the words follow `apps/web/src/i18n/en.ts`
// (`round.departed.*`, `pause.*`, `progress.*`, `departed.*`, `over.*`). The live scores' `· first to N` target clause is
// brief-specific per the #148 ruling, not a web string. Card text is collapsed to one line and never truncated. #148 adds
// the target clause and any seat one win short to the live scores, the write payload shape, and the game-over block:
// sorted standings, the host-ended note (always at ENDED) and the winner when there is one, and the last resolved round.
// #174 adds the pack, pitch setting and room to the header, the pitch cap and `--seat` to printed commands, the primer
// pairings at 0 saved, local elapsed on wait lines and the judge's pointer to `Plays:`.

import type { GameViewLoose, RoundDocLoose } from "../packages/contracts/src/view";

type Live = Extract<GameViewLoose, { kind: "live" }>;
type Seat = Live["players"][number];

/** The first local sighting of the current wait, persisted by `view --brief` in the seat's `v: 1` state file (#174). */
export interface WaitSighting {
  version: number;
  turn: string;
  at: number;
}

export interface BriefInput {
  /** Resolved rounds to report, oldest first (at most a few; the CLI caps them). */
  rounds: readonly RoundDocLoose[];
  /** The seat label printed in copy-pasteable commands (#174). */
  seat: string;
  /** The local clock, for the wait line's elapsed time (#174). */
  now: number;
  /** The stored first sighting of the current wait, or null/absent when there is none (#174). */
  waitSeen?: WaitSighting | null;
  /** New rounds, older than `rounds`, that were not read (the cap): a pointer line names them. */
  older?: { from: number; to: number };
  /** The seat has no cursor yet: the rounds are headed "Last round", not "Since your last look". */
  first?: boolean;
  /** At FINISHED/ENDED, the last resolved round, when the rounds above did not include it (#148). */
  finalRound?: RoundDocLoose | null;
}

/** The game is over: the brief adds the sorted standings, the winner (or the host-ended note) and the last round. */
export const isGameOver = (phase: string): boolean => phase === "FINISHED" || phase === "ENDED";

const DEPARTED: Record<string, string> = { left: "You left", removed: "The host removed you", gone: "This game has ended for you" };
const CAUSES: Record<string, string> = { too_few_active: "too few active players", too_few_seated: "too few players seated" };
/** Turns with nothing for the seat to do, whose line carries the local elapsed wait (#174). */
const WAIT_TURNS: ReadonlySet<string> = new Set(["lobby", "ready", "submitted", "judge_wait", "wait", "sit_out", "paused"]);
/** The write turn names the shape the payload takes (LLD 1 `saveDraft`: `{red, green}`, then `finishWriting`). */
const saveDraft = (seat: string): string =>
  `command saveDraft --payload '{"red":["<noun>",…],"green":[]}' --seat ${seat}, then command finishWriting --seat ${seat}`;
/** The three write primers from the web primer (#150), duplicated copy inside the script on purpose (#174). */
const EXAMPLES = "Examples: Sticky: A melted popsicle · Overrated: The Mona Lisa · Dangerous: A slip 'n slide";

/** Whitespace, newlines included, collapsed: one card is one line. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** "Sam", "Sam and Kim", "Sam, Kim and Lee" (the web's `nameList`). */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The current wait's `(version, turn)` for a player seat, or null when this look is not a wait (#174). */
export function waitTurnOf(view: GameViewLoose): { version: number; turn: string } | null {
  if (view.kind !== "live" || view.audience !== "player") return null;
  return WAIT_TURNS.has(view.you.turn) ? { version: view.version, turn: view.you.turn } : null;
}

export function formatBrief(view: GameViewLoose, input: BriefInput): string[] {
  if (view.kind === "departed") return [DEPARTED[view.reason] ?? `You are no longer seated (${view.reason})`];
  const you = view.audience === "player" ? view.you : null;
  const youId = you?.playerId ?? null;
  const nameOf = (id: string | null): string => {
    if (id === null) return "nobody";
    if (id === youId) return "you";
    return view.players.find((p) => p.id === id)?.name ?? "a former player";
  };
  const round = view.round;
  const lines: string[] = [];
  const room = view.audience === "player" && view.you.roomCode !== "" ? view.you.roomCode : view.gameId;

  lines.push(
    [
      round === null ? null : `Round ${round.number}`,
      view.phase,
      view.settings.pack,
      `pitch ${view.settings.variants.pitch ? "on" : "off"}`,
      `room ${room}`,
      view.paused ? "paused" : null,
      `${view.resolved} resolved`,
      `v${view.version}`,
    ]
      .filter((s) => s !== null)
      .join(" · "),
  );
  if (you !== null) {
    const wait = waitTurnOf(view);
    let line = `Your turn: ${turnLine(view, you, nameOf, input.seat)}`;
    const seen = input.waitSeen ?? null;
    if (wait !== null && seen !== null && seen.version === wait.version && seen.turn === wait.turn) {
      const minutes = Math.floor((input.now - seen.at) / 60_000);
      if (Number.isFinite(minutes) && minutes >= 1) line += ` (waiting at least ${minutes}m)`;
    }
    lines.push(line);
    if (you.turn === "write") {
      const own = view.players.find((p) => p.id === you.playerId);
      const progress = own?.progress ?? null;
      const zeroSaved =
        progress !== null
          ? progress.saved.red === 0
          : own?.cardsLeft != null && you.writeTarget !== null && own.cardsLeft.red === you.writeTarget.red;
      if (zeroSaved) lines.push(EXAMPLES);
    }
  }
  if (view.paused) lines.push(pauseLine(view, youId));
  if (round !== null) {
    lines.push(`Green: ${round.green.id}: "${oneLine(round.green.text)}"`);
    if (round.judgeId !== null) {
      const judge = view.players.find((p) => p.id === round.judgeId)?.name ?? "a former player";
      lines.push(`Judge: ${judge}${round.judgeId === youId ? " (you)" : ""}`);
    }
  }
  // While the game is live: players[] order, then the target, then any seat not left or removed that is one win short (#148). At
  // FINISHED/ENDED: score order then joinOrder, the winner (or the host-ended note), and the last resolved round.
  const over = isGameOver(view.phase);
  const standings = over ? [...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder) : view.players;
  const oneAway = over ? [] : view.players.filter((p) => p.status !== "left" && p.status !== "removed" && p.score === view.target - 1).map((p) => p.name);
  const scores = standings.map((p) => `${p.name} ${p.score}${p.status === "left" || p.status === "removed" ? ` (${p.status})` : ""}`).join(" · ");
  const tail = [`first to ${view.target}`, oneAway.length > 0 ? `${nameList(oneAway)} one to win` : null].filter((s) => s !== null);
  lines.push(`Scores: ${scores} · ${tail.join(" · ")}`);
  if (over) {
    // The web's `Over` shows the ended body and the winner together, and `endGame` can leave a winnerId set (#152 review).
    // FINISHED has the winner or the host-ended note; ENDED always says the host ended it, then the winner when there is one.
    const winner = view.winnerId === null ? null : (view.players.find((p) => p.id === view.winnerId)?.name ?? "a former player");
    if (view.phase === "ENDED") lines.push("The host ended this game");
    if (winner !== null) lines.push(`Winner: ${winner}`);
    else if (view.phase !== "ENDED") lines.push("The host ended this game");
    if (input.finalRound !== undefined && input.finalRound !== null) lines.push(`Final round: ${roundLine(input.finalRound, nameOf)}`);
  }
  const writers = view.players.filter((p) => p.id !== youId && ((p.progress ?? null) !== null || p.cardsLeft !== null));
  if (writers.length > 0) lines.push(`Still writing: ${writers.map(progressLine).join(" · ")}`);
  if (round?.reveal) {
    if (round.reveal.length > 0) lines.push("Plays:", ...round.reveal.map((c) => `  ${c.submissionId}: ${oneLine(c.text)}${c.pitch === null ? "" : ` (pitch: ${oneLine(c.pitch)})`}`));
  }
  if (you !== null && you.hand.length > 0) lines.push("Hand:", ...you.hand.map((c) => `  ${c.id}: ${oneLine(c.text)}`));
  lines.push(...departureLines(view, youId));
  const older = input.older !== undefined && input.older.from <= input.older.to ? input.older : null;
  if (input.rounds.length > 0 || older !== null) {
    lines.push(input.first ? "Last round:" : "Since your last look:");
    if (older !== null) {
      lines.push(
        older.from === older.to
          ? `  Round ${older.from} also resolved; run round --n ${older.from} --seat ${input.seat}`
          : `  Rounds ${older.from}–${older.to} also resolved; run round --n <N> --seat ${input.seat}`,
      );
    }
    for (const r of input.rounds) lines.push(`  ${roundLine(r, nameOf)}`);
  }
  return lines;
}

function turnLine(view: Live, you: Extract<Live, { audience: "player" }>["you"], nameOf: (id: string | null) => string, seat: string): string {
  const round = view.round;
  const plays = (): string => {
    if (round === null) return "";
    const submitted = new Set(round.submittedBy);
    const waiting = round.expected.filter((id) => !submitted.has(id)).map(nameOf);
    const inCount = round.expected.length - waiting.length;
    return ` (${inCount} of ${round.expected.length} in${waiting.length > 0 ? `; waiting on ${waiting.join(", ")}` : ""})`;
  };
  switch (you.turn) {
    case "lobby": return "nothing yet; waiting for the host to start the game";
    case "write": {
      const own = view.players.find((p) => p.id === you.playerId);
      const progress = own?.progress ?? null;
      const owed = progress !== null ? `${progress.saved.red} of ${progress.target.red} red saved` : `${you.cardsLeft?.red ?? own?.cardsLeft?.red ?? 0} red to go`;
      return `write: ${owed} (${saveDraft(seat)})`;
    }
    // A late joiner who finished writing in PLAYING is also `ready`: nobody waits on them (the web's `ready.playing`).
    case "ready": return view.phase === "PLAYING" ? "nothing; you're in, and you'll be dealt in at the next round" : "nothing; you finished writing, waiting for the others";
    case "submit": {
      const pitch = view.settings.variants.pitch ? `,"pitch":"<why, optional, up to 140 characters>"` : "";
      return `play a card from your hand: command confirmSubmission --payload '{"cardId":"<id>"${pitch}}' --seat ${seat}`;
    }
    case "submitted": {
      const mine = you.yourSubmission === null ? "" : ` you played "${oneLine(you.yourSubmission.text)}";`;
      return `nothing;${mine} waiting for plays${plays()}`;
    }
    case "judge": return `judge round ${round?.number ?? "?"}: pick a winner with command pickWinner --payload '{"submissionId":"<id from Plays:>"}' --seat ${seat}`;
    case "judge_wait": return `nothing; waiting for ${round === null ? "the judge" : nameOf(round.judgeId)} to pick a winner`;
    case "wait":
      if (you.isJudge && round !== null) return `you are the judge for round ${round.number}; waiting for plays${plays()}`;
      return round !== null && round.reveal === null ? `nothing; waiting for plays${plays()}` : "nothing; waiting";
    case "sit_out": return "nothing; you sit out until the next round";
    case "paused": return "nothing; the game is paused";
    case "over": return view.winnerId === null ? "nothing; the game is over" : `nothing; the game is over; ${nameOf(view.winnerId)} won`;
    default: return you.turn;
  }
}

/** The web's `PauseReason`, on one line: the cause, then who or how many the table is waiting for. The viewer's own seat is never a writer to wait for;
 * alone, it is "you" (cross-step review 4868049283). */
function pauseLine(view: Live, youId: string | null): string {
  const pause = view.pause ?? null;
  if (pause === null) return "Paused";
  const writing = pause.cause === "too_few_active" ? view.players.filter((p) => p.status === "writing") : [];
  const writers = writing.filter((p) => p.id !== youId).map((p) => p.name);
  const onlyYou = writers.length === 0 && writing.length > 0 && pause.needed <= 1;
  const covered = writers.length > 0 && writers.length >= pause.needed;
  const parts = [CAUSES[pause.cause] ?? null];
  if (onlyYou) {
    parts.push("waiting for you to finish writing");
  } else if (covered) {
    parts.push(`waiting for ${nameList(writers)} to finish writing`);
  } else {
    parts.push(`waiting for ${pause.needed} more ${plural(pause.needed, "player", "players")}`);
    for (const name of writers) parts.push(`${name} is still writing`);
  }
  return `Paused: ${parts.filter((p) => p !== null).join("; ")}`;
}

/** "Name: n of m red" from `progress` (#132), or "Name: n red to go" from `cardsLeft` on an older doc; red only, as on the web. */
function progressLine(p: Seat): string {
  const progress = p.progress ?? null;
  return progress !== null ? `${p.name}: ${progress.saved.red} of ${progress.target.red} red` : `${p.name}: ${p.cardsLeft?.red ?? 0} red to go`;
}

/** The web's `departureLines`: each other seat whose departure names the open round. */
function departureLines(view: Live, youId: string | null): string[] {
  const round = view.round;
  if (round === null) return [];
  return view.players.flatMap((p) => {
    if (view.audience === "host" ? p.isHost : p.id === youId) return [];
    const d = p.departure ?? null;
    if (d === null || d.round !== round.number) return [];
    const verb = p.status === "removed" ? "was removed" : "left";
    return [`${p.name} ${verb}${d.withdrawn ? "; their card was withdrawn" : ""}`];
  });
}

function roundLine(r: RoundDocLoose, nameOf: (id: string | null) => string): string {
  const green = r.green.text === null ? "" : ` "${oneLine(r.green.text)}"`;
  const won = r.plays.find((p) => p.playerId === r.winnerId && p.cardId === r.winnerCardId);
  const text = won?.text ?? null;
  const what = r.redacted || text === null ? " (text withdrawn)" : ` with "${oneLine(text)}"${won?.pitch ? ` (pitch: ${oneLine(won.pitch)})` : ""}`;
  return `Round ${r.round}: ${nameOf(r.judgeId)} judged${green}; ${nameOf(r.winnerId)} won${what}`;
}
