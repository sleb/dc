import type { Role } from "./registry";
export const DEFAULT_APP_NAME = "[DEFAULT]";
export const gameAppName = (gameId: string): string => `game-${gameId}`;
/** What the session resolver knows, gathered by the caller (LLD 7 section 3.2). Only `hostViewDocExists` may be slow. */
export type Facts = {
  gameUserUid: string | null;
  gameUserAnonymous: boolean;
  hostSignedIn: boolean;
  registryRole: Role | null;
  storedSecret: string | null;
  /** A one-shot server read of `views/{hostUid}`; called only when the registry does not already say host. */
  hostViewDocExists(): Promise<boolean>;
};
export type Resolution =
  | { kind: "seat"; playerId: string }
  | { kind: "host" }
  | { kind: "recover"; secret: string }
  | { kind: "spectator" }
  | { kind: "invite" }
  | { kind: "needsLink" };
export async function resolveSession(gameId: string, facts: Facts): Promise<Resolution> {
  const prefix = `seat:${gameId}:`;
  if (facts.gameUserUid?.startsWith(prefix)) return { kind: "seat", playerId: facts.gameUserUid.slice(prefix.length) };
  if (facts.hostSignedIn && (facts.registryRole === "host" || (await facts.hostViewDocExists()))) return { kind: "host" };
  if (facts.gameUserUid === null && facts.registryRole === "seat") return facts.storedSecret ? { kind: "recover", secret: facts.storedSecret } : { kind: "needsLink" };
  if (facts.gameUserUid !== null && facts.gameUserAnonymous) return { kind: "spectator" };
  return { kind: "invite" };
}
