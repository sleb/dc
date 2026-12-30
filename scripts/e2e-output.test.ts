import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { checkE2eOutput, type OutputSource, type OutputViolation } from "./e2e-output";
import { discoverE2eFiles } from "./e2e-files";

// Policy test for e2e output (TT10, B1, issue #279): the repository owner decided to stop capturing screenshots.
// No e2e source may call screenshot/attach/toHaveScreenshot; no named review consumes them, Playwright traces on
// failure own diagnostics, and the outcome/layout/axe assertions own the claims. Planted controls prove each form and
// that harmless local helpers/comments pass. The docs assertions keep LLD 7 section 11.3 and testing.md current.

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

function realSources(): OutputSource[] {
  return discoverE2eFiles(ROOT).map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

const source = (text: string, path = "e2e/feature.spec.ts"): OutputSource[] => [{ path, text }];
const report = (violations: readonly OutputViolation[]): string =>
  violations.map((v) => `${v.code} ${v.file}:${v.line} ${v.api} — ${v.message}`).join("\n");

function sectionStarting(md: string, prefix: string): string {
  const all = md.split("\n");
  const start = all.findIndex((l) => l.startsWith(prefix));
  if (start < 0) return "";
  if (/^#+ /.test(all[start]!)) {
    const level = /^#+/.exec(all[start]!)![0].length;
    const end = all.findIndex((l, i) => i > start && /^#+ /.test(l) && /^#+/.exec(l)![0].length <= level);
    return all.slice(start + 1, end < 0 ? undefined : end).join("\n");
  }
  const end = all.findIndex((l, i) => i > start && /^- \*\*/.test(l));
  return all.slice(start, end < 0 ? undefined : end).join("\n");
}

describe("e2e output policy: no screenshots or attachments", () => {
  test("no real e2e source captures a screenshot or attaches output", () => {
    const violations = checkE2eOutput(realSources());
    expect(report(violations), `e2e output violations:\n${report(violations)}`).toBe("");
  });

  test("planted: page/locator/testInfo screenshots, attach and toHaveScreenshot fail naming file and line", () => {
    const cases: Array<[string, string, string]> = [
      ["page screenshot", `test("x", async ({ page }) => {\n  await page.screenshot({ path: "x.png" });\n});`, "screenshot"],
      ["locator screenshot", `await page.locator("[data-area='green']").screenshot();`, "screenshot"],
      ["testInfo attach", `await testInfo.attach("shot", { path: "x.png", contentType: "image/png" });`, "attach"],
      ["element access screenshot", `await page["screenshot"]({ path: "x.png" });`, "screenshot"],
      ["element access template attach", "await testInfo[`attach`](\"x\", {});", "attach"],
      ["pixel-diff screenshot", `await expect(page).toHaveScreenshot("home.png");`, "toHaveScreenshot"],
    ];
    for (const [name, text, api] of cases) {
      const violations = checkE2eOutput(source(text));
      expect(violations.map((v) => [v.code, v.file, v.api]), name).toEqual([["O1", "e2e/feature.spec.ts", api]]);
      expect(violations[0]?.line, name).toBeGreaterThan(0);
      expect(violations[0]?.message, name).toContain("no named review consumer");
    }
    const line3 = checkE2eOutput(source(`const a = 1;\nconst b = 2;\nawait page.screenshot();`));
    expect(line3.map((v) => v.line)).toEqual([3]);
  });

  test("planted: local helper functions, comments and ordinary expects pass", () => {
    const clean = source(
      `// page.screenshot() and testInfo.attach() in a comment are not calls.
const attach = async (message: string) => message;
await attach("local helper");
await expect(page.getByRole("heading")).toBeVisible();
const text = "page.screenshot()";`,
    );
    expect(checkE2eOutput(clean)).toEqual([]);
    expect(checkE2eOutput(source(`await page.screenshot();`, "e2e/support/helper.ts")).map((v) => v.file)).toEqual([
      "e2e/support/helper.ts",
    ]);
  });

  test("docs record the no-screenshot decision and the removed section 6 gap", () => {
    const testing = read("docs/testing.md");
    const gaps = sectionStarting(testing, "## 6. ");
    expect(gaps).not.toContain("Screenshots are captured");
    expect(gaps).not.toMatch(/^- /m);
    expect(sectionStarting(testing, "### 4.7 ")).not.toContain("and screenshots");

    const lld7 = read("docs/lld/07-web-client.md");
    const visual = sectionStarting(lld7, "- **Visual regression stance.**");
    expect(visual).toContain("No pixel-diff gate");
    expect(visual).toContain("no e2e screenshot capture");
    expect(visual).not.toContain("Playwright saves screenshots of six wireframed screens");
    expect(visual).not.toContain("for human review per PR");
    expect(lld7).not.toContain("slice-gate human eye check");
  });
});
