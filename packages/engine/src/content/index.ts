// 5.10 (#134): the built-in card packs, the one content source later steps consume (5.11 the reserve,
// 5.12 the wire, 5.13 the web). Pure data behind a typed accessor: no I/O, no sorting at load, no shared
// mutable state. The adult pack composes the family pack plus mature extras; the family texts exist once.
import type { PackId } from "@dc/contracts";
import { ADULT_GREEN, ADULT_RED } from "./adult";
import { FAMILY_GREEN, FAMILY_RED } from "./family";

export type { PackId };

export interface Pack {
  readonly id: PackId;
  readonly rating: PackId; // family or adult; equals the id at launch (profanity gates offers, not cards)
  readonly version: number; // content version, 1
  readonly red: readonly string[];
  readonly green: readonly string[];
}

/** The packs a host can pick, in display order. Frozen: the accessor never builds a fresh list. */
export const PACK_IDS: readonly PackId[] = Object.freeze(["family", "adult"] as PackId[]);

const PACK_VERSION = 1;

const FAMILY: Pack = Object.freeze({
  id: "family",
  rating: "family",
  version: PACK_VERSION,
  red: FAMILY_RED,
  green: FAMILY_GREEN,
});

// Authored order: the family arrays first, then the extras. Built once, not per call, so repeated calls are equal and unmutatable.
const ADULT: Pack = Object.freeze({
  id: "adult",
  rating: "adult",
  version: PACK_VERSION,
  red: Object.freeze([...FAMILY_RED, ...ADULT_RED]),
  green: Object.freeze([...FAMILY_GREEN, ...ADULT_GREEN]),
});

const PACKS: Readonly<Record<PackId, Pack>> = Object.freeze({ family: FAMILY, adult: ADULT });

/** The pack for `id`. Returns frozen data that is the same on every call. */
export function getPack(id: PackId): Pack {
  const pack = PACKS[id];
  if (pack === undefined) throw new Error(`unknown pack id: ${String(id)}`);
  return pack;
}
