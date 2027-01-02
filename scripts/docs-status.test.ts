import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

// Design documents say what is built and what is still open (docs/documentation.md sections 5 and DT6; docs/testing.md
// 4.12), and keep table cells and prose blocks short enough to scan (DT9). Only presence, form and length are checked:
// whether a claim is true of the code is a review's job.

const ROOT = join(import.meta.dir, "..");
/** How far down a status line may sit. */
const HEAD_LINES = 6;

const statusLines = (body: string) => body.split("\n").map((text, i) => ({ text, at: i + 1 })).filter((l) => /^Status:/.test(l.text));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** No status line may carry a draft version label. */
const draftProblems = (path: string, body: string): string[] =>
  statusLines(body).filter((l) => /\bdraft v/i.test(l.text)).map((l) => `${path}:${l.at}: status says "draft v"`);

const oneAtTop = (path: string, body: string): string[] => {
  const lines = statusLines(body);
  return lines.length === 1 && lines[0]!.at <= HEAD_LINES ? [] : [`${path}: needs exactly one status line in the first ${HEAD_LINES} lines`];
};

/**
 * An LLD has one status line near the top: `Status: Built: ...`, then optionally `Designed only: a (Mn); b (no milestone).`
 * One milestone covers its whole `;`-separated item, commas included.
 */
function lldProblems(path: string, body: string): string[] {
  const missing = oneAtTop(path, body);
  if (missing.length > 0) return missing;
  const { text, at } = statusLines(body)[0]!;
  const problems: string[] = [];
  if (!/^Status: Built: \S/.test(text)) problems.push(`${path}:${at}: status needs "Built:"`);
  const [built, ...designed] = text.split("Designed only:");
  if (/designed only|not built/i.test([built, ...designed].join(" "))) {
    problems.push(`${path}:${at}: say what is unbuilt only as "Designed only:"`);
  }
  if (!designed.every((part) => part.split(";").every((item) => /\((M\d+|no milestone)\)/.test(item)))) {
    problems.push(`${path}:${at}: every "Designed only:" item needs a milestone, "(Mn)" or "(no milestone)"`);
  }
  return [...problems, ...draftProblems(path, body)];
}

/** The longest a settled open-question entry may be, in characters. */
const RESOLVED_MAX = 200;

/**
 * An LLD's open questions are one per line, `N. **Title.** Resolved…` or `…Open: …`, numbered 1 to n. A settled one reads
 * `Resolved: …` or `Resolved (#n, …): …`, is short, and names where the answer lives.
 */
function questionProblems(path: string, body: string): string[] {
  const lines = body.split("\n");
  const start = lines.findIndex((text) => /^## .*open questions/i.test(text));
  if (start < 0) return [`${path}: needs an "Open questions" section`];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (let i = start + 1; i < lines.length && !lines[i]!.startsWith("## "); i++) {
    const text = lines[i]!;
    if (text.trim() === "") continue;
    const fail = (why: string) => problems.push(`${path}:${i + 1}: ${why}`);
    const entry = /^(\d+)\. \*\*(?:(?!\*\*).)+\*\* (Resolved|Open)\b/.exec(text);
    if (!entry) {
      fail('not an entry of the form "N. **Title.** Resolved" or "Open"');
      continue;
    }
    const [head, number, state] = entry;
    if (seen.has(number!)) fail(`number ${number} is used twice`);
    seen.add(number!);
    if (state !== "Resolved") {
      if (!/^: \S/.test(text.slice(head.length))) fail('an open entry reads "Open: …"');
      continue;
    }
    if (!/^(?: \(#\d+(?:, #\d+)*\))?: \S/.test(text.slice(head.length))) fail('a settled entry reads "Resolved: …" or "Resolved (#n): …"');
    if (text.length > RESOLVED_MAX) fail(`a settled entry is at most ${RESOLVED_MAX} characters, this is ${text.length}`);
    if (!/\bsections? \d|\bLLD \d|\bHLD\b|\bgameplay\b|\btech-stack\b/.test(text.slice(head.length))) {
      fail("a settled entry names where the answer lives (a section, LLD, HLD, gameplay or tech-stack)");
    }
  }
  // A dropped or folded entry leaves a gap (DT10). Dropping the last one is not seen.
  const numbers = [...seen].map(Number);
  if (numbers.some((n, i) => n !== i + 1)) problems.push(`${path}: entry numbers must run 1 to ${numbers.length} in order, not ${numbers.join(", ")}`);
  return problems;
}

/** The HLD and tech-stack describe the whole design: their status line has no fixed form, but there is one. */
const designProblems = (path: string, body: string): string[] => [...oneAtTop(path, body), ...draftProblems(path, body)];

/** The longest a table cell of an LLD may be, in characters as read: a link counts as its text. */
const CELL_MAX = 300;

/** The cells of a table line. An escaped pipe is text; a delimiter row has no cells to read. */
function cellsOf(line: string): string[] {
  const parts = line.trim().split(/(?<!\\)\|/).slice(1);
  if (parts.at(-1)?.trim() === "") parts.pop();
  const cells = parts.map((part) => part.trim());
  return cells.every((cell) => /^:?-+:?$/.test(cell)) ? [] : cells;
}

/** Link targets are not read: a link counts as its text. */
const asRead = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");

/** Every line outside fenced blocks (the fence lines count as inside), and the line of a fence left open. */
function walk(body: string): { lines: { text: string; at: number; fenced: boolean }[]; openFence: number | undefined } {
  let fence = "";
  let openedAt = 0;
  const lines = body.split("\n").map((text, i) => {
    // A backtick fence's info string holds no backtick: otherwise the line is an inline span.
    const mark = /^\s*(```+(?=[^`]*$)|~~~+)/.exec(text)?.[1];
    let fenced = true;
    if (fence) {
      if (mark?.startsWith(fence)) fence = "";
    } else if (mark) {
      fence = mark;
      openedAt = i + 1;
    } else {
      fenced = false;
    }
    return { text, at: i + 1, fenced };
  });
  return { lines, openFence: fence ? openedAt : undefined };
}

/** Every table cell outside fenced blocks, with its line and length as read, and the line of a fence left open. */
function scanTables(body: string): { cells: { at: number; length: number }[]; openFence: number | undefined } {
  const { lines, openFence } = walk(body);
  const cells = lines
    .filter((line) => !line.fenced && line.text.trim().startsWith("|"))
    .flatMap((line) => cellsOf(line.text).map((cell) => ({ at: line.at, length: asRead(cell).length })));
  return { cells, openFence };
}

const tableCells = (body: string) => scanTables(body).cells;

function cellProblems(path: string, body: string): string[] {
  const { cells, openFence } = scanTables(body);
  const long = cells
    .filter((cell) => cell.length > CELL_MAX)
    .map((cell) => `${path}:${cell.at}: a table cell is at most ${CELL_MAX} characters, this is ${cell.length}`);
  return openFence === undefined ? long : [...long, `${path}:${openFence}: a fence is never closed, so the cells after it are not read`];
}

/** The longest a paragraph or list item of an LLD may be, in characters as read. */
const BLOCK_MAX = 600;

const LIST_MARKER = /^\s*(?:[-*+]|(\d{1,9})[.)])(?:\s+|$)/;
const QUOTE_PREFIX = /^\s*(?:>[ \t]?)*/;

/**
 * Every prose block outside fenced blocks, with its first line and its length as read. A block is a paragraph or one list
 * item: consecutive non-blank lines, joined by one space, so a hard wrap, a line break or `<br>` does not restart the
 * count. A quoted line is classified by what follows its `>`, and a deeper quote starts a new block. Headings, tables and
 * the top status line are not prose.
 */
function proseBlocks(body: string): { at: number; length: number }[] {
  const blocks: { at: number; indent: number; depth: number; list: boolean; parts: string[] }[] = [];
  let open: (typeof blocks)[number] | undefined;
  let quotedFence = "";
  for (const { text, at, fenced } of walk(body).lines) {
    const prefix = QUOTE_PREFIX.exec(text)![0];
    const depth = prefix.split(">").length - 1;
    const rest = text.slice(depth > 0 ? prefix.length : 0);
    const line = rest.trim();
    const mark = depth > 0 ? /^\s*(```+(?=[^`]*$)|~~~+)/.exec(rest)?.[1] : undefined;
    const inQuotedFence = depth > 0 && (quotedFence !== "" || mark !== undefined);
    if (depth === 0) quotedFence = "";
    else if (!quotedFence) quotedFence = mark ?? "";
    else if (mark?.startsWith(quotedFence)) quotedFence = "";
    if (fenced || inQuotedFence || line === "" || /^#{1,6}\s/.test(line) || line.startsWith("|") || (at <= HEAD_LINES && /^Status:/.test(text))) {
      open = undefined;
      continue;
    }
    const marker = LIST_MARKER.exec(rest);
    const indent = rest.length - rest.trimStart().length;
    // As in CommonMark, an ordered marker other than 1 does not interrupt a paragraph: outside a list, one indented as
    // far as it; inside an item, one indented past the item's marker. Outdented from that, it is the next item.
    const wrapped = open !== undefined && open.depth === depth && marker?.[1] !== undefined && marker[1] !== "1" &&
      (open.list ? indent > open.indent : indent >= open.indent);
    const item = marker !== null && !wrapped;
    if (!open || item || depth > open.depth) {
      open = { at, indent, depth, list: item, parts: [] };
      blocks.push(open);
    }
    open.parts.push((item ? rest.replace(LIST_MARKER, "") : rest).trim());
  }
  return blocks.map(({ at, parts }) => ({ at, length: asRead(parts.join(" ")).length }));
}

const proseProblems = (path: string, body: string): string[] =>
  proseBlocks(body)
    .filter((block) => block.length > BLOCK_MAX)
    .map((block) => `${path}:${block.at}: a paragraph or list item is at most ${BLOCK_MAX} characters, this is ${block.length}`);

describe("planted", () => {
  const doc = (status: string) => `# T\n\n${status}\n\nScope.\n`;
  const found = (status: string) => lldProblems("a.md", doc(status));

  test("a good status line passes, with and without an unbuilt part", () => {
    expect(found("Status: Built: everything (sections 1–3).")).toEqual([]);
    expect(found("Status: Built: the engine. Designed only: voting (section 4) (M8); sign-out (no milestone).")).toEqual([]);
  });

  test("a missing, doubled or buried status line fails", () => {
    expect(found("No status.")).toHaveLength(1);
    expect(found("Status: Built: a.\nStatus: Built: b.")).toHaveLength(1);
    expect(found(`${"\n".repeat(HEAD_LINES)}Status: Built: a.`)).toHaveLength(1);
  });

  test("a line with no Built part fails", () => {
    expect(found("Status: Designed only: voting (M8).")).toEqual([expect.stringContaining('needs "Built:"')]);
  });

  test("an unbuilt item without a milestone fails", () => {
    expect(found("Status: Built: a. Designed only: voting.")).toEqual([expect.stringContaining("milestone")]);
    expect(found("Status: Built: a. Designed only: voting (M8); push.")).toEqual([expect.stringContaining("milestone")]);
  });

  test("every Designed only part is checked, not just the first", () => {
    expect(found("Status: Built: a. Designed only: b (M7). Designed only: c.")).toEqual([expect.stringContaining("milestone")]);
  });

  test("an unbuilt part written any other way fails", () => {
    for (const rest of ["Designed only voting.", "designed only: voting.", "Designed Only: voting (M8).", "Not built: voting."]) {
      expect(found(`Status: Built: a. ${rest}`)).toEqual([expect.stringContaining('only as "Designed only:"')]);
    }
  });

  test("the HLD and tech-stack need their status line, in the plain form", () => {
    expect(designProblems("h.md", doc('Status: the whole design; unbuilt is marked "Not built".'))).toEqual([]);
    expect(designProblems("h.md", doc("No status."))).toHaveLength(1);
    expect(designProblems("h.md", doc("**Status:** draft v0.3"))).toHaveLength(1);
  });

  const questions = (...entries: string[]) => questionProblems("a.md", `# T\n\n## Open questions / conflicts\n\n${entries.join("\n")}\n\n## Next\n\nprose\n`);
  const settled = (n: number, tail = "see section 2.") => `${n}. **Title.** Resolved: ${tail}`;

  test("settled and open entries pass, with and without an issue number and with each kind of pointer", () => {
    expect(questions(settled(1), "2. **A `b` (c).** Resolved (#1, #22): LLD 3 holds it.", "3. **T.** Open: undecided.", "4. **T.** Open: see #4.")).toEqual([]);
    for (const where of ["sections 2 and 3", "HLD 4.3", "gameplay.md", "tech-stack section 5"]) {
      expect([where, questions(settled(1, `in ${where}.`))]).toEqual([where, []]);
    }
  });

  test("an entry with no status word, no title, grouped numbers or prose fails", () => {
    for (const line of [
      "1. **Title.** Accepted: fine.",
      "1. **Title — resolved (#8).** see section 2.",
      "1. Resolved: see section 2.",
      "15–17. **Title.** Open.",
      "Resolved (body): oq 1–6.",
      "   **Title.** Open.",
    ]) {
      expect([line, questions(line)]).toEqual([line, [expect.stringContaining("not an entry")]]);
    }
  });

  test("an open entry without its colon fails", () => {
    for (const rest of ["Open undecided.", "Open (#4).", "Open."]) {
      expect([rest, questions(`1. **T.** ${rest}`)]).toEqual([rest, [expect.stringContaining('reads "Open: …"')]]);
    }
  });

  test("numbers that do not run 1 to n in order fail", () => {
    const open = (n: number) => `${n}. **T.** Open: undecided.`;
    for (const numbers of [[1, 3], [2, 3], [2, 1]]) {
      expect([numbers, questions(...numbers.map(open))]).toEqual([numbers, [expect.stringContaining("run 1 to 2")]]);
    }
  });

  test("a number used twice fails", () => {
    expect(questions(settled(1), "1. **Other.** Open: undecided.")).toEqual([expect.stringContaining("used twice")]);
  });

  test("a settled entry in another form, too long or without a pointer fails", () => {
    for (const rest of ["(C-WRITING): see section 2.", "see section 2.", " (issue #4): see section 2.", ":see section 2."]) {
      expect(questions(`1. **T.** Resolved${rest.startsWith(":") ? "" : " "}${rest}`)).toEqual([expect.stringContaining('reads "Resolved: …"')]);
    }
    const pad = (length: number) => settled(1, "see section 2 ").padEnd(length, "x");
    expect(questions(pad(RESOLVED_MAX))).toEqual([]);
    expect(questions(pad(RESOLVED_MAX + 1))).toEqual([expect.stringContaining("at most")]);
    expect(questions(settled(1, "done."))).toEqual([expect.stringContaining("where the answer lives")]);
    // A pointer in the title does not count.
    expect(questions("1. **HLD T1.** Resolved: done.")).toEqual([expect.stringContaining("where the answer lives")]);
  });

  test("an open entry may be long, and a missing section fails", () => {
    expect(questions(`1. **T.** Open: ${"x".repeat(400)}`)).toEqual([]);
    expect(questionProblems("a.md", "# T\n")).toEqual([expect.stringContaining("needs an")]);
  });

  const table = (cell: string) => `| A | B |\n|---|---|\n| a | ${cell} |\n`;
  const long = (length: number) => "x".repeat(length);

  test("a cell of the limit passes and one more fails, with its line and length", () => {
    expect(cellProblems("a.md", table(long(CELL_MAX)))).toEqual([]);
    expect(cellProblems("a.md", table(long(CELL_MAX + 1)))).toEqual([`a.md:3: a table cell is at most ${CELL_MAX} characters, this is ${CELL_MAX + 1}`]);
  });

  test("an escaped pipe does not split a cell and a <br> does not restart the count", () => {
    for (const join of ["\\|", "<br>"]) {
      expect([join, cellProblems("a.md", table(`${long(200)}${join}${long(200)}`))]).toEqual([join, [expect.stringContaining("a.md:3")]]);
    }
  });

  test("a link target is not counted and a code span is", () => {
    expect(cellProblems("a.md", table(`[${long(10)}](${long(400)})`))).toEqual([]);
    expect(cellProblems("a.md", table(`\`${long(CELL_MAX)}\``))).toHaveLength(1);
  });

  test("fenced blocks and delimiter rows are ignored, and indented tables are read", () => {
    expect(cellProblems("a.md", `\`\`\`\n${table(long(400))}\`\`\`\n`)).toEqual([]);
    expect(tableCells(`| A |\n|:${"-".repeat(400)}:|\n`)).toHaveLength(1);
    expect(cellProblems("a.md", `- item\n\n  | ${long(400)} |\n`)).toHaveLength(1);
  });

  test("a fence that never closes is reported, and an inline triple-backtick span opens none", () => {
    expect(cellProblems("a.md", `\`\`\`ts\nconst a = 1;\n${table(long(400))}`)).toEqual(["a.md:1: a fence is never closed, so the cells after it are not read"]);
    expect(cellProblems("a.md", `\`\`\`x\`\`\` is inline.\n\n${table(long(400))}`)).toEqual([expect.stringContaining("a.md:5: a table cell")]);
  });

  const words = (length: number) => "x".repeat(length);
  const tooLong = (at: number, length: number) => `a.md:${at}: a paragraph or list item is at most ${BLOCK_MAX} characters, this is ${length}`;

  test("a prose block of the limit passes and one more fails, with its line and length", () => {
    expect(proseProblems("a.md", `# T\n\n${words(BLOCK_MAX)}\n`)).toEqual([]);
    expect(proseProblems("a.md", `# T\n\n${words(BLOCK_MAX + 1)}\n`)).toEqual([tooLong(3, BLOCK_MAX + 1)]);
    for (const marker of ["- ", "  * ", "12. ", "> "]) {
      expect([marker, proseProblems("a.md", `${marker}${words(BLOCK_MAX)}\n`)]).toEqual([marker, []]);
      expect([marker, proseProblems("a.md", `${marker}${words(BLOCK_MAX + 1)}\n`)]).toEqual([marker, [tooLong(1, BLOCK_MAX + 1)]]);
    }
  });

  test("a hard wrap, a lazy continuation, a line break or <br> does not restart the count", () => {
    for (const join of ["\n", "\n      ", "  \n", "\\\n", "<br>", "\n3a. "]) {
      for (const marker of ["", "- ", "> "]) {
        expect([marker, join, proseProblems("a.md", `${marker}${words(400)}${join}${words(400)}\n`)]).toEqual([marker, join, [expect.stringContaining("a.md:1:")]]);
      }
    }
    expect(proseProblems("a.md", `> ${words(400)}\n> ${words(400)}\n`)).toEqual([tooLong(1, 801)]);
  });

  test("list items count separately, and a line starting with a year does not split a paragraph", () => {
    const half = words(400);
    expect(proseProblems("a.md", `- ${half}\n- ${half}\n  - ${half}\n1. ${half}\n2) ${half}\n+ ${half}\n\n${half}\n\n${half}\n`)).toEqual([]);
    expect(proseProblems("a.md", `${half}\n2026. ${half}\n`)).toEqual([tooLong(1, 807)]);
    // An indented paragraph inside item 2 does not swallow item 3.
    expect(proseProblems("a.md", `2. a\n\n   ${half}\n3. ${half}\n`)).toEqual([]);
  });

  test("a wrapped list line starting with a number does not split the item", () => {
    const half = words(400);
    for (const [marker, indent] of [["- ", "  "], ["1. ", "   "]]) {
      expect([marker, proseProblems("a.md", `${marker}${half}\n${indent}2026. ${half}\n`)]).toEqual([marker, [tooLong(1, 807)]]);
    }
  });

  test("quoted paragraphs, items, tables and fences are read as their own blocks", () => {
    const half = words(400);
    for (const body of [
      `> ${half}\n>\n> ${half}\n`,
      `> - ${half}\n> - ${half}\n`,
      `> ${half}\n> > ${half}\n`,
      `> ${half}\n> | ${words(700)} |\n> ${half}\n`,
      `> ${half}\n> \`\`\`\n> ${words(700)}\n> \`\`\`\n> ${half}\n`,
    ]) {
      expect([body.slice(-20), proseProblems("a.md", body)]).toEqual([body.slice(-20), []]);
    }
  });

  test("headings, tables, fences and the top status line are not prose", () => {
    const long = words(BLOCK_MAX + 1);
    expect(proseProblems("a.md", `# ${long}\n\nStatus: ${long}\n\n| ${long} |\n\n\`\`\`\n${long}\n\`\`\`\n~~~~\n${long}\n~~~~\n`)).toEqual([]);
    expect(proseProblems("a.md", `\`\`\`\nx\n\`\`\`\n${long}\n`)).toEqual([expect.stringContaining("a.md:4:")]);
    expect(proseProblems("a.md", `${"\n".repeat(HEAD_LINES)}Status: ${long}\n`)).toEqual([expect.stringContaining(`a.md:${HEAD_LINES + 1}:`)]);
  });

  test("a link target is not counted in prose and a code span is", () => {
    expect(proseProblems("a.md", `[${words(10)}](${words(700)})\n`)).toEqual([]);
    expect(proseProblems("a.md", `\`${words(BLOCK_MAX)}\`\n`)).toHaveLength(1);
  });

  test("a draft version label fails", () => {
    expect(found("Status: Built: a, draft v0.1.")).toEqual([expect.stringContaining("draft v")]);
    expect(designProblems("h.md", doc("Status: draft v0.2."))).toEqual([expect.stringContaining("h.md:3")]);
  });
});

describe("the real tree", () => {
  const llds = readdirSync(join(ROOT, "docs/lld")).filter((f) => f.endsWith(".md")).map((f) => `docs/lld/${f}`);

  test("every LLD says what is built and what is only designed", () => {
    expect(llds.length).toBeGreaterThanOrEqual(9);
    expect(llds.flatMap((path) => lldProblems(path, read(path)))).toEqual([]);
  });

  test("every LLD open question is one entry that says Resolved or Open", () => {
    expect(llds.flatMap((path) => questionProblems(path, read(path)))).toEqual([]);
  });

  test("every LLD table cell is short enough to scan", () => {
    // The floor shows the parser still finds the tables.
    expect(llds.flatMap((path) => tableCells(read(path))).length).toBeGreaterThanOrEqual(4000);
    expect(llds.flatMap((path) => cellProblems(path, read(path)))).toEqual([]);
  });

  test("every LLD paragraph and list item is short enough to scan", () => {
    // The floor shows the parser still finds the prose.
    expect(llds.flatMap((path) => proseBlocks(read(path))).length).toBeGreaterThanOrEqual(1800);
    expect(llds.flatMap((path) => proseProblems(path, read(path)))).toEqual([]);
  });

  test("the HLD and tech-stack have a status line with no draft version label", () => {
    expect(["docs/high-level-design.md", "docs/tech-stack.md"].flatMap((path) => designProblems(path, read(path)))).toEqual([]);
  });
});
