import type { Facts } from "./resolve";
import type { RedeemResult } from "./redeem";
import type { PendingRejoin } from "./boot";
export type BlockReason = "outdated" | "schema" | "appcheck";
export type NeedsLinkReason = "missing" | "notFound" | "rateLimited" | "revoked";
export type SessionState =
  | { status: "resolving" }
  | { status: "redeeming" }
  | { status: "live"; kind: "seat" | "host" | "spectator"; gameId: string; appName: string; playerId?: string }
  | { status: "invite"; gameId: string }
  | { status: "needsLink"; gameId: string; reason: NeedsLinkReason; retryAfterSec?: number };
export type SessionDeps = {
  getPending(): PendingRejoin | null;
  facts(gameId: string): Promise<Facts>;
  redeem(gameId: string, secret: string, fromLink: boolean): Promise<RedeemResult>;
};
import type { Store } from "../lib/store";
export const sessionStore: Store<{ sessions: Record<string, SessionState>; blocked: BlockReason | null }> = undefined as never;
export function startSession(_gameId: string, _deps: SessionDeps): Promise<void> {
  throw new Error("not implemented");
}
export function useSession(_gameId: string): SessionState | undefined {
  throw new Error("not implemented");
}
export function useBlocked(): BlockReason | null {
  throw new Error("not implemented");
}
export function blockApp(_reason: BlockReason): void {
  throw new Error("not implemented");
}
export function markNeedsLink(_gameId: string, _reason: NeedsLinkReason): void {
  throw new Error("not implemented");
}
export function resetSessions(): void {
  throw new Error("not implemented");
}
