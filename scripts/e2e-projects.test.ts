import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { discoverE2eSpecs } from "./e2e-files";
import { checkE2eProjects, type AllowlistEntry, type SpecSource, type Violation } from "./e2e-projects";

// Policy test for the browser suite's project declarations (LLD 7 section 11.2, TT6, B1): every `e2e/**/*.spec.ts` test
// declares one project or intentionally runs in both, with a visible non-empty reason; a test that sizes by
// `testInfo.project.name` must run in both; and the both-project set is exactly the deliberate allowlist below.

const ROOT = join(import.meta.dir, "..");

/** The only tests allowed to run in both projects: each has a viewport-specific reason the single-project run would miss. */
export const BOTH_PROJECT_ALLOWLIST: readonly AllowlistEntry[] = [
  { file: "e2e/a11y.spec.ts", title: "every reachable non-table screen passes axe in both schemes" },
  { file: "e2e/scenes.spec.ts", title: "PB1 the pause banner at 390x844 and 1280x800: tint, glyph, order, Share threshold and screenshots (#208)" },
  { file: "e2e/table-a11y.spec.ts", title: "X1/X2 axe, targets, focus rings and no scene live region at N=4" },
  { file: "e2e/table-scene.spec.ts", title: "V4 standings HUD band at 390x844 and 1280x800: slots, gutter, row geometry and screenshots (#207)" },
  { file: "e2e/table-talk-layout.spec.ts", title: "E1 the talk trigger is a compact 44 px control on the strip row, above the felt" },
];

const realSpecs = (root = ROOT): SpecSource[] =>
  discoverE2eSpecs(root).map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

const spec = (path: string, body: string): SpecSource[] => [{ path, text: body }];
const report = (violations: readonly Violation[]): string =>
  violations.map((v) => `${v.code} ${v.file}${v.title === undefined ? "" : ` :: ${v.title}`} — ${v.message}`).join("\n");

describe("e2e project declarations", () => {
  test("every real e2e test declares one project or a reason for both, and the kept-both set is exactly the allowlist", () => {
    const violations = checkE2eProjects(realSpecs(), BOTH_PROJECT_ALLOWLIST);
    expect(report(violations), `e2e project policy violations:\n${report(violations)}`).toBe("");
  });

  test("planted: nested and symlinked specs are discovered and checked for project declarations", () => {
    const root = mkdtempSync(join(tmpdir(), "dc-e2e-projects-"));
    try {
      mkdirSync(join(root, "e2e", "nested"), { recursive: true });
      mkdirSync(join(root, "shared"), { recursive: true });
      writeFileSync(join(root, "e2e", "nested", "bare.spec.ts"), `test("nested bare", async ({ page }) => {});`);
      writeFileSync(join(root, "shared", "linked.spec.ts"), `test("linked bare", async ({ page }) => {});`);
      symlinkSync(join(root, "shared"), join(root, "e2e", "linked"), "dir");
      symlinkSync(join(root, "e2e", "nested", "bare.spec.ts"), join(root, "e2e", "linked-file.spec.ts"));
      const paths = discoverE2eSpecs(root);
      expect(paths).toEqual(["e2e/linked-file.spec.ts", "e2e/linked/linked.spec.ts", "e2e/nested/bare.spec.ts"]);
      const violations = checkE2eProjects(
        paths.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") })),
        [],
      );
      expect(violations.map((v) => [v.code, v.file])).toEqual([
        ["P1", "e2e/linked-file.spec.ts"],
        ["P1", "e2e/linked/linked.spec.ts"],
        ["P1", "e2e/nested/bare.spec.ts"],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("planted: a bare test with no declaration fails P1", () => {
    const violations = checkE2eProjects(spec("e2e/x.spec.ts", `test("bare", async ({ page }) => {});`), []);
    expect(violations.map((v) => [v.code, v.message])).toContainEqual(["P1", "test has no onlyInProject or bothProjects declaration"]);
  });

  test("planted: blank reasons fail P1 for both declarations", () => {
    const violations = checkE2eProjects(
      spec(
        "e2e/x.spec.ts",
        `test("one", async ({ page }, testInfo) => { onlyInProject(testInfo, "pixel", "   "); });
         test("two", async ({ page }, testInfo) => { bothProjects(testInfo, ""); });`,
      ),
      [],
    );
    expect(violations.filter((v) => v.code === "P1").map((v) => [v.title, v.message])).toEqual([
      ["one", "onlyInProject requires a non-empty static reason"],
      ["two", "bothProjects requires a non-empty static reason"],
    ]);
  });

  test("planted: a test sizing by testInfo.project.name under onlyInProject fails P2", () => {
    const violations = checkE2eProjects(
      spec(
        "e2e/x.spec.ts",
        `test("sizes", async ({ page }, testInfo) => {
           onlyInProject(testInfo, "pixel", "phone only");
           const width = testInfo.project.name === "pixel" ? 390 : 1280;
         });`,
      ),
      [],
    );
    expect(violations.map((v) => [v.code, v.title, v.message])).toEqual([
      ["P2", "sizes", "test sizes by testInfo.project.name and must use bothProjects"],
    ]);
  });

  test("planted: a bothProjects test missing from the allowlist fails P3", () => {
    const violations = checkE2eProjects(
      spec("e2e/x.spec.ts", `test("both", async ({ page }, testInfo) => { bothProjects(testInfo, "widths matter"); });`),
      [],
    );
    expect(violations.map((v) => [v.code, v.title, v.message])).toEqual([
      ["P3", "both", "bothProjects test is not on the kept-both allowlist"],
    ]);
  });

  test("planted: an allowlist entry whose bothProjects test is gone fails P3", () => {
    const violations = checkE2eProjects(
      spec("e2e/x.spec.ts", `test("kept", async ({ page }, testInfo) => { onlyInProject(testInfo, "pixel", "phone only"); });`),
      [{ file: "e2e/x.spec.ts", title: "removed" }],
    );
    expect(violations.map((v) => [v.code, v.title, v.message])).toEqual([
      ["P3", "removed", "allowlist entry has no matching bothProjects test"],
    ]);
  });

  test("planted: describe-scoped beforeEach does not guard a bare test outside the describe", () => {
    const violations = checkE2eProjects(
      spec(
        "e2e/x.spec.ts",
        `
          test.describe("scoped", () => {
            test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "scoped guard"));
            test("inside", async ({ page }) => {});
          });
          test("outside", async ({ page }) => {});
        `,
      ),
      [],
    );
    expect(violations.map((v) => [v.code, v.title, v.message])).toEqual([
      ["P1", "outside", "test has no onlyInProject or bothProjects declaration"],
    ]);
  });

  test("planted: test.only/skip/fixme and describe.serial are parsed, and unknown test.* wrappers fail P1", () => {
    const wrapped = checkE2eProjects(
      spec(
        "e2e/x.spec.ts",
        `
          test.describe.serial("group", () => {
            test.only("only bare", async ({ page }) => {});
            test.skip("skip bare", async ({ page }) => {});
            test.fixme("fixme bare", async ({ page }) => {});
          });
        `,
      ),
      [],
    );
    expect(wrapped.filter((v) => v.code === "P1").map((v) => v.title)).toEqual(["only bare", "skip bare", "fixme bare"]);
    const unknown = checkE2eProjects(
      spec(
        "e2e/x.spec.ts",
        `test("valid", async ({ page }, testInfo) => { onlyInProject(testInfo, "pixel", "phone"); });
         test.fail("wrapped", async ({ page }, testInfo) => { onlyInProject(testInfo, "pixel", "phone"); });`,
      ),
      [],
    );
    expect(unknown.map((v) => [v.code, v.message])).toEqual([["P1", 'unrecognised test.* wrapper "test.fail"']]);
  });

  test("planted: a spec yielding no tests fails P1", () => {
    const violations = checkE2eProjects(spec("e2e/x.spec.ts", `const helper = 1;`), []);
    expect(violations.map((v) => [v.code, v.title, v.message])).toEqual([
      ["P1", undefined, "spec yielded no tests"],
    ]);
  });

  test("planted: a valid file with a file-scope beforeEach guard passes, and loops expand titles", () => {
    const allow: AllowlistEntry[] = [
      { file: "e2e/x.spec.ts", title: "both at 390 and 1280" },
      { file: "e2e/x.spec.ts", title: "loop 2" },
      { file: "e2e/x.spec.ts", title: "loop 3" },
    ];
    const sources: SpecSource[] = [
      ...spec(
        "e2e/guarded.spec.ts",
        `
          test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "the spec pins 390x844"));
          test("phone only", async ({ page }) => {});
          test("phone only too", async ({ page }) => {});
        `,
      ),
      ...spec(
        "e2e/x.spec.ts",
        `
          test("both at 390 and 1280", async ({ page }, testInfo) => {
            bothProjects(testInfo, "the layout differs by width");
            const width = testInfo.project.name === "pixel" ? 390 : 1280;
          });
          for (const n of [2, 3]) test(\`loop \${n}\`, async ({ page }, testInfo) => {
            bothProjects(testInfo, "loop layout differs by width");
          });
        `,
      ),
    ];
    expect(report(checkE2eProjects(sources, allow))).toBe("");
  });
});
