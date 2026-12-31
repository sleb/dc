import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

// Design documents say what is built (docs/documentation.md sections 5 and DT6; docs/testing.md 4.12). Only presence and
// form are checked: whether a claim is true of the code is a review's job.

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

/** The HLD and tech-stack describe the whole design: their status line has no fixed form, but there is one. */
const designProblems = (path: string, body: string): string[] => [...oneAtTop(path, body), ...draftProblems(path, body)];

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

  test("the HLD and tech-stack have a status line with no draft version label", () => {
    expect(["docs/high-level-design.md", "docs/tech-stack.md"].flatMap((path) => designProblems(path, read(path)))).toEqual([]);
  });
});
