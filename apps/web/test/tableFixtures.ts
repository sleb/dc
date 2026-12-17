// A generated table view of any size (LLD 7 section 7.1a, #158): N seats, a phase, and the layers a test needs, validated
// through the loose schema so drift in the contract fails here rather than in a component. The viewer's own hand carries a
// recognisable marker so a test can prove it never reaches the table.
import { ViewDocLooseSchema, type GameViewLoose, type ViewDocLoose } from "@dc/contracts";

export const HAND_MARKER = "SECRET-HAND";
export const SUBMISSION_MARKER = "MY-PLAYED-CARD";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
/** Player ids are `p_` and eight base-32 characters: the index picks the last one, so ids sort in join order. */
export const pid = (i: number) => `p_aaaaaaa${ALPHABET[i]}`;

export type TableViewOptions = {
  n: number;
  phase: "LOBBY" | "WRITING" | "PLAYING" | "FINISHED" | "ENDED";
  roundPhase?: "SUBMITTING" | "JUDGING";
  paused?: boolean;
  /** The pause reason (#129); read only when `paused` is true (default: `too_few_active`, needed 1). */
  pause?: { cause: "too_few_active" | "too_few_seated"; needed: number };
  /** Indices of seats that left after the lobby (status `left`, departure in round 2). */
  departed?: number[];
  audience?: "player" | "spectator" | "host";
  /** The viewer's seat (default 2, which is never the host or the judge). */
  viewerIndex?: number;
  /** The last seat joined late: status `writing` during PLAYING. */
  lateJoiner?: boolean;
  /** Indices with status `writing` during PLAYING (late joiners, for the pause reason lines). */
  writers?: number[];
  /** Seats (WRITING only) that finished writing: status `ready`, no progress unless `readyKeepsProgress` (#160). */
  ready?: number[];
  /** Ready seats keep a non-null `progress` (as a stale or partial doc might), so only the status keeps the meter off (#160). */
  readyKeepsProgress?: boolean;
  /** Replaces a writing seat's saved red count (#160); its target stays 10. */
  saved?: Record<number, number>;
  /** The viewer has played (#161): in `submittedBy`, turn `submitted`, an empty hand and a `yourSubmission` carrying `SUBMISSION_MARKER`. */
  viewerSubmitted?: boolean;
  /** Replaces the generated `players[]` entries' names (index to name). */
  names?: Record<number, string>;
  /** Seat indices in `submittedBy` (default: the fixture's one submitter, plus the viewer when `viewerSubmitted`); sorted by `joinOrder`. */
  played?: number[];
  /** The reveal order, as indices into `submittedBy` (default identity): V7 pins that arrival order and reveal order are independent. */
  revealOrder?: number[];
  /** Replaces the generated scores (index to score); a leaver's score can fall this way. */
  scores?: Record<number, number>;
  /** Indices whose departure withdrew a card (default: the leaver at index 3, as the 6.7 fixtures first had it). */
  withdrawn?: number[];
  /** Each seat's live table talk (#168): an emote id, or null to clear; unset seats are null. */
  talk?: Record<number, string | null>;
  /** Replaces the generated green card text (#190), e.g. a shipped pack's longest phrase. */
  green?: string;
  /** Replaces the generated reveal card texts in `submittedBy` order (#197), e.g. long single-word tokens. */
  revealTexts?: string[];
};

const card = (id: string) => `c_${id.padEnd(10, "0")}`.slice(0, 12);

export function tableView(o: TableViewOptions): ViewDocLoose {
  const { n, phase } = o;
  const audience = o.audience ?? "player";
  const viewer = Math.min(o.viewerIndex ?? 2, n - 1);
  const judge = 1;
  const departed = new Set(o.departed ?? []);
  const playing = phase === "PLAYING";
  const writingNow = (i: number) => phase === "WRITING" || (playing && (o.lateJoiner === true && i === n - 1 || o.writers?.includes(i) === true));
  const writingSeat = (i: number) => writingNow(i) && !departed.has(i) && !(o.ready?.includes(i) === true);
  const progressSeat = (i: number) => writingSeat(i) || (o.readyKeepsProgress === true && o.ready?.includes(i) === true && phase === "WRITING");
  const players = Array.from({ length: n }, (_, i) => ({
    id: pid(i), name: o.names?.[i] ?? `Name${i}`, joinOrder: i,
    status: departed.has(i) ? "left" : o.ready?.includes(i) === true && phase === "WRITING" ? "ready" : writingNow(i) ? "writing" : "active",
    isHost: i === 0, score: o.scores?.[i] ?? (departed.has(i) ? 0 : i % 4),
    cardsLeft: writingSeat(i) ? { red: 41 + i, green: 0 } : null,
    departure: departed.has(i) ? { round: 2, withdrawn: o.withdrawn?.includes(i) ?? i === 3 } : null,
    progress: progressSeat(i) ? { saved: { red: o.saved?.[i] ?? 3, green: 0 }, target: { red: 10, green: 0 } } : null,
    talk: o.talk?.[i] ?? null,
  }));
  const submitter = Math.min(2, n - 1) === judge ? 0 : Math.min(2, n - 1);
  const playedIdx = o.played ?? [submitter, ...(o.viewerSubmitted === true && viewer !== judge ? [viewer] : [])];
  // `submittedBy` is sorted by joinOrder (LLD 1, PJ6), so seat index order is join order here.
  const submitted = playing ? [...new Set(playedIdx.map((i) => Math.min(i, n - 1)))].sort((a, b) => a - b).map(pid) : [];
  const reveal = submitted.map((_, i) => ({ submissionId: card(`s${i}`), text: o.revealTexts?.[i] ?? `a played card ${i}`, pitch: null }));
  const revealed = (o.revealOrder ?? reveal.map((_, i) => i)).flatMap((i) => (reveal[i] === undefined ? [] : [reveal[i]!]));
  const round = playing
    ? {
        number: 2, judgeId: pid(judge), phase: o.roundPhase ?? "SUBMITTING", green: { id: card("g1"), text: o.green ?? "the green card" },
        expected: [], submittedBy: submitted,
        reveal: o.roundPhase === "JUDGING" ? revealed : null,
      }
    : null;
  const turn = phase === "LOBBY" ? "lobby" : phase === "WRITING" ? "write" : playing ? (o.paused === true ? "paused" : viewer === judge ? "wait" : o.viewerSubmitted === true ? "submitted" : "submit") : "over";
  const live = {
    kind: "live", gameId: "gameaaaaaaaaaaaaaaaa", version: 9, phase, paused: o.paused === true,
    pause: o.paused === true ? { cause: o.pause?.cause ?? "too_few_active", needed: o.pause?.needed ?? 1 } : null,
    settings: { targetOverride: null, profanity: "on", pack: "family", variants: { pitch: true, writeIn: false, redraw: false, peoplesChoice: false }, spectators: { enabled: true, vote: false } },
    target: 8, targetFrozen: phase !== "LOBBY", writeCounts: null, players, waitingOn: [], round,
    resolved: playing ? 1 : 0, winnerId: phase === "FINISHED" ? pid(0) : null, awards: null,
  };
  const hostPanel = { roomCode: "BCDF", playability: { n, target: 8, totals: { red: 0, green: 0 }, rMin: 28, gMin: 24, meets: false }, writeCountsOverride: null };
  const you = {
    playerId: pid(viewer), status: players[viewer]!.status, isHost: viewer === 0, isJudge: playing && viewer === judge, turn,
    score: players[viewer]!.score, roomCode: "BCDF",
    hand: playing && viewer !== judge && o.viewerSubmitted !== true ? Array.from({ length: 7 }, (_, i) => ({ id: card(`h${i}`), text: `${HAND_MARKER}-${i}` })) : [],
    writeTarget: null, cardsLeft: null, powerUsage: { writeIn: false, redraw: false }, yourSubmission: playing && o.viewerSubmitted === true && viewer !== judge ? { cardId: card("h0"), text: SUBMISSION_MARKER, pitch: null } : null, myVotes: {},
  };
  const view =
    audience === "player" ? { ...live, audience, you, ...(viewer === 0 ? { host: hostPanel } : {}) }
    : audience === "host" ? { ...live, audience, host: hostPanel }
    : { ...live, audience };
  return ViewDocLooseSchema.parse({ schema: 1, viewsRev: 6, gameId: live.gameId, enabled: true, version: 9, generatedAt: 1700000000000, view });
}

export const tableViewOf = (o: TableViewOptions): GameViewLoose => tableView(o).view!;
