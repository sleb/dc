// What one open game shows, as pure functions of what arrived (LLD 7 sections 4.2 and 4.3). `GameSession` is the only caller
// that writes. The envelope `schema` is checked on the raw doc before any parse (`checkEnvelope`), so it is not re-checked here.
import type { Draft, GameViewLoose, RoundDocLoose, ViewDocLoose } from "@dc/contracts";

export type ConnState = "connecting" | "live" | "saved" | "offline" | "reconnecting";
export type DraftRegion = { seq: number; draft: Draft | null };
/** Who changed the screen: the viewer's own command result, a remote snapshot, or nothing to do. */
export type ChangeCause = "own" | "remote" | null;
export type GameState = {
  view: GameViewLoose | null;
  viewsRev: number;
  draftRegion: DraftRegion;
  /** The single-doc watcher's latest resolved round. */
  rounds: ReadonlyMap<number, RoundDocLoose>;
  /** Over's all-rounds query: every round doc, keyed by `round` (LLD 7 section 4.1). */
  allRounds: ReadonlyMap<number, RoundDocLoose>;
  /** A server read or a command result has applied; never goes back. Commands wait for it (WC14). */
  confirmed: boolean;
  /** Display only. */
  conn: ConnState;
  updateNeeded: boolean;
  spectatorUnavailable: boolean;
  /** LLD 7 section 9.2: set by the writer on each application, read once by the focus/announcement effect. */
  cause: ChangeCause;
};
export const initialGameState: GameState = {
  view: null, viewsRev: 0, draftRegion: { seq: 0, draft: null }, rounds: new Map(), allRounds: new Map(), confirmed: false, conn: "connecting", updateNeeded: false, spectatorUnavailable: false, cause: null,
};
export type ViewSource = "cache" | "server" | "poll";

/** Ordered by `draftSeq`, not by the view version (WC9). */
const applyDraftRegion = (r: DraftRegion, d: ViewDocLoose): DraftRegion =>
  d.draftSeq !== undefined && d.draftSeq >= r.seq ? { seq: d.draftSeq, draft: d.draft ?? null } : r;

/** Lexicographic `(version, viewsRev)`. */
const older = (v: number, r: number, sv: number, sr: number): boolean => v < sv || (v === sv && r < sr);

export function applyViewDoc(s: GameState, d: ViewDocLoose, src: ViewSource): GameState {
  // The disabled spectator doc: keep the last view.
  if (d.view === null) return { ...s, spectatorUnavailable: true };
  const draftRegion = applyDraftRegion(s.draftRegion, d);
  // WC1: a stale view region is discarded (an equal pair is identical content); the draft region has its own order.
  if (s.view && older(d.view.version, d.viewsRev, s.view.version, s.viewsRev)) return draftRegion === s.draftRegion ? s : { ...s, draftRegion };
  // A cached view does not lift "unavailable": a denied spectator re-attaching may still paint one.
  const spectatorUnavailable = src === "cache" && s.spectatorUnavailable;
  return { ...s, view: d.view, viewsRev: d.viewsRev, draftRegion, confirmed: s.confirmed || src !== "cache", spectatorUnavailable, cause: "remote" };
}

/** A command response carries a bare view: ordered by `view.version` only; `response.version` is not an ordering key. */
export function applyCommandResult(s: GameState, r: { view: GameViewLoose; version: number }): GameState {
  if (s.view && r.view.version < s.view.version) return s;
  return { ...s, view: r.view, confirmed: true, cause: "own" };
}

export type ConnFacts = { online: boolean; confirmFailed: boolean; errored: boolean; hasView: boolean; fromCache: boolean };
export function connState(f: ConnFacts): ConnState {
  if (!f.hasView) return "connecting"; // no chip before the first view
  if (!f.online || f.confirmFailed) return "offline";
  if (f.errored) return "reconnecting";
  return f.fromCache ? "saved" : "live";
}
