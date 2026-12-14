import { en, type MessageKey } from "./en";

/** `{name}` substitution, shared by `t()` and the lazy screens' own copy (LLD 7 sections 9.3 and 10.1). */
export const format = (text: string, params?: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return format(en[key], params);
}
