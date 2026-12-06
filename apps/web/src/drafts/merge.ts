// The pure draft merge (LLD 7 section 6.3): the Engine stores the `clean()` form of a card, and the web may not import
// `@dc/engine` (LLD 0 P5), so the key is mirrored from `packages/engine/src/moderation/index.ts` `clean()` plus case folding.
// NFC, trim, collapse every whitespace run to one space, then fold case.
import type { Draft } from "@dc/contracts";

export const mergeKey = (text: string): string => text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

/** What `saveDraft` sends: trimmed, blank rows dropped, order and case kept (the Engine cleans and stores them). */
export function sendable(draft: Draft): Draft {
  const rows = (texts: string[]): string[] => texts.map((t) => t.trim()).filter((t) => t !== "");
  return { red: rows(draft.red), green: rows(draft.green) };
}

const keyed = (draft: Draft): { red: string[]; green: string[] } => {
  const clean = sendable(draft);
  return { red: clean.red.map(mergeKey), green: clean.green.map(mergeKey) };
};

/** Equality of the sendable form, per colour, by the merge key, so a server-clean `The  DMV` equals local `The DMV`. */
export function sameDraft(a: Draft, b: Draft): boolean {
  const [x, y] = [keyed(a), keyed(b)];
  const same = (left: string[], right: string[]): boolean => left.length === right.length && left.every((k, i) => k === right[i]);
  return same(x.red, y.red) && same(x.green, y.green);
}

/**
 * Each color is a set of normalized texts: keep local edits, honour remote deletions, append remote additions without a
 * duplicate key, never reorder the local cards (LLD 7 section 6.3).
 */
export function merge3(base: string[], local: string[], remote: string[]): string[] {
  const b = new Set(base.map(mergeKey));
  const r = new Set(remote.map(mergeKey));
  const removedRemote = new Set([...b].filter((k) => !r.has(k)));
  const addedRemote = remote.filter((t) => !b.has(mergeKey(t)));
  const kept = local.filter((t) => !removedRemote.has(mergeKey(t)));
  const have = new Set(kept.map(mergeKey));
  return [...kept, ...addedRemote.filter((t) => !have.has(mergeKey(t)))];
}
