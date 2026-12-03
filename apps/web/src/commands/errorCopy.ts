import type { MessageKey } from "../i18n/en";

export function errorCopy(_reason: string, _detail?: string, _context?: "join" | "removeCard"): MessageKey {
  return "error.generic";
}
