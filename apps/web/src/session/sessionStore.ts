import { createStore, useStore } from "../lib/store";
import type { PendingRejoin } from "./boot";
import type { RedeemResult } from "./redeem";
import { DEFAULT_APP_NAME, gameAppName, resolveSession, type Facts } from "./resolve";

export type BlockReason = "outdated" | "schema" | "appcheck";
export type NeedsLinkReason = "missing" | "notFound" | "rateLimited" | "revoked" | "failed";
export type SessionState =
  | { status: "resolving" }
  | { status: "redeeming" }
  | { status: "confirmSwitch"; gameId: string; name: string | null }
  | { status: "live"; kind: "seat" | "host" | "spectator"; gameId: string; appName: string; playerId?: string; name?: string; secret?: string }
  | { status: "invite"; gameId: string }
  | { status: "needsLink"; gameId: string; reason: NeedsLinkReason; retryAfterSec?: number; name?: string }
  | { status: "gone"; gameId: string }
  | { status: "departed"; gameId: string; reason: string };
type Root = { sessions: Record<string, SessionState>; blocked: BlockReason | null };

export type SessionDeps = {
  getPending(): PendingRejoin | null;
  facts(gameId: string): Promise<Facts>;
  redeem(gameId: string, secret: string, fromLink: boolean): Promise<RedeemResult>;
};

/** Sessions by gameId, plus the app-wide hard block. `gone` and `departed` are set by `GameSession` and are final. */
export const sessionStore = createStore<Root>({ sessions: {}, blocked: null });
const started = new Map<string, Promise<void>>();

const put = (gameId: string, s: SessionState) => sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [gameId]: s } }));
export const blockApp = (reason: BlockReason): void => sessionStore.set({ blocked: reason });
/** Ignored once a deleted game or a tombstone view already explains the removal (LLD 7 section 3.3). */
export function markNeedsLink(gameId: string, reason: NeedsLinkReason): void {
  const state = sessionStore.get().sessions[gameId];
  if (state?.status === "gone" || state?.status === "departed") return;
  // R1 (LLD 7 section 9.4, WC15): the registry entry is cleared with the seat, so the name captured while the session was
  // live is the only one NeedsLink can show.
  const name = state?.status === "live" || state?.status === "needsLink" ? state.name : undefined;
  put(gameId, { status: "needsLink", gameId, reason, ...(name !== undefined && { name }) });
}

/** Keeps the player's own name in the live session, for the NeedsLink copy after a revocation clears the registry. */
export function rememberSeatName(gameId: string, name: string): void {
  const state = sessionStore.get().sessions[gameId];
  if (state?.status !== "live" || state.kind !== "seat" || state.name === name) return;
  put(gameId, { ...state, name });
}
export const markGone = (gameId: string): void => put(gameId, { status: "gone", gameId });
export const markDeparted = (gameId: string, reason: string): void => put(gameId, { status: "departed", gameId, reason });
/** A join stored its seat (session/join.ts): the game is live on its own app, whatever it was before. */
export const markSeated = (gameId: string, playerId: string, secret?: string | null): void =>
  put(gameId, { status: "live", kind: "seat", gameId, appName: gameAppName(gameId), playerId, ...(secret != null && { secret }) });

const questions = new Map<string, (yes: boolean) => void>();
/** The "Switch to this link?" question of a redeem (LLD 7 section 2.4 step 2); `answerSwitch` resolves it once. */
export function askSwitch(gameId: string, name: string | null): Promise<boolean> {
  put(gameId, { status: "confirmSwitch", gameId, name });
  return new Promise((resolve) => questions.set(gameId, resolve));
}
export function answerSwitch(gameId: string, yes: boolean): void {
  const resolve = questions.get(gameId);
  if (!resolve) return;
  questions.delete(gameId);
  put(gameId, { status: "redeeming" });
  resolve(yes);
}
export function resetSessions(): void {
  started.clear();
  questions.clear();
  sessionStore.set({ sessions: {}, blocked: null });
}

function fromRedeem(gameId: string, r: RedeemResult): SessionState {
  if (r.kind === "seat") return { status: "live", kind: "seat", gameId, appName: gameAppName(gameId), playerId: r.playerId, ...(r.secret !== undefined && { secret: r.secret }) };
  if (r.kind === "rateLimited") return { status: "needsLink", gameId, reason: "rateLimited", retryAfterSec: r.retryAfterSec };
  if (r.kind === "notFound") return { status: "needsLink", gameId, reason: "notFound" };
  if (r.kind === "blocked") blockApp(r.reason);
  return { status: "needsLink", gameId, reason: "failed" };
}

async function resolve(gameId: string, deps: SessionDeps): Promise<void> {
  const pending = deps.getPending();
  if (pending?.gameId === gameId) {
    put(gameId, { status: "redeeming" });
    return put(gameId, fromRedeem(gameId, await deps.redeem(gameId, pending.secret, true)));
  }
  const facts = await deps.facts(gameId);
  const r = await resolveSession(gameId, facts);
  switch (r.kind) {
    case "seat": return put(gameId, { status: "live", kind: "seat", gameId, appName: gameAppName(gameId), playerId: r.playerId, ...(facts.storedSecret !== null && { secret: facts.storedSecret }) });
    case "host": return put(gameId, { status: "live", kind: "host", gameId, appName: DEFAULT_APP_NAME });
    case "spectator": return put(gameId, { status: "live", kind: "spectator", gameId, appName: gameAppName(gameId) });
    case "recover": return put(gameId, fromRedeem(gameId, await deps.redeem(gameId, r.secret, false)));
    case "needsLink": return markNeedsLink(gameId, "missing");
    case "invite": return put(gameId, { status: "invite", gameId });
  }
}

/** Idempotent per gameId, so a StrictMode double effect redeems once. A `failed` session may be started again. */
export function startSession(gameId: string, deps: SessionDeps): Promise<void> {
  const state = sessionStore.get().sessions[gameId];
  const failed = state?.status === "needsLink" && state.reason === "failed";
  const existing = started.get(gameId);
  if (existing && !failed) return existing;
  if (state && !failed) return Promise.resolve(); // already known (seeded, or set by markNeedsLink)
  put(gameId, { status: "resolving" });
  const p = resolve(gameId, deps).catch(() => markNeedsLink(gameId, "failed"));
  started.set(gameId, p);
  return p;
}

/** Forgets what was resolved for a game and resolves it again, for a link pasted into the running app. */
export function restartSession(gameId: string, deps: SessionDeps): Promise<void> {
  started.delete(gameId);
  sessionStore.set((r) => {
    const { [gameId]: _, ...sessions } = r.sessions;
    return { ...r, sessions };
  });
  return startSession(gameId, deps);
}

/**
 * The sessions a host sign-in can change: `needsLink` and `invite`. Final `gone`/`departed` states and live or in-flight
 * sessions are left alone, so a host sign-in does not create Firebase apps for games it cannot open.
 */
export function restartableSessions(sessions: Record<string, SessionState>): string[] {
  return Object.entries(sessions)
    .filter(([, s]) => s.status === "needsLink" || s.status === "invite")
    .map(([id]) => id);
}

export const useSession = (gameId: string): SessionState | undefined => useStore(sessionStore, (r) => r.sessions[gameId]);
export const useBlocked = (): BlockReason | null => useStore(sessionStore, (r) => r.blocked);
