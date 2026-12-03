import type { ClientCommandType, CommandEnvelope } from "@dc/contracts";

export type Slot = "submit" | "pick" | "host" | "draft" | "lifecycle" | `vote:${number}`;
export type PayloadOf<T extends ClientCommandType> = Extract<CommandEnvelope, { type: T }>["payload"];
export type SlotState = { type: ClientCommandType; phase: "pending" | "backoff" | "still_trying" | "limited"; until?: number };

export const REQUIRES_EXPECTED: ReadonlySet<ClientCommandType> = new Set();
export const slotFor = <T extends ClientCommandType>(_type: T, _payload: PayloadOf<T>): Slot => "host";
export const samePayload = (_a: unknown, _b: unknown): boolean => false;
