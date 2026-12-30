import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { checkE2eA11y, type A11ySource, type A11yViolation, type FeatureScanException } from "./e2e-a11y";
import { discoverE2eFiles } from "./e2e-files";

// Policy test for accessibility scan ownership (LLD 7 section 11.3, AX1, B1, TT9): only the one axe helper, the two
// walk specs (`a11y` for non-table screens, `table-a11y` for table scenes/layers) and the exact allowlisted feature-spec
// `scan()` exceptions may call `scan()`. Allowlisted entries carry a reason and exact call-site match/count.
// Bounded static policy: it resolves static and dynamic imports of the one helper (`e2e/support/a11y.ts`), local
// variable aliases of that binding, namespace property/element access named "scan" and module destructuring. It does not
// chase a wrapper function (`const run = (p, l) => scan(p, l)`), computed property keys, a re-export through another
// module or a non-literal dynamic import; source review covers those indirect paths.

const ROOT = join(import.meta.dir, "..");

/** The only feature-spec scans allowed: each is a state a walk cannot reach, with the exact label source and count. */
export const FEATURE_SCAN_ALLOWLIST: readonly FeatureScanException[] = [
  {
    file: "e2e/table-talk.spec.ts",
    label: '"table talk picker"',
    count: 1,
    reason: "the open talk picker is a dialog the table-a11y walk does not open (AX1 exception)",
  },
  {
    file: "e2e/table-talk.spec.ts",
    label: '"table talk bubble"',
    count: 1,
    reason: "the remote talk bubble at N=4 is the allowlisted bubble exception; compact bubble is scanned once at N=10",
  },
  {
    file: "e2e/table-talk-layout.spec.ts",
    label: "`compact table talk at ${seats} seats`",
    count: 1,
    reason: "the compact talk bubble scans once at N=10; the N=6 case keeps its layout assertions only",
  },
  {
    file: "e2e/table-scene.spec.ts",
    label: "`round result frame ${label}`",
    count: 1,
    reason: "the transient felt result frame is a timed panel; the helper scans once at N=4 390x844",
  },
  {
    file: "e2e/table-scene.spec.ts",
    label: "`#227 over FINISHED ${size.width}x${size.height}`",
    count: 1,
    reason: "the FINISHED Over full-game state is scanned at 390x844 and 1280x800",
  },
  {
    file: "e2e/table-scene.spec.ts",
    label: '"avatar shapes at both tile sizes"',
    count: 1,
    reason: "the synthetic avatar-shape gallery is built from the component, not a screen state a walk reaches",
  },
];

function realSources(root = ROOT): A11ySource[] {
  return discoverE2eFiles(root).map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

const spec = (path: string, body: string): A11ySource[] => [{ path, text: body }];
const report = (violations: readonly A11yViolation[]): string =>
  violations.map((v) => `${v.code} ${v.file}${v.label === undefined ? "" : ` (${v.label})`} — ${v.message}`).join("\n");

describe("e2e accessibility scan ownership", () => {
  test("every real e2e scan call is owned by a11y, table-a11y, the axe helper or an exact feature exception", () => {
    const violations = checkE2eA11y(realSources(), FEATURE_SCAN_ALLOWLIST);
    expect(report(violations), `e2e scan ownership violations:\n${report(violations)}`).toBe("");
  });

  test("planted: nested and symlinked e2e sources are discovered and checked for scan ownership", () => {
    const root = mkdtempSync(join(tmpdir(), "dc-e2e-a11y-"));
    try {
      mkdirSync(join(root, "e2e", "nested"), { recursive: true });
      mkdirSync(join(root, "shared"), { recursive: true });
      const source = `import { scan } from "../support/a11y";\nawait scan(page, "nested state");`;
      writeFileSync(join(root, "e2e", "nested", "feature.spec.ts"), source);
      writeFileSync(join(root, "shared", "linked.spec.ts"), source);
      symlinkSync(join(root, "shared"), join(root, "e2e", "linked"), "dir");
      const discovered = realSources(root);
      expect(discovered.map((s) => s.path)).toEqual(["e2e/linked/linked.spec.ts", "e2e/nested/feature.spec.ts"]);
      expect(checkE2eA11y(discovered, []).map((v) => [v.code, v.file, v.label])).toEqual([
        ["A1", "e2e/linked/linked.spec.ts", '"nested state"'],
        ["A1", "e2e/nested/feature.spec.ts", '"nested state"'],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("planted: an unallowlisted feature-spec scan fails A1", () => {
    const violations = checkE2eA11y(
      spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\ntest("x", async ({ page }) => { await scan(page, "feature screen"); });`),
      [],
    );
    expect(violations.map((v) => [v.code, v.file, v.label, v.message])).toEqual([
      ["A1", "e2e/feature.spec.ts", '"feature screen"', 'scan() call with label "feature screen" is not on the feature-scan exception allowlist'],
    ]);
  });

  test("planted: an extra scan in an allowlisted spec fails A1 when new and A2 when duplicating an allowed label", () => {
    const allow: FeatureScanException[] = [
      { file: "e2e/feature.spec.ts", label: '"open picker"', count: 1, reason: "dialog a walk cannot reach" },
    ];
    const extraLabel = checkE2eA11y(
      spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "open picker");\nawait scan(page, "another state");`),
      allow,
    );
    expect(extraLabel.map((v) => [v.code, v.label])).toEqual([["A1", '"another state"']]);
    const duplicate = checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "open picker");\nawait scan(page, "open picker");`), allow);
    expect(duplicate.map((v) => [v.code, v.label, v.message])).toEqual([
      ["A2", '"open picker"', "exception allowlist expects 1 scan() call site(s), found 2"],
    ]);
  });

  test("planted: removing an allowlisted scan fails A2, and a stale exception with no call fails A3", () => {
    const allow: FeatureScanException[] = [
      { file: "e2e/feature.spec.ts", label: '"kept"', count: 2, reason: "two sites" },
      { file: "e2e/feature.spec.ts", label: '"removed"', count: 1, reason: "gone site" },
    ];
    const violations = checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "kept");`), allow);
    expect(violations.map((v) => [v.code, v.label, v.message])).toEqual([
      ["A2", '"kept"', "exception allowlist expects 2 scan() call site(s), found 1"],
      ["A3", '"removed"', "exception allowlist entry has no matching scan() call site"],
    ]);
  });

  test("planted: blank reasons, invalid counts, blank file/label, duplicates and owner-file exceptions fail A4 only", () => {
    const scanSource = spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "s");`);
    const blankReason = checkE2eA11y(scanSource, [
      { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "  " },
    ]);
    expect(blankReason.map((v) => [v.code, v.file, v.label, v.message])).toEqual([
      ["A4", "e2e/feature.spec.ts", '"s"', "exception allowlist entry needs a non-empty reason"],
    ]);

    const zeroCount = checkE2eA11y(scanSource, [
      { file: "e2e/feature.spec.ts", label: '"s"', count: 0, reason: "zero" },
    ]);
    expect(zeroCount.map((v) => [v.code, v.message])).toEqual([
      ["A4", "exception allowlist count must be a positive integer"],
    ]);
    const fractionalCount = checkE2eA11y(scanSource, [
      { file: "e2e/feature.spec.ts", label: '"s"', count: 1.5, reason: "fraction" },
    ]);
    expect(fractionalCount.map((v) => [v.code, v.message])).toEqual([
      ["A4", "exception allowlist count must be a positive integer"],
    ]);

    const blankFileLabel = checkE2eA11y(scanSource, [
      { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "valid" },
      { file: "", label: '"s"', count: 1, reason: "empty file" },
      { file: "e2e/feature.spec.ts", label: "", count: 1, reason: "empty label" },
    ]);
    expect(blankFileLabel.map((v) => [v.code, v.message])).toEqual([
      ["A4", "exception allowlist entry needs a file and an exact label"],
      ["A4", "exception allowlist entry needs a file and an exact label"],
    ]);

    const ownerFile = checkE2eA11y(
      spec("e2e/a11y.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "home");`),
      [{ file: "e2e/a11y.spec.ts", label: '"home"', count: 1, reason: "owner file" }],
    );
    expect(ownerFile.map((v) => [v.code, v.file, v.label, v.message])).toEqual([
      ["A4", "e2e/a11y.spec.ts", '"home"', "exception allowlist entry names an owner file, which already owns scan()"],
    ]);

    const duplicate = checkE2eA11y(scanSource, [
      { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "first" },
      { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "second" },
    ]);
    expect(duplicate.map((v) => [v.code, v.message])).toEqual([
      ["A4", "duplicate exception allowlist entry"],
    ]);
  });

  test("planted: owner specs and the axe helper may call scan(); helpers importing ./a11y are resolved and fail A1", () => {
    const allow: FeatureScanException[] = [];
    const owned = [
      ...spec("e2e/a11y.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "home");\nawait scan(page, "gone");`),
      ...spec("e2e/table-a11y.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "table lobby");`),
      ...spec("e2e/support/a11y.ts", `export async function scan(page: Page, label: string) {}`),
    ];
    expect(report(checkE2eA11y(owned, allow))).toBe("");

    const helper = checkE2eA11y(spec("e2e/support/helper.ts", `import { scan } from "./a11y";\nexport async function hidden(page: Page) { await scan(page, "hidden"); }`), allow);
    expect(helper.map((v) => [v.code, v.file, v.label])).toEqual([["A1", "e2e/support/helper.ts", '"hidden"']]);
    const helperAliased = checkE2eA11y(spec("e2e/support/helper-aliased.ts", `import { scan as axe } from "./a11y";\nexport async function hidden(page: Page) { await axe(page, "alias hidden"); }`), allow);
    expect(helperAliased.map((v) => [v.code, v.file, v.label])).toEqual([["A1", "e2e/support/helper-aliased.ts", '"alias hidden"']]);
    const helperNamespace = checkE2eA11y(spec("e2e/support/helper-namespace.ts", `import * as h from "./a11y";\nexport async function hidden(page: Page) { await h.scan(page, "namespace hidden"); }`), allow);
    expect(helperNamespace.map((v) => [v.code, v.file, v.label])).toEqual([["A1", "e2e/support/helper-namespace.ts", '"namespace hidden"']]);
    const helperElement = checkE2eA11y(spec("e2e/support/helper-element.ts", `import * as h from "./a11y";\nawait h["scan"](page, "namespace element");`), allow);
    expect(helperElement.map((v) => [v.code, v.file, v.label])).toEqual([["A1", "e2e/support/helper-element.ts", '"namespace element"']]);

    const aliased = checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan as axe } from "./support/a11y";\nawait axe(page, "aliased");`), allow);
    expect(aliased.map((v) => [v.code, v.label])).toEqual([["A1", '"aliased"']]);
    const otherModule = checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan } from "./other";\nawait scan(page, "other helper");`), allow);
    expect(report(otherModule)).toBe("");
  });

  test("planted: local aliases, namespace destructuring, element access and dynamic import destructuring fail A1", () => {
    const allow: FeatureScanException[] = [];
    const cases: Array<[string, string, string]> = [
      ["alias", `import { scan } from "./support/a11y";\nconst run = scan;\nawait run(page, "local alias");`, '"local alias"'],
      ["namespace property alias", `import * as a11y from "./support/a11y";\nconst run = a11y.scan;\nawait run(page, "namespace alias");`, '"namespace alias"'],
      ["element access", `import * as a11y from "./support/a11y";\nawait a11y["scan"](page, "element access");`, '"element access"'],
      ["namespace destructure", `import * as h from "./support/a11y";\nconst { scan: run } = h;\nawait run(page, "namespace destructure");`, '"namespace destructure"'],
      ["dynamic import destructure", `const { scan: run } = await import("./support/a11y");\nawait run(page, "dynamic destructure");`, '"dynamic destructure"'],
      ["dynamic import namespace", `const h = await import("./support/a11y");\nawait h["scan"](page, "dynamic namespace");`, '"dynamic namespace"'],
    ];
    for (const [name, source, label] of cases) {
      const violations = checkE2eA11y(spec("e2e/feature.spec.ts", source), allow);
      expect(violations.map((v) => [v.code, v.file, v.label, v.message]), name).toEqual([
        ["A1", "e2e/feature.spec.ts", label, `scan() call with label ${label} is not on the feature-scan exception allowlist`],
      ]);
    }
  });

  test("planted: a valid allowlisted feature scan with a reason passes", () => {
    const allow: FeatureScanException[] = [
      { file: "e2e/feature.spec.ts", label: '"open picker"', count: 1, reason: "dialog a walk cannot reach" },
    ];
    expect(report(checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "open picker");`), allow))).toBe("");
  });
});
