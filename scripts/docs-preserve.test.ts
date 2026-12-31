import { describe, expect, test } from "bun:test";
import { compare } from "./docs-preserve";

const doc = (a: string, b: string, blockA = "", blockB = "") =>
  `# T\n\n| Item | Detail |\n|---|---|\n| one | ${a} |\n| two | ${b} |\n\n**one**\n\n${blockA}\n\n**two**\n\n${blockB}\n\n## Next\n`;

describe("docs preservation", () => {
  const before = doc("Kept `x` for 200 ms. It is never sent (#4).", "Short.");

  test("detail moved to its own row's block passes", () => {
    expect(compare("a.md", before, doc("Kept `x` for 200 ms.", "Short.", "- It is never sent (#4)."))).toEqual([]);
  });

  test("a long first cell may keep its opening words and move the rest to their block", () => {
    const row = (first: string, block = "") => `| T |\n|---|\n| ${first} |\n\n**Helpers**\n\n${block}\n`;
    const old = row("Helpers: `a`, `b`");
    expect(compare("a.md", old, row("Helpers", "- `a`\n- `b`"))).toEqual([]);
    expect(compare("a.md", old, row("Helpers", "- `a`")).length).toBeGreaterThan(0);
  });

  test("a lost token is reported", () => {
    const lost = compare("a.md", before, doc("Kept `x` for 200 ms.", "Short.", "- It is sent (#4)."));
    expect(lost).toContain("LOST a.md: word never (1)");
  });

  test("a fact moved to the wrong row is reported although the file keeps it", () => {
    const moved = compare("a.md", before, doc("Kept `x` for 200 ms.", "Short.", "", "- It is never sent (#4)."));
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every((p) => p.includes('row "one"'))).toBe(true);
  });
});
