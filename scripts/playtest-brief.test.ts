import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { RoundDocLooseSchema, ViewDocLooseSchema } from "../packages/contracts/src/view";
import type { GameViewLoose, RoundDocLoose } from "../packages/contracts/src/view";
import { formatBrief, waitTurnOf } from "./playtest-brief";
import type { WaitSighting } from "./playtest-brief";

// B1 to B9 (issue #131): the pure formatter behind `view --brief`. Every view here is a projector fixture, parsed with the
// loose schema exactly as the CLI parses what it reads, and edited only where a case needs a field the fixtures lack.

type Live = Extract<GameViewLoose, { kind: "live" }>;

const fixture = (name: string): GameViewLoose => {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "../packages/contracts/fixtures/views", `${name}.json`), "utf8")) as unknown;
  const view = ViewDocLooseSchema.parse(raw).view;
  if (view === null) throw new Error(`${name} has no view`);
  return view;
};
const live = (name: string): Live => fixture(name) as Live;
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const brief = (view: GameViewLoose, rounds: RoundDocLoose[] = [], extra: Partial<Parameters<typeof formatBrief>[1]> = {}): string[] => formatBrief(view, { rounds, seat: "s1", now: NOW, ...extra });
const lineOf = (lines: string[], prefix: string): string | undefined => lines.find((l) => l.startsWith(prefix));
const turnOf = (view: GameViewLoose): string => lineOf(brief(view), "Your turn:") ?? "(none)";

const roundDoc = (over: Record<string, unknown>): RoundDocLoose =>
  RoundDocLooseSchema.parse({
    schema: 1, round: 1, judgeId: "p_aaaaaaab", winnerId: "p_aaaaaaac", winnerCardId: "c_0000000001", green: { id: "c_0000000900", text: "the green card" },
    plays: [{ playerId: "p_aaaaaaac", cardId: "c_0000000001", text: "a single\n  wet sock", pitch: "it squelches" }, { playerId: "p_aaaaaaad", cardId: "c_0000000002", text: "other", pitch: null }],
    absent: [], resolvedAt: 0, redacted: false, ...over,
  });

// ---------------------------------------------------------------------------------------------------------------------
// B1: the phase line
// ---------------------------------------------------------------------------------------------------------------------

test("B1 the first line is the round, the phase, the resolved count and the version", () => {
  expect(brief(fixture("submitting__judge"))[0]).toBe("Round 2 · PLAYING · family · pitch on · room BCDF · 1 resolved · v9");
  expect(brief(fixture("writing__player-writer"))[0]).toBe("WRITING · family · pitch off · room BCDF · 0 resolved · v12");
  expect(brief(fixture("paused__judge"))[0]).toBe("Round 1 · PLAYING · family · pitch off · room BCDF · paused · 0 resolved · v9");
});

// ---------------------------------------------------------------------------------------------------------------------
// B2: the turn line, for every YOU_TURNS value
// ---------------------------------------------------------------------------------------------------------------------

test("B2 a judge whose view says wait reads as waiting to judge, with counts and names, never a bare wait", () => {
  const turn = turnOf(fixture("submitting__judge"));
  expect(turn).toBe("Your turn: you are the judge for round 2; waiting for plays (2 of 4 in; waiting on Name0, Name4)");
  expect(turn).not.toMatch(/^Your turn: wait/);
});

test("B2 a judge with the cards revealed gets the pickWinner command and every play as id: text (pitch)", () => {
  const lines = brief(fixture("judging__judge"));
  expect(lineOf(lines, "Your turn:")).toBe(`Your turn: judge round 1: pick a winner with command pickWinner --payload '{"submissionId":"<id from Plays:>"}' --seat s1`);
  const at = lines.indexOf("Plays:");
  expect(at).toBeGreaterThan(0);
  expect(lines.slice(at + 1, at + 4)).toEqual([
    "  c_000000008i: card c_000000008i (pitch: PITCH-P3)",
    "  c_000000005q: card c_000000005q",
    "  c_00000000ba: card c_00000000ba",
  ]);
});

test("B2 the other turns: lobby, write, ready, submit, submitted, judge_wait, wait, sit_out, paused, over and an unknown one", () => {
  expect(turnOf(fixture("lobby__player"))).toBe("Your turn: nothing yet; waiting for the host to start the game");
  expect(turnOf(fixture("writing__player-writer"))).toBe(`Your turn: write: 0 of 10 red saved (command saveDraft --payload '{"red":["<noun>",…],"green":[]}' --seat s1, then command finishWriting --seat s1)`);
  expect(turnOf(fixture("writing__player-finished"))).toBe("Your turn: nothing; you finished writing, waiting for the others");
  expect(turnOf(fixture("submitting__player-unsubmitted"))).toMatch(/^Your turn: play a card from your hand: command confirmSubmission --payload '\{"cardId":"<id>"/);
  expect(turnOf(fixture("submitting__player-submitted"))).toMatch(/^Your turn: nothing; you played ".+"; waiting for plays \(\d+ of \d+ in; waiting on .+\)$/);
  expect(turnOf(fixture("judging__player-submitter"))).toBe("Your turn: nothing; waiting for Name1 to pick a winner");
  expect(turnOf(fixture("submitting__player-sitting-out"))).toBe("Your turn: nothing; you sit out until the next round");
  expect(turnOf(fixture("paused__judge"))).toBe("Your turn: nothing; the game is paused");
  expect(turnOf(fixture("finished__player"))).toBe("Your turn: nothing; the game is over; Name2 won");
  expect(turnOf(fixture("finished__winner"))).toBe("Your turn: nothing; the game is over; you won");
  expect(turnOf(fixture("ended__player"))).toBe("Your turn: nothing; the game is over");
  const notJudge = live("submitting__judge");
  const plainWait = { ...notJudge, you: { ...(notJudge as Extract<Live, { audience: "player" }>).you, isJudge: false } } as GameViewLoose;
  expect(turnOf(plainWait)).toBe("Your turn: nothing; waiting for plays (2 of 4 in; waiting on Name0, Name4)");
  const future = { ...notJudge, you: { ...(notJudge as Extract<Live, { audience: "player" }>).you, turn: "dance" } } as GameViewLoose;
  expect(turnOf(future)).toBe("Your turn: dance");
});

test("B2 ready in WRITING waits for the others; ready in PLAYING (a late joiner who finished writing) is dealt in next round", () => {
  expect(turnOf(fixture("writing__player-finished"))).toBe("Your turn: nothing; you finished writing, waiting for the others");
  const v = live("submitting__player-late-joiner-writing") as Extract<Live, { audience: "player" }>;
  const ready = { ...v, you: { ...v.you, status: "ready", turn: "ready" } } as GameViewLoose;
  expect(turnOf(ready)).toBe("Your turn: nothing; you're in, and you'll be dealt in at the next round");
});

test("B2 a write turn on a doc without progress falls back to the cards left", () => {
  const v = live("writing__player-writer");
  const old = { ...v, players: v.players.map((p) => ({ ...p, progress: null })) } as GameViewLoose;
  expect(turnOf(old)).toBe(`Your turn: write: 10 red to go (command saveDraft --payload '{"red":["<noun>",…],"green":[]}' --seat s1, then command finishWriting --seat s1)`);
});

// ---------------------------------------------------------------------------------------------------------------------
// B3: green card, judge, scores, hand
// ---------------------------------------------------------------------------------------------------------------------

test("B3 green card, judge by name (you marked), scores by name in players[] order, hand as id: text", () => {
  const lines = brief(fixture("submitting__judge"));
  expect(lineOf(lines, "Green:")).toBe('Green: c_00000000p0: "the green card"');
  expect(lineOf(lines, "Judge:")).toBe("Judge: Name1 (you)");
  expect(lineOf(lines, "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 1 · Name3 0 · Name4 0 · first to 8");
  const at = lines.indexOf("Hand:");
  expect(lines[at + 1]).toBe("  c_000000002s: card c_000000002s");
  expect(lineOf(brief(fixture("submitting__player-unsubmitted")), "Judge:")).toMatch(/^Judge: Name\d$/);
});

// B3a (#148): the live scores always end with the target; players[] order is kept while the game is live.
test("B3a every live phase names the target and keeps players[] order", () => {
  expect(lineOf(brief(fixture("submitting__judge")), "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 1 · Name3 0 · Name4 0 · first to 8");
  expect(lineOf(brief(fixture("writing__player-writer")), "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 0 · Name3 0 · first to 3");
  expect(lineOf(brief(fixture("paused__judge")), "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 0 (left) · first to 8");
});

// B3b (#148): a seat not left or removed that is one short of the target is named; two read as the web's nameList; a finished game is silent.
test("B3b a seat one win from the target is named; left seats and a finished game are not", () => {
  const v = live("submitting__judge");
  const at = (players: unknown[], extra: Record<string, unknown> = {}): string | undefined =>
    lineOf(brief({ ...v, players, ...extra } as GameViewLoose), "Scores:");
  const scored = (scores: Record<string, number>, status: Record<string, string> = {}): unknown[] =>
    v.players.map((p) => ({ ...p, score: scores[p.name] ?? p.score, status: status[p.name] ?? p.status }));
  expect(at(scored({ Name2: 7 }))).toBe("Scores: Name0 0 · Name1 0 · Name2 7 · Name3 0 · Name4 0 · first to 8 · Name2 one to win");
  expect(at(scored({ Name0: 7, Name2: 7 }))).toBe("Scores: Name0 7 · Name1 0 · Name2 7 · Name3 0 · Name4 0 · first to 8 · Name0 and Name2 one to win");
  // A left or removed seat never qualifies.
  expect(at(scored({ Name0: 7 }, { Name0: "left" }))).toBe("Scores: Name0 7 (left) · Name1 0 · Name2 1 · Name3 0 · Name4 0 · first to 8");
  expect(at(scored({ Name0: 7 }, { Name0: "removed" }))).toBe("Scores: Name0 7 (removed) · Name1 0 · Name2 1 · Name3 0 · Name4 0 · first to 8");
  // A WRITING table still names its ready and writing seats one win short.
  const w = live("writing__player-writer");
  const writing = { ...w, players: w.players.map((p) => (p.name === "Name1" || p.name === "Name2" ? { ...p, score: 2 } : p)) } as GameViewLoose;
  expect(lineOf(brief(writing), "Scores:")).toBe("Scores: Name0 0 · Name1 2 · Name2 2 · Name3 0 · first to 3 · Name1 and Name2 one to win");
  // Suppressed at FINISHED/ENDED, even with a seat at target - 1 and the target moved.
  const finished = live("finished__winner");
  const over = { ...finished, target: 4 } as GameViewLoose;
  expect(lineOf(brief(over), "Scores:")).toBe("Scores: Name2 3 · Name3 1 · Name0 0 · Name1 0 · first to 4");
  const e = live("ended__player");
  const ended = { ...e, players: e.players.map((p) => (p.name === "Name2" ? { ...p, score: 7 } : p)) } as GameViewLoose;
  expect(lineOf(brief(ended), "Scores:")).toBe("Scores: Name2 7 · Name0 0 · Name1 0 · Name3 0 · first to 8");
});

test("B3 card text is collapsed to one line, never truncated; a left or removed player is marked in the scores", () => {
  const v = live("paused__judge") as Extract<Live, { audience: "player" }>;
  const long = "x".repeat(300);
  const edited = { ...v, you: { ...v.you, hand: [{ id: "c_0000000010", text: `a lukewarm\n\n   apology\t${long}` }] } } as GameViewLoose;
  const lines = brief(edited);
  expect(lines).toContain(`  c_0000000010: a lukewarm apology ${long}`);
  expect(lineOf(lines, "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 0 (left) · first to 8");
});

// ---------------------------------------------------------------------------------------------------------------------
// B4: departures
// ---------------------------------------------------------------------------------------------------------------------

test("B4 a departure in the open round is one line in the web's words: left or removed, withdrawn or not", () => {
  expect(brief(fixture("paused__judge"))).toContain("Name2 left");
  const v = live("paused__judge");
  const as = (status: string, withdrawn: boolean) =>
    brief({ ...v, players: v.players.map((p) => (p.name === "Name2" ? { ...p, status, departure: { round: 1, withdrawn } } : p)) } as GameViewLoose);
  expect(as("left", true)).toContain("Name2 left; their card was withdrawn");
  expect(as("removed", false)).toContain("Name2 was removed");
  expect(as("removed", true)).toContain("Name2 was removed; their card was withdrawn");
});

test("B4 the viewer's own seat, another round, a null round and a null or absent departure print nothing", () => {
  const v = live("paused__judge");
  const quiet = (players: unknown[]) => brief({ ...v, players } as GameViewLoose).filter((l) => / left| was removed/.test(l));
  expect(quiet(v.players.map((p) => (p.name === "Name2" ? { ...p, departure: { round: 2, withdrawn: true } } : p)))).toEqual([]);
  expect(quiet(v.players.map((p) => (p.name === "Name2" ? { ...p, departure: { round: null, withdrawn: false } } : p)))).toEqual([]);
  expect(quiet(v.players.map((p) => (p.name === "Name2" ? { ...p, departure: null } : p)))).toEqual([]);
  expect(quiet(v.players.map(({ departure: _d, ...p }) => p))).toEqual([]);
  // The viewer (Name1, the judge) is the one who left: skipped.
  expect(quiet(v.players.map((p) => (p.name === "Name1" ? { ...p, status: "left", departure: { round: 1, withdrawn: false } } : { ...p, departure: null })))).toEqual([]);
});

// ---------------------------------------------------------------------------------------------------------------------
// B5: pause
// ---------------------------------------------------------------------------------------------------------------------

test("B5 the pause line from pause {cause, needed}, singular and plural, and the writers the table waits for", () => {
  const v = live("paused__judge");
  const at = (pause: unknown, players = v.players) => lineOf(brief({ ...v, pause, players } as GameViewLoose), "Paused");
  expect(at({ cause: "too_few_active", needed: 1 })).toBe("Paused: too few active players; waiting for 1 more player");
  expect(at({ cause: "too_few_seated", needed: 3 })).toBe("Paused: too few players seated; waiting for 3 more players");
  expect(at({ cause: "new_cause", needed: 2 })).toBe("Paused: waiting for 2 more players");
  const writing = v.players.map((p) => (p.name === "Name0" ? { ...p, status: "writing" } : p));
  expect(at({ cause: "too_few_active", needed: 1 }, writing)).toBe("Paused: too few active players; waiting for Name0 to finish writing");
  expect(at({ cause: "too_few_active", needed: 2 }, writing)).toBe("Paused: too few active players; waiting for 2 more players; Name0 is still writing");
});

// Cross-step review 4868049283: a late joiner still writing in a PLAYING pause is never told to wait for themselves.
test("B5 the viewer is left out of the writers: alone, the line says you; with others, only they are named", () => {
  const v = live("submitting__player-late-joiner-writing");
  const at = (pause: unknown, players = v.players) => lineOf(brief({ ...v, paused: true, pause, players } as GameViewLoose), "Paused");
  expect(at({ cause: "too_few_active", needed: 1 })).toBe("Paused: too few active players; waiting for you to finish writing");
  expect(at({ cause: "too_few_active", needed: 2 })).toBe("Paused: too few active players; waiting for 2 more players");
  const two = v.players.map((p) => (p.name === "Name4" ? { ...p, status: "writing" } : p));
  expect(at({ cause: "too_few_active", needed: 1 }, two)).toBe("Paused: too few active players; waiting for Name4 to finish writing");
  expect(at({ cause: "too_few_active", needed: 2 }, two)).toBe("Paused: too few active players; waiting for 2 more players; Name4 is still writing");
  for (const n of [1, 2]) expect(at({ cause: "too_few_active", needed: n }, two)).not.toContain("Name5");
});

test("B5 paused with pause null or absent still prints Paused; not paused prints no pause line", () => {
  const v = live("paused__judge");
  expect(lineOf(brief({ ...v, pause: null } as GameViewLoose), "Paused")).toBe("Paused");
  const { pause: _p, ...absent } = v;
  expect(lineOf(brief(absent as GameViewLoose), "Paused")).toBe("Paused");
  expect(lineOf(brief(fixture("submitting__judge")), "Paused")).toBeUndefined();
});

// ---------------------------------------------------------------------------------------------------------------------
// B6: progress
// ---------------------------------------------------------------------------------------------------------------------

test("B6 the other writers as Name: n of m red, in players[] order, without the viewer", () => {
  expect(lineOf(brief(fixture("writing__player-writer")), "Still writing:")).toBe("Still writing: Name0: 4 of 10 red · Name3: 10 of 10 red");
});

test("B6 a writer without progress (a doc before #132) falls back to n red to go; no writers prints nothing", () => {
  const v = live("writing__player-writer");
  const old = { ...v, players: v.players.map(({ progress: _p, ...p }) => p) } as GameViewLoose;
  expect(lineOf(brief(old), "Still writing:")).toBe("Still writing: Name0: 6 red to go · Name3: 0 red to go");
  expect(lineOf(brief(fixture("submitting__judge")), "Still writing:")).toBeUndefined();
});

// ---------------------------------------------------------------------------------------------------------------------
// B7: a departed view
// ---------------------------------------------------------------------------------------------------------------------

test("B7 a departed view prints one line", () => {
  expect(brief(fixture("departed__left"))).toEqual(["You left"]);
  expect(brief(fixture("departed__removed"))).toEqual(["The host removed you"]);
  expect(brief(fixture("departed__gone"))).toEqual(["This game has ended for you"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// The rounds since the last look
// ---------------------------------------------------------------------------------------------------------------------

test("B3 resolved rounds: who judged, who won with what, the pitch, a redacted round, and the earlier rounds not shown", () => {
  const v = live("submitting__judge");
  const lines = brief(v, [roundDoc({ round: 1 }), roundDoc({ round: 2, judgeId: "p_aaaaaaaa", winnerId: "p_aaaaaaab", redacted: true, green: { id: "c_0000000900", text: null }, plays: [{ playerId: "p_aaaaaaab", cardId: "c_0000000001", text: null, pitch: null }] })], { older: { from: 3, to: 6 } });
  const at = lines.indexOf("Since your last look:");
  expect(lines.slice(at, at + 4)).toEqual([
    "Since your last look:",
    "  Rounds 3–6 also resolved; run round --n <N> --seat s1",
    '  Round 1: you judged "the green card"; Name2 won with "a single wet sock" (pitch: it squelches)',
    "  Round 2: Name0 judged; you won (text withdrawn)",
  ]);
  expect(brief(v, [roundDoc({ round: 1 })], { older: { from: 4, to: 4 } })).toContain("  Round 4 also resolved; run round --n 4 --seat s1");
  expect(brief(v, [roundDoc({ round: 1 })], { first: true })).toContain("Last round:");
  expect(brief(v).some((l) => l.startsWith("Since") || l.startsWith("Last round"))).toBe(false);
});

// ---------------------------------------------------------------------------------------------------------------------
// B9 (#148): the game-over block
// ---------------------------------------------------------------------------------------------------------------------

test("B9a at FINISHED the brief sorts the standings, keeps the target, names the winner and prints the final round", () => {
  const lines = brief(fixture("finished__winner"), [], { finalRound: roundDoc({ round: 3 }) });
  const scores = "Scores: Name2 3 · Name3 1 · Name0 0 · Name1 0 · first to 3";
  const final = 'Final round: Round 3: Name1 judged "the green card"; you won with "a single wet sock" (pitch: it squelches)';
  expect(lines).toContain(scores);
  const at = lines.indexOf(scores);
  expect(lines.slice(at, at + 3)).toEqual([scores, "Winner: Name2", final]);
});

test("B9b at ENDED the brief sorts the standings, says the host ended it, and adds the winner when there is one", () => {
  const lines = brief(fixture("ended__player"), [], { finalRound: roundDoc({ round: 1 }) });
  expect(lineOf(lines, "Scores:")).toBe("Scores: Name0 0 · Name1 0 · Name2 0 · Name3 0 · first to 8");
  expect(lines).toContain("The host ended this game");
  expect(lines.some((l) => l.startsWith("Winner:"))).toBe(false);
  expect(lineOf(lines, "Final round:")).toBe('Final round: Round 1: Name1 judged "the green card"; you won with "a single wet sock" (pitch: it squelches)');
  // endGame can leave a winnerId set: the host-ended note stays, and the winner is named after it.
  const v = live("ended__player");
  const withWinner = brief({ ...v, winnerId: "p_aaaaaaac" } as GameViewLoose, [], { finalRound: null });
  const at = withWinner.indexOf("The host ended this game");
  expect(at).toBeGreaterThan(-1);
  expect(withWinner[at + 1]).toBe("Winner: Name2");
});

test("B9c a tie at the top follows joinOrder; no final round prints nothing; a redacted one says so; a spectator still gets Winner", () => {
  const v = live("finished__winner");
  // players[] order is Name0, Name2, Name1, Name3 while joinOrder still says Name1 before Name2: a score-only stable sort
  // would put Name2 first among the tied leaders, so only the joinOrder tie-break passes.
  const order = ["Name0", "Name2", "Name1", "Name3"];
  const players = order.flatMap((name) => v.players.filter((p) => p.name === name));
  const tie = { ...v, players: players.map((p) => (p.name === "Name1" ? { ...p, score: 3 } : p)) } as GameViewLoose;
  expect(lineOf(brief(tie), "Scores:")).toBe("Scores: Name1 3 · Name2 3 · Name3 1 · Name0 0 · first to 3");
  expect(brief(fixture("finished__winner"), [], { finalRound: null }).some((l) => l.startsWith("Final round:"))).toBe(false);
  expect(lineOf(brief(fixture("finished__winner"), [], { finalRound: null }), "Winner:")).toBe("Winner: Name2");
  const redacted = roundDoc({ round: 3, redacted: true, plays: [{ playerId: "p_aaaaaaac", cardId: "c_0000000001", text: null, pitch: null }] });
  expect(lineOf(brief(fixture("finished__winner"), [], { finalRound: redacted }), "Final round:")).toBe('Final round: Round 3: Name1 judged "the green card"; you won (text withdrawn)');
  const spectator = brief(fixture("finished__spectator"), [], { finalRound: roundDoc({ round: 3 }) });
  expect(spectator.some((l) => l.startsWith("Your turn:"))).toBe(false);
  expect(lineOf(spectator, "Winner:")).toBe("Winner: Name2");
  expect(lineOf(spectator, "Final round:")).toBe('Final round: Round 3: Name1 judged "the green card"; Name2 won with "a single wet sock" (pitch: it squelches)');
});

// ---------------------------------------------------------------------------------------------------------------------
// B10 to B15 (#174): brief context, copy-pasteable commands, examples, local elapsed and ready progress
// ---------------------------------------------------------------------------------------------------------------------

test("B10 the header names the pack, pitch setting, room (code or gameId), paused and resolved count", () => {
  expect(brief(fixture("submitting__judge"))[0]).toBe("Round 2 · PLAYING · family · pitch on · room BCDF · 1 resolved · v9");
  expect(brief(fixture("writing__player-writer"))[0]).toBe("WRITING · family · pitch off · room BCDF · 0 resolved · v12");
  const adult = live("submitting__judge");
  const edited = { ...adult, settings: { ...adult.settings, pack: "adult" } } as GameViewLoose;
  expect(brief(edited)[0]).toBe("Round 2 · PLAYING · adult · pitch on · room BCDF · 1 resolved · v9");
  expect(brief(fixture("paused__judge"))[0]).toBe("Round 1 · PLAYING · family · pitch off · room BCDF · paused · 0 resolved · v9");
  // Ruling 1: a view without you.roomCode uses the host's room code when present, else the gameId.
  expect(brief(fixture("finished__spectator"))[0]).toBe("FINISHED · family · pitch off · room gameaaaaaaaaaaaaaaaa · 3 resolved · v9");
  expect(brief(fixture("lobby__host"))[0]).toContain(" · family · pitch off · room BCDF · ");
});

test("B11 the submit turn line states the 140-character pitch cap and the payload carries --seat", () => {
  const line = turnOf(fixture("submitting__player-unsubmitted"));
  expect(line).toBe(`Your turn: play a card from your hand: command confirmSubmission --payload '{"cardId":"<id>","pitch":"<why, optional, up to 140 characters>"}' --seat s1`);
  expect(line).toContain("140");
  const v = live("submitting__player-unsubmitted");
  const off = { ...v, settings: { ...v.settings, variants: { ...v.settings.variants, pitch: false } } } as GameViewLoose;
  expect(turnOf(off)).toBe(`Your turn: play a card from your hand: command confirmSubmission --payload '{"cardId":"<id>"}' --seat s1`);
});

test("B12 every printed command and round pointer ends with --seat <SEAT> in working order", () => {
  const write = turnOf(fixture("writing__player-writer"));
  expect(write).toContain(`command saveDraft --payload '{"red":["<noun>",…],"green":[]}' --seat s1, then command finishWriting --seat s1`);
  const submit = turnOf(fixture("submitting__player-unsubmitted"));
  expect(submit.endsWith("--seat s1")).toBe(true);
  const judge = turnOf(fixture("judging__judge"));
  expect(judge.endsWith("--seat s1")).toBe(true);
  const pointer = brief(live("submitting__judge"), [roundDoc({ round: 1 })], { older: { from: 3, to: 6 } });
  expect(pointer).toContain("  Rounds 3–6 also resolved; run round --n <N> --seat s1");
  const single = brief(live("submitting__judge"), [roundDoc({ round: 1 })], { older: { from: 4, to: 4 } });
  expect(single).toContain("  Round 4 also resolved; run round --n 4 --seat s1");
  const commands = [write, submit, judge, ...pointer.filter((l) => l.includes("run round")), ...single.filter((l) => l.includes("run round"))]
    .flatMap((l) => l.split(/command |run round /).slice(1));
  expect(commands.length).toBeGreaterThan(5);
  for (const fragment of commands) {
    expect(fragment.replace(/[),]\s*(then\s*)?$/, "").trim().endsWith("--seat s1")).toBe(true);
  }
});

test("B13 the write turn at 0 saved prints the three primer pairings; absent once saved > 0 or off a write turn", () => {
  const lines = brief(fixture("writing__player-writer"));
  expect(lineOf(lines, "Examples:")).toBe("Examples: Sticky: A melted popsicle · Overrated: The Mona Lisa · Dangerous: A slip 'n slide");
  const v = live("writing__player-writer");
  const edited = {
    ...v,
    players: v.players.map((p) => (p.id === "p_aaaaaaac" && p.progress !== null ? { ...p, progress: { ...p.progress, saved: { ...p.progress.saved, red: 1 } } } : p)),
  } as GameViewLoose;
  expect(lineOf(brief(edited), "Examples:")).toBeUndefined();
  // A pre-#132 doc has progress null: 0 saved is cardsLeft.red === writeTarget.red.
  const noProgress = { ...v, players: v.players.map((p) => ({ ...p, progress: null })) } as GameViewLoose;
  expect(lineOf(brief(noProgress), "Examples:")).toBe("Examples: Sticky: A melted popsicle · Overrated: The Mona Lisa · Dangerous: A slip 'n slide");
  expect(brief(fixture("submitting__judge")).some((l) => l.startsWith("Examples:"))).toBe(false);
});

test("B14 wait lines append local elapsed floor minutes from a matching sighting; old state, a version or turn change prints none", () => {
  const withWait = (view: GameViewLoose, seen: WaitSighting | null | undefined): string => lineOf(brief(view, [], seen === undefined ? {} : { waitSeen: seen }), "Your turn:") ?? "";
  const v = live("submitting__player-submitted") as Extract<Live, { audience: "player" }>;
  const turn = v.you.turn;
  expect(withWait(v, undefined)).toBe(turnOf(v));
  expect(withWait(v, null)).toBe(turnOf(v));
  expect(withWait(v, { version: v.version, turn, at: NOW - (12 * 60 + 59) * 1000 })).toBe(`${turnOf(v)} (waiting at least 12m)`);
  expect(withWait(v, { version: v.version, turn, at: NOW - 60_000 })).toBe(`${turnOf(v)} (waiting at least 1m)`);
  expect(withWait(v, { version: v.version, turn, at: NOW - 59_000 })).toBe(turnOf(v));
  expect(withWait(v, { version: v.version - 1, turn, at: NOW - 12 * 60_000 })).toBe(turnOf(v));
  expect(withWait(v, { version: v.version, turn: "judge_wait", at: NOW - 12 * 60_000 })).toBe(turnOf(v));
  const gap = live("judging__player-submitter") as Extract<Live, { audience: "player" }>;
  expect(withWait(gap, { version: gap.version, turn: gap.you.turn, at: NOW - 5 * 60_000 })).toBe(`${turnOf(gap)} (waiting at least 5m)`);
  const busy = live("submitting__player-unsubmitted") as Extract<Live, { audience: "player" }>;
  expect(withWait(busy, { version: busy.version, turn: busy.you.turn, at: NOW - 5 * 60_000 })).toBe(turnOf(busy));
  expect(waitTurnOf(fixture("writing__player-finished"))).toEqual({ version: 12, turn: "ready" });
  expect(waitTurnOf(fixture("submitting__player-unsubmitted"))).toBeNull();
  expect(waitTurnOf(fixture("finished__spectator"))).toBeNull();
});

test("B15 a ready seat in WRITING still sees writers' progress; the judge line says the id comes from Plays:", () => {
  const ready = brief(fixture("writing__player-finished"));
  expect(turnOf(fixture("writing__player-finished"))).toBe("Your turn: nothing; you finished writing, waiting for the others");
  expect(lineOf(ready, "Still writing:")).toBe("Still writing: Name0: 4 of 10 red · Name2: 0 of 10 red · Name3: 10 of 10 red");
  const judge = turnOf(fixture("judging__judge"));
  expect(judge).toContain("Plays:");
  expect(judge).toContain(`pickWinner --payload '{"submissionId":"<id from Plays:>"}' --seat s1`);
});

// ---------------------------------------------------------------------------------------------------------------------
// B8: a doc from before #126, #129 and #132
// ---------------------------------------------------------------------------------------------------------------------

test("B8 a doc without pause, departure and progress, parsed with ViewDocLooseSchema, formats without throwing", () => {
  for (const name of ["paused__judge", "writing__player-writer", "judging__judge", "submitting__judge", "finished__player"]) {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, "../packages/contracts/fixtures/views", `${name}.json`), "utf8")) as { view: Record<string, unknown> };
    const { pause: _p, ...rest } = raw.view;
    const players = (rest["players"] as Record<string, unknown>[]).map(({ departure: _d, progress: _g, ...p }) => p);
    const view = ViewDocLooseSchema.parse({ ...raw, view: { ...rest, players } }).view as GameViewLoose;
    expect(() => brief(view)).not.toThrow();
    expect(brief(view)[0]).toMatch(/ · v\d+$/);
  }
});
