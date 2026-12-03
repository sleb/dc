import { en, type MessageKey } from "./en";

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return en[key].replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
}
