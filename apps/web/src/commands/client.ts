import type { MessageKey } from "../i18n/en";

export type Message = { key: MessageKey; params?: Record<string, string | number> };
export type Outcome =
  | { kind: "applied"; replay: boolean; draftSeq?: number }
  | { kind: "rejected"; reason: string; detail?: string; message: Message; retryAfterMs?: number }
  | { kind: "failed"; message: Message }
  | { kind: "unconfirmed" }
  | { kind: "busy" }
  | { kind: "unavailable" };
