import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// #155: LLD 7 section 7.1a, the table scene contract, is checked for structure and for privacy. This test checks
// headings and field names only; the prose is cross-checked by hand against LLD 2 section 4.2 and LLD 7 section 7.2.
//   S1  one sub-heading per scene and per contract part;
//   S2  every transition row has a Reads cell naming at least one field;
//   S3  every Reads token is on the #144 public-field whitelist and its field name appears in LLD 2 section 4.2
//       (so a row cannot read another seat's hand, an author field, or any private data);
//   S4  the #53 screenshot is cited and the LLD is said to win.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => Bun.file(join(ROOT, path)).text();

/** The text under a markdown heading, up to the next heading of the same or a higher level. */
function section(md: string, heading: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return "";
  const level = /^#+/.exec(heading)?.[0].length ?? 0;
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && (/^#+/.exec(l)?.[0].length ?? 0) <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

export const WHITELIST = new Set([
  "phase",
  "round.number",
  "round.green",
  "round.submittedBy",
  "round.reveal",
  "round.judgeId",
  "players[].score",
  "players[].progress",
  "players[].cardsLeft",
  "players[].departure",
  "players[].status",
  "players[].joinOrder",
  "players[].name",
  "players[].id",
  "resolved",
  "target",
  "waitingOn",
  "pause",
  "paused",
  "you.hand",
  "you.yourSubmission",
  "you.turn",
]);

const SCENES = ["lobby", "writing", "submitting", "judging", "result", "pause", "departure", "over", "spectator"];
const PARTS = ["transitions", "timing", "skip", "accessibility", "seat model", "slots"];

/** The Reads column's backticked tokens, one array per body row of the Transitions table. */
export function readsOf(transitions: string): string[][] {
  const rows = transitions.split("\n").filter((l) => l.trim().startsWith("|"));
  const header = rows[0]?.split("|").map((c) => c.trim()) ?? [];
  const col = header.indexOf("Reads");
  if (col < 0) return [];
  return rows
    .slice(2)
    .map((r) => r.split("|").map((c) => c.trim())[col] ?? "")
    .map((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string));
}

describe("LLD 7 section 7.1a table scene contract (#155)", async () => {
  const lld7 = await read("docs/lld/07-web-client.md");
  const lld2 = await read("docs/lld/02-view-projector.md");
  const contract = section(lld7, "### 7.1a Table scene contract");
  const headings = contract
    .split("\n")
    .filter((l) => l.startsWith("#### "))
    .map((l) => l.slice(5).trim().toLowerCase());

  test("S0 section 7.1a exists", () => {
    expect(contract.trim().length).toBeGreaterThan(0);
  });

  test("S1 every scene has a sub-heading", () => {
    for (const s of SCENES) expect(headings.some((h) => h === `scene: ${s}`)).toBe(true);
  });

  test("S1 every contract part has a sub-heading", () => {
    for (const p of PARTS) expect(headings.some((h) => h === p || h.startsWith(`${p} `))).toBe(true);
  });

  const transitions = section(contract, "#### Transitions");

  test("S2 every transition row has a non-empty Reads cell", () => {
    const rows = readsOf(transitions);
    expect(rows.length).toBeGreaterThanOrEqual(7);
    for (const tokens of rows) expect(tokens.length).toBeGreaterThan(0);
  });

  test("S3 every Reads token is whitelisted and named in LLD 2 section 4.2", () => {
    const types = section(lld2, "### 4.2 Types");
    for (const tokens of readsOf(transitions))
      for (const t of tokens) {
        expect(WHITELIST.has(t)).toBe(true);
        const name = t.split(".").pop()?.replace("[]", "") ?? t;
        expect(new RegExp(`\\b${name}\\b`).test(types)).toBe(true);
      }
  });

  test("S4 cites #53 and says the LLD wins", () => {
    expect(contract).toContain("#53");
    expect(contract).toMatch(/the LLD wins/i);
  });
});
