import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// #155: LLD 7 section 7.1a, the table scene contract, is checked for structure, privacy and arithmetic. The prose is
// cross-checked by hand against LLD 2 section 4.2 and LLD 7 section 7.2.
//   S1  one non-trivial sub-heading per scene and per contract part;
//   S2  every transition row has a Reads cell that is only whitelisted tokens;
//   S3  every Reads token is on the whitelist and is a real member of the right LLD 2 section 4.2 interface;
//   S4  the #53 screenshot is cited, the LLD is said to win, the pool anonymity rule is stated, and no row other than the
//       withdrawn-card dissolve reads both the reveal and a seat's identity;
//   S5  the slot layout lists are parsed from the doc and the position formula is checked for every (N, viewerSlot);
//   S6  the 1.8 s cap arithmetic holds.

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

/** The #144 public fields of the view. */
export const WHITELIST_144 = [
  "phase", "round.number", "round.green", "round.submittedBy", "round.reveal", "round.judgeId",
  "players[].score", "players[].progress", "players[].cardsLeft", "players[].departure", "players[].status",
  "players[].joinOrder", "players[].name", "players[].id", "resolved", "target", "waitingOn", "pause", "paused",
  "you.hand", "you.yourSubmission", "you.turn",
];
/** The additions this step names (all in LLD 2 section 4.2), and the one named read outside the view. */
export const ADDITIONS = ["audience", "round.phase", "winnerId", "version", "players[].isHost", "awards", "players[].talk"];
export const NON_VIEW_READS = ["rounds/{resolved}"];
const ALLOWED = new Set([...WHITELIST_144, ...ADDITIONS, ...NON_VIEW_READS]);

const SCENES = ["lobby", "writing", "submitting", "judging", "result", "pause", "departure", "over", "spectator"];
const PARTS = ["transitions", "timing", "skip", "accessibility", "seat model", "slots"];

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The Reads cells of the Transitions table: the motion name and the cell text, per body row. */
export function readsRows(transitions: string): { motion: string; cell: string }[] {
  const rows = transitions.split("\n").filter((l) => l.trim().startsWith("|"));
  const header = rows[0]?.split("|").map((c) => c.trim()) ?? [];
  const col = header.indexOf("Reads");
  if (col < 0) return [];
  return rows.slice(2).map((r) => {
    const cells = r.split("|").map((c) => c.trim());
    return { motion: cells[1] ?? "", cell: cells[col] ?? "" };
  });
}
const tokensOf = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);

/** The top-level member names of each interface of LLD 2 section 4.2 (comments dropped, nested braces skipped). */
export function interfaceMembers(types: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of types.matchAll(/interface (\w+)[^{\n]*\{[ \t]*(?:\/\/[^\n]*)?\n([\s\S]*?)\n\}/g)) {
    let depth = 0;
    let top = "";
    for (const ch of (m[2] as string).replace(/\/\/[^\n]*/g, "")) {
      if (ch === "{" || ch === "[" || ch === "<" || ch === "(") depth++;
      else if (ch === "}" || ch === "]" || ch === ">" || ch === ")") depth--;
      else if (depth === 0) top += ch;
    }
    out.set(m[1] as string, new Set([...top.matchAll(/(\w+)\??\s*:/g)].map((f) => f[1] as string)));
  }
  return out;
}

/** Whether a token is a real field of the LLD 2 section 4.2 interface it names. */
export function inView(token: string, members: Map<string, Set<string>>, types: string): boolean {
  if (token === "audience") return /audience: "player"/.test(types);
  const [scope, field] = token.startsWith("round.")
    ? ["RoundPublic", token.slice(6)]
    : token.startsWith("players[].")
      ? ["PlayerPublic", token.slice(10)]
      : token.startsWith("you.")
        ? ["YouView", token.slice(4)]
        : ["LiveViewBase", token];
  return members.get(scope)?.has(field as string) ?? false;
}

type Pt = [number, number];
const coords = (line: string): Pt[] => [...line.matchAll(/\((\d+),(\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);

/** The reference position of list index k of N seats, as section 7.1a states it (#179: one set of lists, square box). */
export function listFor(n: number, lists: { 3: Pt[]; 4: Pt[]; 5: Pt[] }): Pt[] {
  if (n === 3) return lists[3];
  if (n === 4) return lists[4];
  if (n === 5) return lists[5];
  return Array.from({ length: n }, (_, k) => [Math.round(50 - 40 * Math.sin((2 * Math.PI * k) / n)), Math.round(50 + 40 * Math.cos((2 * Math.PI * k) / n))] as Pt);
}

/** Plan length by the Timing rule: the sum of the steps, compressed to the cap. */
export function compress(steps: number[], cap = 1800): number {
  const total = steps.reduce((a, b) => a + b, 0);
  return total > cap ? total * (cap / total) : total;
}

const lld7 = await read("docs/lld/07-web-client.md");
const lld2 = await read("docs/lld/02-view-projector.md");
const contract = section(lld7, "### 7.1a Table scene contract");
const headings = contract.split("\n").filter((l) => l.startsWith("#### ")).map((l) => l.slice(5).trim());
const body = (h: string) => section(contract, `#### ${h}`);

describe("LLD 7 section 7.1a table scene contract (#155)", () => {
  test("S0 section 7.1a exists", () => {
    expect(contract.trim().length).toBeGreaterThan(0);
  });

  test("S1 every scene has a non-trivial sub-heading", () => {
    for (const s of SCENES) {
      const h = headings.find((x) => x.toLowerCase() === `scene: ${s}`);
      expect(h).toBeDefined();
      expect(words(body(h as string))).toBeGreaterThanOrEqual(25);
    }
  });

  test("S1 every contract part has a non-trivial sub-heading", () => {
    for (const p of PARTS) {
      const h = headings.find((x) => x.toLowerCase() === p || x.toLowerCase().startsWith(`${p} `));
      expect(h).toBeDefined();
      expect(words(body(h as string))).toBeGreaterThanOrEqual(25);
    }
  });

  test("S1 the intro names every allowed field", () => {
    const intro = contract.split("\n#### ")[0] ?? "";
    for (const t of ALLOWED) expect(intro).toContain(`\`${t}\``);
  });

  const transitions = body("Transitions");
  const rows = readsRows(transitions);

  test("S2 every transition row's Reads cell is tokens only", () => {
    expect(rows.length).toBeGreaterThanOrEqual(12);
    for (const { motion, cell } of rows) {
      expect(tokensOf(cell).length, motion).toBeGreaterThan(0);
      expect(cell.replace(/`[^`]+`/g, "").replace(/[,\s]/g, ""), `${motion}: prose in Reads`).toBe("");
    }
  });

  test("S3 every Reads token is allowed and a real member of its LLD 2 section 4.2 interface", () => {
    const types = section(lld2, "### 4.2 Types");
    const members = interfaceMembers(types);
    expect(members.get("PlayerPublic")?.has("joinOrder")).toBe(true);
    expect(members.get("RoundPublic")?.has("submittedBy")).toBe(true);
    for (const { cell } of rows)
      for (const t of tokensOf(cell)) {
        expect(ALLOWED.has(t), t).toBe(true);
        if (NON_VIEW_READS.includes(t)) expect(lld2).toContain("RoundDoc");
        else expect(inView(t, members, types), `${t} is not a field of LLD 2 4.2`).toBe(true);
      }
  });

  test("S3 a path that does not exist is not a member (the check can fail)", () => {
    const types = section(lld2, "### 4.2 Types");
    const members = interfaceMembers(types);
    expect(inView("round.author", members, types)).toBe(false);
    expect(inView("players[].hand", members, types)).toBe(false);
    expect(inView("round.green", members, types)).toBe(true);
    // #168: players[].talk is a real PlayerPublic member and the whitelist admits it; a planted non-member beside it still fails.
    expect(inView("players[].talk", members, types)).toBe(true);
    expect(ADDITIONS).toContain("players[].talk");
    expect(ALLOWED.has("players[].talk")).toBe(true);
    expect(inView("players[].emote", members, types)).toBe(false);
  });

  test("S4 cites #53 and says the LLD wins", () => {
    expect(contract).toContain("#53");
    expect(contract).toMatch(/LLD[^.\n]*\b(wins|prevails|overrides|governs)\b/i);
  });

  test("S4 the pool anonymity rule is stated and no row pairs the reveal with a seat", () => {
    expect(contract).toMatch(/interchangeable/);
    expect(contract).toMatch(/submissionId/);
    expect(contract).toMatch(/6\.7/);
    expect(contract).toMatch(/do not correlate/);
    for (const { motion, cell } of rows) {
      if (motion === "Withdrawn card dissolve") continue;
      const t = tokensOf(cell);
      const seatLink = t.includes("round.submittedBy") || t.includes("players[].id");
      expect(t.includes("round.reveal") && seatLink, `${motion} pairs the reveal with a seat`).toBe(false);
    }
    // #168: the talk bubble row reads talk and a seat id, never a card or the reveal.
    const talkRow = rows.find((r) => r.motion === "Talk bubble");
    expect(talkRow).toBeDefined();
    expect(tokensOf(talkRow!.cell).sort()).toEqual(["players[].id", "players[].talk"]);
  });

  const lines = body("Slots").split("\n");
  const pick = (label: string): Pt[] => coords(lines.find((l) => l.includes(`**${label}`)) ?? "");
  const lists = { 3: pick("3 seats"), 4: pick("4 seats"), 5: pick("5 seats") };

  test("S5 the documented lists have the right lengths", () => {
    expect([lists[3].length, lists[4].length, lists[5].length]).toEqual([3, 4, 5]);
  });

  test("S5 for every (N, viewerSlot) the viewer has the maximum y and positions are distinct and in bounds", () => {
    for (let n = 3; n <= 10; n++) {
      const list = listFor(n, lists);
      expect(list.length).toBe(n);
      expect(new Set(list.map((p) => p.join(","))).size, `N=${n} distinct`).toBe(n);
      for (const [x, y] of list) {
        expect(x >= 0 && x <= 100 && y >= 0 && y <= 100).toBe(true);
      }
      const maxY = Math.max(...list.map((p) => p[1]));
      for (let viewer = 0; viewer < n; viewer++) {
        const at = (slot: number) => list[(((slot - viewer) % n) + n) % n] as Pt;
        expect(at(viewer)[1], `N=${n} viewer ${viewer}`).toBe(maxY);
      }
    }
  });

  test("S6 the cap arithmetic: the worst plan compresses to exactly 1.8 s, a short one is untouched", () => {
    expect(compress([750, 400, 720])).toBeCloseTo(1800, 6);
    expect(compress([250, 250, 1260])).toBe(1760);
    for (const steps of [[250, 250, 750, 400, 720, 780, 1260, 400], [1260, 400]]) expect(compress(steps)).toBeLessThanOrEqual(1800);
    expect(contract).toContain("750 + 400 + 720 = 1870");
    expect(contract).toMatch(/1800 ms/);
  });
});
