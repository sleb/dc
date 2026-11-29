// The scripted game (LLD 5 sections 6.1, 10.2; #40): every in-game command goes through the deployed `command` over the
// Functions emulator, and the next command is chosen from an Admin read of the aggregate (never from a hidden field of a
// body). Card text and names carry the P19 sentinels (`CARD-SENTINEL-*`, `NAME-SENTINEL-*`), so
// `bun run test:integration:logs` can prove neither reaches a log line.
import { CONTRACT_V, CommandResponseSchema } from "@dc/contracts";
import type { CommandResponse } from "@dc/contracts";
import type { Game, Player } from "@dc/engine";
import { envelope, gameState } from "./sessions";
import type { Game as Table, Session } from "./sessions";

export function fail(message: string): never {
  throw new Error(message);
}

export function expectOk(body: CommandResponse): Extract<CommandResponse, { ok: true }> {
  if (!body.ok) fail(`expected ok, got ${JSON.stringify(body)}`);
  return body;
}

export function expectRejection(body: CommandResponse): Extract<CommandResponse, { ok: false }> {
  if (body.ok) fail(`expected a rejection, got ${JSON.stringify(body)}`);
  return body;
}

export interface CallOptions {
  expectedVersion?: number;
  idempotencyKey?: string;
  v?: number;
  extra?: Record<string, unknown>;
}

/** One raw call: for the shape and gate rows, where the answer is an HttpsError and there is no body to parse. */
export function send(session: Session, gameId: string, type: string, payload: Record<string, unknown> = {}, o: CallOptions = {}): Promise<unknown> {
  const data = {
    ...envelope(gameId, type, payload, o.expectedVersion),
    ...(o.idempotencyKey === undefined ? {} : { idempotencyKey: o.idempotencyKey }),
    ...(o.v === undefined ? {} : { v: o.v }),
    ...(o.extra ?? {}),
  };
  return session.call(data);
}

/** One call, parsed strictly with `CommandResponseSchema` (an extra field or a bad view fails here) and `sv` pinned. */
export async function attempt(session: Session, gameId: string, type: string, payload: Record<string, unknown> = {}, o: CallOptions = {}): Promise<CommandResponse> {
  const body = CommandResponseSchema.parse(await send(session, gameId, type, payload, o));
  if (body.sv !== CONTRACT_V) fail(`sv ${body.sv} !== ${CONTRACT_V}`);
  return body;
}

/** One call whose caller uid is kept with the body, so a test can assert a viewer's view never goes backwards. */
export interface Step {
  uid: string;
  body: CommandResponse;
}

export async function state(t: Table): Promise<Game> {
  return (await gameState(t.gameId)) as unknown as Game;
}

export const sessionOf = (t: Table, uid: string): Session => t.sessions.get(uid) ?? fail(`no session for uid ${uid}`);

const draftFor = (p: Player): { red: string[]; green: string[] } => {
  const target = p.writeTarget ?? { red: 0, green: 0 };
  return {
    red: Array.from({ length: target.red }, (_, i) => `CARD-SENTINEL-${p.id}-red-${i}`),
    green: Array.from({ length: target.green }, (_, i) => `CARD-SENTINEL-${p.id}-green-${i}`),
  };
};

/** `startGame`, then every writer saves a full sentinel draft and finishes; the last finish starts PLAYING. */
export async function writeAll(t: Table): Promise<Step[]> {
  const steps: Step[] = [];
  steps.push({ uid: t.host.uid, body: expectOk(await attempt(t.host, t.gameId, "startGame", {})) });
  for (const p of (await state(t)).players.filter((x) => x.status === "writing" && x.writeTarget !== null)) {
    const s = sessionOf(t, p.uid);
    steps.push({ uid: s.uid, body: expectOk(await attempt(s, t.gameId, "saveDraft", draftFor(p))) });
    steps.push({ uid: s.uid, body: expectOk(await attempt(s, t.gameId, "finishWriting", {})) });
  }
  return steps;
}

/** Everyone owed (the round's roster, minus the judge) plays their first hand card; closes the round if still open. */
export async function submitAll(t: Table): Promise<Step[]> {
  const steps: Step[] = [];
  let g = await state(t);
  const r = g.round ?? fail("submitAll: no round");
  for (const p of g.players.filter((x) => x.status === "active" && r.roster.includes(x.id) && x.id !== r.judgeId && !r.submissions.some((s) => s.playerId === x.id) && x.hand.length > 0)) {
    const s = sessionOf(t, p.uid);
    steps.push({ uid: s.uid, body: expectOk(await attempt(s, t.gameId, "confirmSubmission", { cardId: p.hand[0] }, { expectedVersion: r.changedAtVersion })) });
  }
  g = await state(t);
  if (g.round?.phase === "SUBMITTING") steps.push({ uid: t.host.uid, body: expectOk(await attempt(t.host, t.gameId, "closeSubmissions", {}, { expectedVersion: g.round.changedAtVersion })) });
  return steps;
}

/** The judge picks the first revealed card. */
export async function pick(t: Table): Promise<Step> {
  const g = await state(t);
  const r = g.round ?? fail("pick: no round");
  const judge = g.players.find((p) => p.id === r.judgeId) ?? fail("pick: no judge");
  const submissionId = r.revealOrder?.[0] ?? fail("pick: no revealed card");
  const s = sessionOf(t, judge.uid);
  return { uid: s.uid, body: expectOk(await attempt(s, t.gameId, "pickWinner", { submissionId }, { expectedVersion: r.changedAtVersion })) };
}

/** A game driven from LOBBY to ENDED, every step kept for the version/phase assertions of V11. */
export async function scriptedGame(t: Table, o: { maxRounds?: number } = {}): Promise<{ steps: Step[]; final: Game }> {
  const steps = await writeAll(t);
  const maxRounds = o.maxRounds ?? 8;
  for (let n = 0; n < maxRounds; n += 1) {
    if ((await state(t)).phase !== "PLAYING") break;
    steps.push(...(await submitAll(t)));
    if ((await state(t)).phase === "FINISHED") break;
    steps.push(await pick(t));
  }
  const g = await state(t);
  if (g.phase !== "ENDED") steps.push({ uid: t.host.uid, body: expectOk(await attempt(t.host, t.gameId, "endGame", {})) });
  return { steps, final: await state(t) };
}

/** LOBBY to PLAYING round 1 SUBMITTING (the setup the §10.2 round rows need). */
export async function toSubmitting(t: Table): Promise<Step[]> {
  const steps = await writeAll(t);
  const g = await state(t);
  if (g.phase !== "PLAYING" || g.round?.phase !== "SUBMITTING") fail(`expected SUBMITTING, got ${g.phase}/${g.round?.phase}`);
  return steps;
}

/** PLAYING round 1 JUDGING. */
export async function toJudging(t: Table): Promise<Step[]> {
  const steps = await toSubmitting(t);
  steps.push(...(await submitAll(t)));
  const g = await state(t);
  if (g.round?.phase !== "JUDGING") fail(`expected JUDGING, got ${g.round?.phase}`);
  return steps;
}
