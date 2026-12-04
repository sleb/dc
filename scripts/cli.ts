// The CLI plumbing the repo scripts repeat (LLD 0 section 3): value narrowing, one printable message, and the flag parser
// whose error strings are part of the scripts' contracts (`ops-apply`, `wait-indexes`, `smoke`).

export const objectOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

export const stringOf = (v: unknown): string => (typeof v === "string" ? v : "");

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const lastLineOf = (s: string): string => s.trim().split("\n").filter(Boolean).at(-1) ?? "(no message)";

export type FlagSpec =
  | { kind: "string"; required?: boolean; default?: string }
  | { kind: "int"; required?: boolean; default?: number; min?: number; max?: number; /** The unit word in the error, e.g. "whole number of minutes". */ unit?: string };

export type Flags = Record<string, string | number>;

/** Parses `--flag value` pairs against `spec`. Returns an error message (the scripts' existing shape) on bad arguments. */
export function parseFlags(argv: readonly string[], spec: Readonly<Record<string, FlagSpec>>): Flags | string {
  const out: Flags = {};
  for (const [name, s] of Object.entries(spec)) if (s.default !== undefined) out[name] = s.default;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] as string;
    const name = flag.startsWith("--") ? flag.slice(2) : "";
    const s = spec[name];
    if (s === undefined) return `unknown argument: ${flag}`;
    const value = argv[i + 1];
    if (!value) return `${flag} needs a value`;
    if (s.kind === "string") out[name] = value;
    else {
      const n = Number(value);
      if (!Number.isInteger(n) || (s.min !== undefined && n < s.min) || (s.max !== undefined && n > s.max)) return `${flag} needs a ${s.unit ?? "whole number"}`;
      out[name] = n;
    }
    i += 1;
  }
  for (const [name, s] of Object.entries(spec)) if (s.required === true && out[name] === undefined) return `--${name} is required`;
  return out;
}
