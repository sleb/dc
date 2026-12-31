// One-off check for #299: moving table detail below its table loses nothing. Usage: bun scripts/docs-preserve.ts <base-sha>
// Compares each changed docs file with its base. Exits 1 on anything LOST.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

const KINDS: Record<string, RegExp> = {
  word: /[\p{L}\p{N}_]+(?:['’.-][\p{L}\p{N}_]+)*/gu,
  symbol: /[<>≥≤→×✓≠!=%+]/g,
  code: /`[^`\n]+`/g,
  id: /\b[A-Z]{1,4}-?\d+[a-z]?\b/g,
  unit: /\d+(?:\.\d+)?\s?(?:ms|s|h|px|%|KB|MB|:1)(?![A-Za-z])/g,
  citation: /(?:sections?|LLD|HLD|§)\s?\d+(?:\.\d+)*[a-z]?/g,
  issue: /#\d+/g,
  link: /\]\([^)]*\)/g,
};

type Bag = Map<string, number>;

export function tokens(text: string): Bag {
  const bag: Bag = new Map();
  // A fence line's three backticks would pair with the next span's.
  const read = text.replace(/^\s*```.*$/gm, "");
  for (const [kind, re] of Object.entries(KINDS)) {
    for (const m of read.matchAll(re)) {
      const key = `${kind} ${m[0]}`;
      bag.set(key, (bag.get(key) ?? 0) + 1);
    }
  }
  return bag;
}

/** Tokens `from` has more of than `to`. */
export const missing = (from: Bag, to: Bag): string[] =>
  [...from].filter(([key, n]) => (to.get(key) ?? 0) < n).map(([key, n]) => `${key} (${n - (to.get(key) ?? 0)})`);

interface Row { first: string; text: string; at: number; end: number }

/** Table rows outside fences; `end` is the line index just past the row's table. */
export function rows(body: string): Row[] {
  const lines = body.split("\n");
  const out: Row[] = [];
  let fence = false;
  let open: Row[] = [];
  lines.concat("").forEach((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence;
    if (!fence && line.trim().startsWith("|")) {
      open.push({ first: line.trim().split(/(?<!\\)\|/)[1]?.trim() ?? "", text: line, at: i + 1, end: 0 });
    } else {
      out.push(...open.map((row) => ({ ...row, end: i })));
      open = [];
    }
  });
  return out;
}

/** The detail block headed `**first**` after the row's table, before the next heading or table. */
export function block(body: string, row: Row): string {
  const lines = body.split("\n");
  for (let i = row.end; i < lines.length && !/^(#+ |\s*\|)/.test(lines[i]!); i++) {
    if (lines[i] !== `**${row.first}**`) continue;
    const found: string[] = [];
    for (let j = i + 1; j < lines.length && /^(\s*$|\s*- )/.test(lines[j]!); j++) found.push(lines[j]!);
    return found.join("\n");
  }
  return "";
}

/** Problems of the form "LOST ..." for one file, per file and per table row. */
export function compare(path: string, before: string, after: string): string[] {
  const problems = missing(tokens(before), tokens(after)).map((t) => `LOST ${path}: ${t}`);
  const newRows = rows(after);
  const used = new Map<string, number>();
  for (const old of rows(before)) {
    const nth = used.get(old.first) ?? 0;
    used.set(old.first, nth + 1);
    // A first cell that was itself too long keeps its opening words; the rest is in the block they head.
    const now = newRows.filter((r) => r.first === old.first)[nth] ?? newRows.find((r) => r.first !== "" && (old.first.startsWith(`${r.first}:`) || old.first.startsWith(`${r.first} (`)));
    if (!now) {
      problems.push(`LOST ${path}:${old.at}: row "${old.first}"`);
      continue;
    }
    const lost = missing(tokens(old.text), tokens(`${now.text}\n${block(after, now)}`));
    problems.push(...lost.map((t) => `LOST ${path}:${old.at}: row "${old.first}": ${t}`));
  }
  return problems;
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base) throw new Error("usage: bun scripts/docs-preserve.ts <base-sha>");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  const files = git("diff", "--name-only", base, "--", "docs").split("\n").filter((f) => f.endsWith(".md"));
  let lost = 0;
  for (const path of files) {
    const before = git("show", `${base}:${path}`);
    const after = readFileSync(join(ROOT, path), "utf8");
    const problems = compare(path, before, after);
    const added = missing(tokens(after), tokens(before)).filter((t) => t.startsWith("word "));
    lost += problems.length;
    console.log(`${path}: ${rows(before).length} old rows, ${problems.length} lost, ${added.length} distinct words added`);
    for (const p of problems) console.log(`  ${p}`);
    if (added.length > 0) console.log(`  added: ${added.map((t) => t.slice(5)).join(", ")}`);
  }
  console.log(`${files.length} files, ${lost} lost`);
  process.exit(lost === 0 ? 0 : 1);
}
