// listGamesByHost (LLD 5 sections 3.1 and 3.3, LLD 3 ST8/ST9; #41): one page of the host's `gamesByHost` query. The
// query is the registry entry (queries.ts) — hostId equality, createdAt DESC, Firestore's `__name__` tiebreaker — plus
// the limit and the keyset cursor. The pure `hostPageOf` maps snapshots to the five-field row and decides `next` from the
// last *raw* document read, so a filtered `store.deleting` row can neither make a page loop nor skip a game.
import type { GameId, Phase } from "@dc/contracts";
import { isSeatedStatus } from "@dc/engine";
import type { PlayerStatus } from "@dc/engine";
import { FieldPath } from "firebase-admin/firestore";
import type { Firestore, Query } from "firebase-admin/firestore";
import { isDeleting, isLivePhase } from "./predicates";
import { registryQuery } from "./registry-query";

/** The host list's default and maximum page size (LLD 5 section 3.1: `limit <= 50`). */
export const DEFAULT_HOST_LIST_LIMIT = 50;

/** The cursor is exactly the last raw document's order key: `createdAt` plus the document id (`__name__`). */
export interface HostGamesCursor {
  createdAt: number;
  gameId: GameId;
}

export interface HostGameRow {
  gameId: GameId;
  /** Null once the game no longer holds a code: FINISHED, ENDED (ST8), or a deleting game (filtered, never a row). */
  roomCode: string | null;
  phase: Phase;
  playerCount: number;
  createdAt: number;
}

export interface HostListPage {
  games: HostGameRow[];
  next: HostGamesCursor | null;
}

export interface HostListQuery {
  hostId: string;
  limit?: number;
  after?: HostGamesCursor;
}

/** The Engine's seated predicate (LLD 1 3.2): a departed or removed record is not a player the list should count. */
const seatedCount = (players: unknown): number =>
  Array.isArray(players)
    ? players.filter((p) => p !== null && typeof p === "object" && isSeatedStatus((p as { status?: PlayerStatus }).status as PlayerStatus)).length
    : 0;

/** One row, or null for a `store.deleting` game. Pure: the row's semantics are proved without the emulator. */
export function hostGameRowOf(gameId: GameId, data: Record<string, unknown>): HostGameRow | null {
  if (isDeleting(data)) return null;
  const phase = data["phase"] as Phase;
  const rawCode = data["roomCode"];
  const players = data["players"];
  return {
    gameId,
    roomCode: isLivePhase(phase) && typeof rawCode === "string" ? rawCode : null,
    phase,
    playerCount: seatedCount(players),
    createdAt: data["createdAt"] as number,
  };
}

/** The subset of a Firestore snapshot the pure mapper reads. */
export interface HostDoc {
  id: string;
  data(): Record<string, unknown> | undefined;
  get(field: string): unknown;
}

/** Maps one query page. `next` comes from the last raw document (even a filtered one); a short page ends the list. */
export function hostPageOf(docs: readonly HostDoc[], limit: number): HostListPage {
  const games: HostGameRow[] = [];
  for (const d of docs) {
    const row = hostGameRowOf(d.id, d.data() ?? {});
    if (row !== null) games.push(row);
  }
  const last = docs.at(-1);
  return { games, next: docs.length === limit && last !== undefined ? { createdAt: last.get("createdAt") as number, gameId: last.id } : null };
}

/** The registry's `gamesByHost` query plus the limit and keyset cursor. Building a query connects to nothing. */
export function hostListQuery(db: Firestore, o: HostListQuery): Query {
  const limit = o.limit ?? DEFAULT_HOST_LIST_LIMIT;
  // The declared `gamesByHost` query (hostId equality, createdAt DESC) plus the limit and cursor. The two-value
  // `startAfter` needs the document-id orderBy spelled out (the SDK counts only explicit orderBys), and DESC is the
  // direction Firestore already implies after createdAt DESC, so the committed hostId ASC, createdAt DESC index serves it.
  let q = registryQuery(db, "gamesByHost", { values: { hostId: o.hostId } }).orderBy(FieldPath.documentId(), "desc").limit(limit);
  if (o.after !== undefined) q = q.startAfter(o.after.createdAt, o.after.gameId);
  return q;
}

/** LLD 5 section 3.1: one page of the host's games, newest first, default 50. */
export async function listGamesByHost(db: Firestore, o: HostListQuery): Promise<HostListPage> {
  const limit = o.limit ?? DEFAULT_HOST_LIST_LIMIT;
  const snap = await hostListQuery(db, { ...o, limit }).get();
  return hostPageOf(snap.docs, limit);
}
