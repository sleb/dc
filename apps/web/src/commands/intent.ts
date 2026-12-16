// One user intent (LLD 7 section 5.1): which slot it takes, and what is frozen on it.
import type { ClientCommandType, CommandEnvelope } from "@dc/contracts";

export type Slot = "submit" | "pick" | "host" | "draft" | "lifecycle" | "talk" | `vote:${number}`;
export type PayloadOf<T extends ClientCommandType> = Extract<CommandEnvelope, { type: T }>["payload"];
/** What a screen shows for a held slot; `until` is set for `limited` only. */
export type SlotState = { type: ClientCommandType; phase: "pending" | "backoff" | "still_trying" | "limited"; until?: number };

/** The commands whose envelope requires `expectedVersion` (LLD 5 section 2.4). */
export const REQUIRES_EXPECTED: ReadonlySet<ClientCommandType> = new Set(["confirmSubmission", "writeIn", "closeSubmissions", "pickWinner", "passJudging"]);

/** A `Record`, so a new command type is a compile error until it has a slot. */
const SLOTS: Record<Exclude<ClientCommandType, "castVote">, Slot> = {
  confirmSubmission: "submit", writeIn: "submit", redraw: "submit",
  pickWinner: "pick",
  saveDraft: "draft",
  startGame: "lifecycle", finishWriting: "lifecycle", leave: "lifecycle", endGame: "lifecycle",
  updateSettings: "host", removePlayer: "host", removeCard: "host", closeSubmissions: "host", passJudging: "host",
  setTableTalk: "talk",
};

export const slotFor = <T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Slot =>
  type === "castVote" ? `vote:${(payload as PayloadOf<"castVote">).round}` : SLOTS[type as Exclude<ClientCommandType, "castVote">];

/** Equality of two JSON payloads; a key holding `undefined` is the same as an absent one. */
export function samePayload(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => samePayload(x[k], y[k]));
}
