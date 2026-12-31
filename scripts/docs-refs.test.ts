import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { checkDocRefs } from "./docs-refs";

// Cross-document references must resolve (docs/documentation.md DT7, DT10; docs/testing.md 4.12). Only existence is
// checked: a citation that resolves may still point at the wrong content.
//
// Not covered:
// - unnamed section references and unprefixed IDs in code;
// - open-question and conflict numbers written without a document name;
// - unprefixed IDs in docs;
// - quoted-title citations (the README's "Gate levels") and parenthesised bare numbers after a document name;
// - a bare undotted number after testing, gameplay or documentation written without `.md` (they are ordinary words);
// - reversed forms ("section N of the X") outside docs/; inside docs/ the number is read against its own file;
// - reference-style link definitions, external URLs and issue numbers;
// - anything inside Markdown fences;
// - a reference cut off from its document name: after a semicolon, wrapped onto the next Markdown line, or following a
//   plural ("LLDs 1 and 2"). In docs/ it is read against its own file; in code it is not read.
//
// Every citation below is assembled from fragments so the scan of this file never reads one.

const ROOT = join(import.meta.dir, "..");
const temps: string[] = [];
afterAll(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const L = "LL" + "D ";
const H = "HL" + "D ";
const TS = "tech-" + "stack";
const GP = "game" + "play";
const TE = "test" + "ing";
const DOC = "documen" + "tation";
const SEC = "sect" + "ion ";
const SECS = "sect" + "ions ";
const S = "\u00a7";
const OQ = "open ques" + "tion ";

const HEADINGS = "## 2. Two\n\n### 2.1 Sub\n\n### 2.1a Lettered\n\n## 3. Three\n";
const DOCS: Record<string, string> = {
  "docs/lld/01-engine.md": `# One\n\n${HEADINGS}
- **P1.** a list item
- V2. a plain list item

| ID | Rule |
|---|---|
| **T3** | table |

**B4** bold lead.

### K5 heading

Mentions Z9 only in prose.

## Open questions / conflicts

1. first
2. second
`,
  "docs/high-level-design.md": `# H\n\n${HEADINGS}`,
  "docs/tech-stack.md": `# T\n\n${HEADINGS}`,
  "docs/gameplay.md": `# G\n\n${HEADINGS}`,
  "docs/testing.md": `# Te\n\n${HEADINGS}`,
  "docs/documentation.md": `# D\n\n${HEADINGS}`,
};

/** The violations a temp repository with these files (on top of the numbered documents) produces. */
function run(files: Record<string, string>): string[] {
  const root = mkdtempSync(join(tmpdir(), "docs-refs-"));
  temps.push(root);
  for (const [path, body] of Object.entries({ ...DOCS, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  return checkDocRefs(root).violations.map((v) => `${v.code} ${v.message}`);
}

const code = (text: string) => run({ "src/a.ts": text });
const stale = (text: string, kind: string, at = "src/a.ts:1") => {
  const found = code(text);
  expect([text, found.length]).toEqual([text, 1]);
  expect(found[0]).toStartWith(`${kind} ${at}:`);
};
const clean = (text: string) => expect([text, code(text)]).toEqual([text, []]);

describe("planted: links", () => {
  test("a missing file and a missing anchor are reported; good targets, anchors and repeated headings pass", () => {
    const target = "# Top\n\n## A `b` (c): d\n\n## Same\n\n## Same\n";
    const link = (to: string) => run({ "docs/t.md": target, "docs/a.md": `see [x](${to})\n` });
    for (const to of ["./t.md", "t.md#a-b-c-d", "./t.md#same", "./t.md#same-1", "#here\n\n## Here", "lld/", "https://example.test/x.md", "mailto:a@example.test"]) {
      expect([to, link(to)]).toEqual([to, []]);
    }
    expect(link("./gone.md")).toEqual([expect.stringMatching(/^LINK docs\/a\.md:1: .*gone\.md/)]);
    expect(link("./t.md#nope")).toEqual([expect.stringMatching(/^ANCHOR docs\/a\.md:1: .*nope/)]);
    expect(link("./t.md#same-2")).toEqual([expect.stringMatching(/^ANCHOR /)]);
    expect(run({ "docs/a.md": "write `[x](./gone.md)` like that\n" })).toEqual([]);
  });
});

describe("planted: named section citations", () => {
  const forms: [string, (n: string) => string][] = [
    ["word", (n) => `${L}1 ${SEC}${n}`],
    ["sign", (n) => `${L}1 ${S}${n}`],
    ["bare", (n) => `${L}1 ${n}`],
    ["list", (n) => `${L}1 ${SECS}2, 3 and ${n}`],
    ["range", (n) => `${L}1 ${S}2\u2013${n}`],
    ["second word in a list", (n) => `${L}1 ${SEC}2 and ${SEC}${n}`],
    ["hld", (n) => `${H}${n}`],
    ["tech-stack", (n) => `${TS} ${n}`],
    ["gameplay", (n) => `${GP}.md ${SEC}${n}`],
    ["testing", (n) => `docs/${TE}.md ${n}`],
    ["testing dotted", (n) => `${TE} ${SEC}${n}`],
    ["documentation", (n) => `${DOC}.md, ${SEC}${n}`],
    ["a linked file name", (n) => `[01-engine.md](../docs/lld/01-engine.md) ${SEC}${n}`],
  ];
  for (const [name, cite] of forms) {
    test(`${name}: a number that is no heading is reported, its valid twin passes`, () => {
      stale(`// see ${cite("9")}\n`, "SECTION");
      clean(`// see ${cite("3")}\n`);
    });
  }

  test("letter suffixes are part of the number", () => {
    clean(`// ${L}1 ${SEC}2.1a\n`);
    stale(`// ${L}1 ${SEC}2.1b\n`, "SECTION");
  });

  test("a missing document is reported", () => {
    stale(`// ${L}4 ${SEC}2\n`, "SECTION");
  });

  test("unnamed references are read against their own file, in docs only", () => {
    for (const ref of [`${SEC}9`, `${S}9`]) {
      expect(run({ "docs/a.md": `${HEADINGS}\nsee ${ref}\n` })).toEqual([expect.stringMatching(/^SECTION docs\/a\.md:\d+: /)]);
      clean(`// see ${ref}\n`);
    }
    expect(run({ "docs/a.md": `${HEADINGS}\nsee ${SEC}3 and ${S}2.1\n` })).toEqual([]);
  });

  test("a citation wrapped across comment lines is read, and reports its first line", () => {
    for (const [open, mark] of [["//", "//"], ["/**\n *", " *"], ["#", "#"]] as const) {
      const at = open.includes("\n") ? "src/a.ts:2" : "src/a.ts:1";
      stale(`${open} see ${L}1\n${mark} ${SEC}9\n`, "SECTION", at);
      clean(`${open} see ${L}1\n${mark} ${SEC}3\n`);
    }
  });
});

describe("planted: document-prefixed IDs and open questions", () => {
  test("an ID that is not defined is reported, mentioned or not; each definition form passes", () => {
    for (const id of ["P1", "V2", "T3", "B4", "K5"]) clean(`// ${L}1 ${id}\n`);
    for (const id of ["P7", "Z9"]) stale(`// ${L}1 ${id}\n`, "ID");
    stale(`// ${L}1 P1, V2 and P7\n`, "ID");
    stale(`// ${L}1 invariant P7\n`, "ID");
    stale(`// ${H}P1\n`, "ID");
  });

  test("a line that merely begins with an ID does not define it", () => {
    const doc = (line: string) => run({ "docs/lld/02-view.md": `# V\n\n${line}\n`, "src/a.ts": `// ${L}2 P7\n` });
    for (const line of ["P7 is only mentioned here.", "P7/opaque ids: more prose", "  P7 on an indented line"]) {
      expect([line, doc(line)]).toEqual([line, [expect.stringMatching(/^ID src\/a\.ts:1: /)]]);
    }
    for (const line of ["- P7 item", "1. P7 item", "**P7** lead", "- **P7.** both", "## P7 heading", "| P7 | cell |"]) {
      expect([line, doc(line)]).toEqual([line, []]);
    }
  });

  test("a conflict number is an open-question number, also after a section", () => {
    for (const form of ["conf" + "lict ", "Conf" + "licts 1 and ", `${SEC}2, conf${""}lict `, `${S}2.1 conf${""}licts `]) {
      clean(`// ${L}1 ${form}2\n`);
      stale(`// ${L}1 ${form}7\n`, "QUESTION");
    }
  });

  test("an open question number with no entry is reported", () => {
    for (const cite of [`${OQ}2`, "OQ1", "OQ 2", `open ques${""}tions 1 and 2`]) clean(`// ${L}1 ${cite}\n`);
    for (const form of ["open q", "open q ", "open qs ", "oq", "Open Q"]) {
      clean(`// ${L}1 ${form}2\n`);
      stale(`// ${L}1 ${form}7\n`, "QUESTION");
    }
    for (const cite of [`${OQ}7`, "OQ7", "OQ 7", `open ques${""}tions 1 and 7`]) stale(`// ${L}1 ${cite}\n`, "QUESTION");
  });
});

describe("planted: fences", () => {
  test("a bad link or citation inside a fence passes, and the line numbers after it hold", () => {
    const bad = `[x](./gone.md) and ${L}1 ${SEC}9 and ${SEC}9`;
    for (const fence of ["```", "~~~", "  ```"]) expect(run({ "docs/a.md": `${fence}\n${bad}\n${fence.trim()}\n` })).toEqual([]);
    expect(run({ "docs/a.md": `\`\`\`\nx\n\`\`\`\n\n${L}1 ${SEC}9\n` })).toEqual([expect.stringMatching(/^SECTION docs\/a\.md:5: /)]);
  });
});

describe("planted: fence openers and closers", () => {
  const bad = `[x](./gone.md)`;

  test("a line starting with an inline triple-backtick span opens no fence", () => {
    expect(run({ "docs/a.md": `\`\`\`x\`\`\` is inline\n${bad}\n` })).toEqual([expect.stringMatching(/^LINK docs\/a\.md:2: /)]);
  });

  test("a fence still open at the end of the file is reported at its opener", () => {
    for (const body of [`x\n\n\`\`\`\n${bad}\n`, `x\n\n~~~~\n~~~\n`, `x\n\n\`\`\`\n\`\`\` not a closer\n`]) {
      expect(run({ "docs/a.md": body })).toEqual([expect.stringMatching(/^FENCE docs\/a\.md:3: /)]);
    }
  });
});

describe("the real tree", () => {
  const result = () => checkDocRefs(ROOT);

  test("has no broken link, stale section, ID or open question number", () => {
    expect(result().violations.map((v) => v.message)).toEqual([]);
  });

  test("is not vacuous: every form is matched at least this often", () => {
    const floors = { links: 40, word: 200, sign: 30, bare: 200, unnamed: 50, ids: 80, questions: 20, wrapped: 1 };
    const { counts } = result();
    const short = Object.entries(floors).filter(([form, floor]) => counts[form as keyof typeof floors] < floor);
    expect(short.map(([form, floor]) => `${form}: ${counts[form as keyof typeof floors]} < ${floor}`)).toEqual([]);
  });
});
