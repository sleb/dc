// The writing commands (LLD 1 sections 7.1, 7.2, 8.4, 8.7, 9.3): startGame, saveDraft, finishWriting.
// Guard 8 (#25): `saveDraft` moderates every text on every call (so the stored draft is always clean) and stores the cleaned form; a blank text is CONTENT_REJECTED EMPTY.
// `finishWriting` does not re-run moderation (M2), so what `saveDraft` stored goes straight into the pool.
import { cardKey, SHARE_CAP } from "@dc/contracts";
import type { Command } from "@dc/contracts";
import { getPack } from "../content";
import { EngineInvariantError, reject } from "../errors";
import type { CommandSpec, Input } from "../registry";
import { mintCardId } from "../rules/cards";
import { defaultTarget, MIN_PLAYERS, totals, writeCounts } from "../rules/playability";
import { isSeatedStatus, seated } from "../selectors";
import type { Card, CardId, Ctx, Draft, DraftChange, Game, Player, Rejection } from "../types";
import { effects, invalid, seatOf } from "./common";
import type { Of } from "./common";
import { cleanedText, textRejection } from "./text";

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Guard 4 beyond `phases`: only a player who has not finished writing may save or finish (a `ready` or `active` seat gets detail `finished`). */
const notFinished = (i: Input<Command>): Rejection | null => (i.roles.status === "writing" ? null : reject("WRONG_PHASE", "finished"));

/** Section 9.3 at the current seat count: the frozen target and the per-player write counts (or the reason there are none). */
function plan(state: Game): { n: number; target: number; counts: ReturnType<typeof writeCounts> } {
  const n = seated(state).length;
  const target = state.settings.targetOverride ?? defaultTarget(n);
  // A pack supplies every green card, so players write red only; the pack is not `existing` (it is not in the registry yet).
  return { n, target, counts: writeCounts(n, target, totals(state), state.settings.writeCountsOverride, true) };
}

/**
 * Materialise the chosen pack in the registry (5.11, 8.4): its red texts become the reserve (the tail after the written deck) and its green texts
 * the green deck, in authored order, every id from `ctx.mintId`. Keys are rebuilt in canonical order, as `finishWriting` does (E8).
 */
function seedPack(state: Game, ctx: Pick<Ctx, "mintId">): { cards: Record<CardId, Card>; redReserve: CardId[]; greenDeck: CardId[] } {
  // The setting is the only source (5.12, #136). A pre-5.12 aggregate has no `pack`; it starts as the family pack.
  const pack = getPack(state.settings.pack ?? "family");
  const minted: Record<CardId, Card> = { ...state.cards };
  const redReserve: CardId[] = [];
  const greenDeck: CardId[] = [];
  for (const text of pack.red) { const id = mintCardId(ctx, minted); minted[id] = { kind: "red", text }; redReserve.push(id); }
  for (const text of pack.green) { const id = mintCardId(ctx, minted); minted[id] = { kind: "green", text }; greenDeck.push(id); }
  const cards: Record<CardId, Card> = Object.fromEntries(Object.keys(minted).sort(byKey).map((k) => [k, minted[k] as Card]));
  return { cards, redReserve, greenDeck };
}

export const startGame: CommandSpec<Of<"startGame">> = {
  type: "startGame",
  phases: ["LOBBY"],
  actor: (i) => i.roles.host,
  // An override with no existing cards cannot apply: INVALID_ARGUMENT (guard 7), ahead of the player count.
  payload: ({ state }) => (plan(state).counts === "invalid" ? invalid() : null),
  preconditions: ({ state }) => {
    if (seated(state).length < MIN_PLAYERS) return reject("NOT_PLAYABLE", "players");
    return plan(state).counts === "unmet" ? reject("NOT_PLAYABLE", "minimums") : null;
  },
  handle: ({ state, ctx }) => {
    const { target, counts } = plan(state);
    if (typeof counts === "string") throw new EngineInvariantError("startGame: preconditions passed but the plan is unresolved"); // unreachable: guards 7 and 9
    const pack = seedPack(state, ctx);
    const none = counts.red === 0 && counts.green === 0;
    const players = state.players.map((p): Player =>
      isSeatedStatus(p.status)
        ? { ...p, writeTarget: { ...counts }, status: none ? "ready" : p.status }
        : p);
    const pools = {
      ...state.pools,
      redReserve: [...state.pools.redReserve, ...pack.redReserve],
      greenDeck: [...state.pools.greenDeck, ...pack.greenDeck],
    };
    return { ...effects(), state: { ...state, phase: "WRITING", target, writeCounts: { ...counts }, cards: pack.cards, pools, players }, events: [{ t: "WritingStarted", target, writeCounts: { ...counts } }] };
  },
};

export const saveDraft: CommandSpec<Of<"saveDraft">> = {
  type: "saveDraft",
  phases: ["WRITING", "PLAYING"], // PLAYING for a late joiner
  actor: (i) => i.roles.playerId !== null,
  phase: notFinished,
  payload: (i) => {
    const { red, green, shared } = i.cmd as { red: unknown; green: unknown; shared?: unknown };
    if (!isStrings(red) || !isStrings(green)) return invalid();
    if (shared !== undefined) {
      if (!isStrings(shared) || shared.length > SHARE_CAP) return invalid();
      const seen = new Set<string>();
      for (const t of shared) {
        const key = cardKey(t);
        if (seen.has(key)) return invalid();
        seen.add(key);
      }
    }
    const cap = seatOf(i).writeTarget ?? { red: 0, green: 0 };
    return red.length > cap.red || green.length > cap.green ? invalid() : null;
  },
  // Guard 8: every text of the draft, red then green then the effective shared list (submitted, or preserved stored when omitted), in order; the first failure is the rejection.
  moderation: (i) => {
    const shared = i.cmd.shared === undefined ? storedShared(i, seatOf(i).id) : i.cmd.shared;
    for (const t of [...i.cmd.red, ...i.cmd.green, ...shared]) {
      const bad = textRejection(t, "card", i.state.settings.profanity);
      if (bad !== null) return bad;
    }
    return null;
  },
  handle: (i) => {
    const me = seatOf(i);
    const shared = i.cmd.shared === undefined ? storedShared(i, me.id) : i.cmd.shared.map((t) => cleanedText(t, "card"));
    const draft: Draft = {
      red: i.cmd.red.map((t) => cleanedText(t, "card")),
      green: i.cmd.green.map((t) => cleanedText(t, "card")),
      ...(shared.length > 0 ? { shared } : {}),
    };
    const draftChanges: DraftChange[] = [{ playerId: me.id, draft }];
    // Counts, not text, are what the aggregate mirrors; compared to `writeProgress`, not to the stored draft document.
    if (draft.red.length === me.writeProgress.red && draft.green.length === me.writeProgress.green) {
      return { ...effects(), state: i.state, events: [], draftChanges, aggregateChanged: false };
    }
    const progress = { red: draft.red.length, green: draft.green.length };
    const players = i.state.players.map((p) => (p.id === me.id ? { ...p, writeProgress: progress } : p));
    return { ...effects(), state: { ...i.state, players }, events: [], draftChanges };
  },
};

/** The actor's stored shared list; a missing or malformed value is treated as absent (LLD 8 section 5.1). */
function storedShared(i: Input<Command>, id: string): string[] {
  const raw: unknown = Object.hasOwn(i.ctx.drafts, id) ? i.ctx.drafts[id] : undefined;
  if (typeof raw !== "object" || raw === null) return [];
  const shared = (raw as { shared?: unknown }).shared;
  return isStrings(shared) ? [...shared] : [];
}

/** The actor's stored draft, or null when it is missing or malformed (which counts as empty); a malformed shared list is ignored. */
function storedDraft(i: Input<Command>, id: string): Draft | null {
  const raw: unknown = Object.hasOwn(i.ctx.drafts, id) ? i.ctx.drafts[id] : undefined;
  if (typeof raw !== "object" || raw === null) return null;
  const { red, green, shared } = raw as { red?: unknown; green?: unknown; shared?: unknown };
  if (!isStrings(red) || !isStrings(green)) return null;
  return { red, green, ...(isStrings(shared) && shared.length > 0 ? { shared } : {}) };
}

export const finishWriting: CommandSpec<Of<"finishWriting">> = {
  type: "finishWriting",
  phases: ["WRITING", "PLAYING"], // PLAYING for a late joiner
  actor: (i) => i.roles.playerId !== null,
  phase: notFinished,
  // Trusts the draft document the Store supplied, not `writeProgress`: exactly the target counts, else `incomplete`.
  preconditions: (i) => {
    const me = seatOf(i);
    const d = storedDraft(i, me.id);
    return d !== null && me.writeTarget !== null && d.red.length === me.writeTarget.red && d.green.length === me.writeTarget.green ? null : reject("NOT_PLAYABLE", "incomplete");
  },
  handle: (i) => {
    const me = seatOf(i);
    const d = storedDraft(i, me.id) as Draft;
    // Mint written red then green, then shared reds in draft order, registering each id before the next so a batch cannot collide with itself.
    const minted: Record<CardId, Card> = { ...i.state.cards };
    const redIds: CardId[] = [];
    const greenIds: CardId[] = [];
    const sharedIds: CardId[] = [];
    const redKeys = new Set(Object.values(minted).filter((c) => c.kind === "red").map((c) => cardKey(c.text)));
    for (const text of d.red) { const id = mintCardId(i.ctx, minted); minted[id] = { kind: "red", text }; redIds.push(id); redKeys.add(cardKey(text)); }
    for (const text of d.green) { const id = mintCardId(i.ctx, minted); minted[id] = { kind: "green", text }; greenIds.push(id); }
    for (const text of d.shared ?? []) {
      const key = cardKey(text);
      if (redKeys.has(key)) continue;
      redKeys.add(key);
      const id = mintCardId(i.ctx, minted);
      minted[id] = { kind: "red", text };
      sharedIds.push(id);
    }
    // Canonical key order: insertion order would group one author's batch (E8).
    const cards: Record<CardId, Card> = Object.fromEntries(Object.keys(minted).sort(byKey).map((k) => [k, minted[k] as Card]));
    const redDeck = i.ctx.rng.shuffle([...i.state.pools.redDeck, ...redIds, ...sharedIds]);
    const greenDeck = i.ctx.rng.shuffle([...i.state.pools.greenDeck, ...greenIds]);
    const players = i.state.players.map((p): Player => (p.id === me.id ? { ...p, status: "ready", writeProgress: { ...(me.writeTarget as Player["writeProgress"]) } } : p));
    return {
      ...effects(),
      state: { ...i.state, cards, pools: { ...i.state.pools, redDeck, greenDeck }, players },
      events: [{ t: "PlayerFinishedWriting", playerId: me.id }],
      draftChanges: [{ playerId: me.id, draft: null }],
      redactEnvelope: true,
    };
  },
};
