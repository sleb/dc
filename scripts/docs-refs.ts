import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Every relative Markdown link and every citation of a numbered section, invariant ID or open question must resolve
// (docs/documentation.md DT7, DT10), over every file git would commit. What is not read is listed in the test header.

export interface Violation {
  /** Stable code so the test can assert the reason, not the wording. */
  code: "LINK" | "ANCHOR" | "SECTION" | "ID" | "QUESTION" | "FENCE";
  /** `file:line: reason`. */
  message: string;
}

/** How many references of each form were read, so a pattern that stops matching cannot pass quietly. */
export interface Counts {
  links: number;
  word: number;
  sign: number;
  bare: number;
  unnamed: number;
  ids: number;
  questions: number;
  wrapped: number;
}

interface Doc {
  headings: Set<string>;
  slugs: Set<string>;
  ids: Set<string>;
  questions: Set<string>;
}

const DOCUMENTS: Record<string, string> = {
  HLD: "docs/high-level-design.md",
  "high-level-design": "docs/high-level-design.md",
  "tech-stack": "docs/tech-stack.md",
  gameplay: "docs/gameplay.md",
  testing: "docs/testing.md",
  documentation: "docs/documentation.md",
};
/** Names that are also ordinary words: without `.md` or a section word they need a dotted number. */
const WORDS = new Set(["gameplay", "testing", "documentation"]);

const NAME = String.raw`(?<![\w-])(?:LLD ?(?<lld>[0-8])(?!\d)|(?<file>0[0-8])-[a-z-]+\.md|(?<doc>HLD|high-level-design|tech-stack|gameplay|testing|documentation)(?<md>\.md)?(?![\w-]))`;
// What may stand between a name and its number: a Markdown link target, a closing tick or star, a possessive.
const CLOSE = String.raw`(?:\]\([^)\s]*\)|[\`*]|'s(?![a-z]))*`;
const WORD = String.raw`(?:§+|[Ss]ections?(?![\w-]))`;
const NUM = String.raw`\d{1,2}(?:\.\d{1,2})*[a-z]?(?![\w%]|\.\d)`;
const SEP = String.raw`(?:, and |, | and | or | to | & |/|-|–)`;
const ID = String.raw`[A-Z]{1,4}\d{1,3}[a-z]?'?(?![\w])`;

const SECTION = new RegExp(
  `${NAME}${CLOSE}(?:(?<how>,? ?\\(?${WORD} ?)| )(?<list>${NUM}(?:${SEP}(?:${WORD} ?)?${NUM})*)`,
  "g",
);
const UNNAMED = new RegExp(`(?<![\\w])(?<how>${WORD}) ?(?<list>${NUM}(?:${SEP}(?:${WORD} ?)?${NUM})*)`, "g");
const IDS = new RegExp(`${NAME}${CLOSE} (?:(?:invariants?|rows?|rules?) )?(?<list>${ID}(?:${SEP}${ID})*)`, "g");
const QUESTIONS = new RegExp(`${NAME}${CLOSE}(?:,? ?${WORD} ?${NUM},?)? (?:[Oo]pen [Qq](?:uestions? |s? ?)|[Oo][Qq]s? ?|[Cc]onflicts? )(?<list>\\d{1,2}(?:${SEP}\\d{1,2})*)(?![\\w])`, "g");

/** Blank fenced code blocks, keeping the line count. `open` is the line of a fence never closed, else 0. */
function unfence(markdown: string): { text: string; open: number } {
  let fence = "";
  let open = 0;
  const text = markdown
    .split("\n")
    .map((line, index) => {
      if (fence) {
        const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
        if (close?.startsWith(fence)) fence = "";
        return "";
      }
      // As in CommonMark, a backtick fence's info string holds no backtick: ```x``` at the start of a line is a span.
      const mark = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/.exec(line);
      if (!mark) return line;
      fence = mark[1] ?? mark[2] ?? "";
      open = index + 1;
      return "";
    })
    .join("\n");
  return { text, open: fence ? open : 0 };
}

/** GitHub's heading anchor. */
const slug = (heading: string): string =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
    .replace(/ /g, "-");

/** What a Markdown file defines: numbered headings, anchors, IDs and open-question numbers. */
function define(markdown: string): Doc {
  const doc: Doc = { headings: new Set(), slugs: new Set(), ids: new Set(), questions: new Set() };
  const seen = new Map<string, number>();
  let questionLevel = 0;
  for (const line of unfence(markdown).text.split("\n")) {
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? "").length;
      const text = heading[2] ?? "";
      const number = /^(\d+(?:\.\d+)*[a-z]?)[.:]?\s/.exec(text)?.[1];
      if (number !== undefined) doc.headings.add(number);
      const base = slug(text);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      doc.slugs.add(count ? `${base}-${count}` : base);
      if (/open questions/i.test(text)) questionLevel = level;
      else if (level <= questionLevel) questionLevel = 0;
    }
    // A definition is a list item, a bold lead, a heading (after its number) or a table's first cell; never bare prose.
    const lead = /^\s*(?:(?:[-*+]|\d+\.) +(?:\*\*)?|\*\*)([A-Z]{1,4}\d{1,3}[a-z]?'?)(?!\w)|^#{1,6}\s+(?:\d[\d.]*[a-z]?\s+)?([A-Z]{1,4}\d{1,3}[a-z]?)(?!\w)/.exec(line);
    const cell = /^\s*\|([^|]*)\|/.exec(line)?.[1]?.trim();
    const first = lead?.[1] ?? lead?.[2] ?? /^(?:\*\*|`)?([A-Z]{1,4}\d{1,3}[a-z]?'?)(?!\w)/.exec(cell ?? "")?.[1];
    if (first !== undefined) doc.ids.add(first);
    if (questionLevel) {
      const number = /^\s*(\d+)\.\s/.exec(line)?.[1] ?? /^(?:\*\*)?(?:OQ|Q)?(\d+)\b/.exec(cell ?? "")?.[1];
      if (number !== undefined) doc.questions.add(number);
    }
  }
  return doc;
}

/** A run of text to match citations in, with the file line each offset came from. */
interface Block {
  text: string;
  lineAt: (offset: number) => number;
}

/** Lines, except that consecutive comment lines are joined (markers stripped) so a wrapped citation is read whole. */
function blocks(source: string, markdown: boolean): Block[] {
  const out: Block[] = [];
  let parts: { at: number; line: number }[] = [];
  let text = "";
  const flush = () => {
    if (!parts.length) return;
    const own = parts;
    out.push({ text, lineAt: (offset) => own.findLast((part) => part.at <= offset)?.line ?? 1 });
    parts = [];
    text = "";
  };
  source.split("\n").forEach((raw, index) => {
    const comment = markdown ? null : /^\s*(?:\/\/+|\/?\*+|#+|<!--)\s?(.*)$/.exec(raw);
    if (!comment) flush();
    else if (text) text += " ";
    parts.push({ at: text.length, line: index + 1 });
    text += comment ? (comment[1] ?? "").trim() : raw;
    if (!comment) flush();
  });
  flush();
  return out;
}

/** Tracked files, plus new ones not ignored, so a file is checked before its first commit. */
const sources = (root: string): string[] =>
  execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter((path) => path !== "" && lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile());

export function checkDocRefs(root: string): { violations: Violation[]; counts: Counts } {
  const violations: Violation[] = [];
  const counts: Counts = { links: 0, word: 0, sign: 0, bare: 0, unnamed: 0, ids: 0, questions: 0, wrapped: 0 };
  const files = sources(root);
  const docs = new Map<string, Doc>();
  const docAt = (path: string): Doc | undefined => {
    let doc = docs.get(path);
    if (!doc && existsSync(join(root, path))) docs.set(path, (doc = define(readFileSync(join(root, path), "utf8"))));
    return doc;
  };
  const lld = (n: string) => files.find((path) => path.startsWith(`docs/lld/${n.padStart(2, "0")}-`)) ?? `LLD ${Number(n)}`;
  const target = (groups: Record<string, string | undefined>): string => {
    const number = groups["lld"] ?? groups["file"];
    return number !== undefined ? lld(number) : (DOCUMENTS[groups["doc"] ?? ""] ?? "");
  };

  for (const file of files) {
    const raw = readFileSync(join(root, file), "utf8");
    if (raw.includes("\0")) continue;
    const markdown = file.endsWith(".md");
    const fenced = markdown ? unfence(raw) : { text: raw, open: 0 };
    const source = fenced.text;
    const report = (code: Violation["code"], line: number, reason: string) => violations.push({ code, message: `${file}:${line}: ${reason}` });

    if (fenced.open) report("FENCE", fenced.open, "code fence is never closed, so nothing after it is read");

    if (markdown) {
      source.split("\n").forEach((line, index) => {
        for (const match of line.replace(/(`+)(?:(?!\1).)*\1/g, "``").matchAll(/\[(?:[^\][]|\[[^\]]*\])*\]\(\s*(<[^>]*>|[^)\s]+)/g)) {
          const href = (match[1] ?? "").replace(/^<|>$/g, "");
          if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) continue;
          counts.links++;
          const hash = href.indexOf("#");
          const path = decodeURIComponent(hash < 0 ? href : href.slice(0, hash));
          const to = path === "" ? join(root, file) : path.startsWith("/") ? join(root, path) : resolve(root, dirname(file), path);
          if (!existsSync(to)) report("LINK", index + 1, `link target ${href} does not exist`);
          else if (hash >= 0 && to.endsWith(".md") && !docAt(to.slice(resolve(root).length + 1))?.slugs.has(href.slice(hash + 1))) {
            report("ANCHOR", index + 1, `no heading for anchor ${href}`);
          }
        }
      });
    }

    for (const block of blocks(source, markdown)) {
      const taken: [number, number][] = [];
      const read = (pattern: RegExp, visit: (match: RegExpExecArray, line: number) => void) => {
        for (const match of block.text.matchAll(pattern)) {
          const line = block.lineAt(match.index);
          if (block.lineAt(match.index + match[0].length - 1) !== line) counts.wrapped++;
          visit(match, line);
        }
      };
      const cite = (path: string, list: string, line: number) => {
        const doc = docAt(path);
        for (const number of list.match(new RegExp(NUM, "g")) ?? []) {
          if (!doc?.headings.has(number)) report("SECTION", line, `${path} has no section ${number}`);
        }
      };

      read(SECTION, (match, line) => {
        const groups = match.groups ?? {};
        const how = groups["how"];
        const list = groups["list"] ?? "";
        if (how === undefined && WORDS.has(groups["doc"] ?? "") && groups["md"] === undefined && !/^\d+\./.test(list)) return;
        counts[how === undefined ? "bare" : how.includes("§") ? "sign" : "word"]++;
        taken.push([match.index, match.index + match[0].length]);
        cite(target(groups), list, line);
      });
      if (markdown && file.startsWith("docs/")) {
        read(UNNAMED, (match, line) => {
          if (taken.some(([from, to]) => match.index >= from && match.index < to)) return;
          counts.unnamed++;
          cite(file, match.groups?.["list"] ?? "", line);
        });
      }
      read(IDS, (match, line) => {
        const path = target(match.groups ?? {});
        for (const id of match.groups?.["list"]?.match(new RegExp(ID, "g")) ?? []) {
          // `OQ5` has the shape of an ID; it is read as an open question below.
          if (/^OQ\d/.test(id)) continue;
          counts.ids++;
          if (!docAt(path)?.ids.has(id)) report("ID", line, `${path} does not define ${id}`);
        }
      });
      read(QUESTIONS, (match, line) => {
        const path = target(match.groups ?? {});
        for (const number of match.groups?.["list"]?.match(/\d+/g) ?? []) {
          counts.questions++;
          if (!docAt(path)?.questions.has(number)) report("QUESTION", line, `${path} has no open question ${number}`);
        }
      });
    }
  }
  return { violations, counts };
}
