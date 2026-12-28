import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "bun:test";
import { checkE2eA11y, type A11ySource, type A11yViolation, type FeatureScanException } from "./e2e-a11y";

// Policy test for accessibility scan ownership (LLD 7 section 11.3, AX1, B1, TT9): only the one axe helper, the two
// walk specs (`a11y` for non-table screens, `table-a11y` for table scenes/layers) and the exact allowlisted feature-spec
// `scan()` exceptions may call `scan()`. Allowlisted entries carry a reason and exact call-site match/count.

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
    file: "e2e/table-talk.spec.ts",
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

function realSources(): A11ySource[] {
  const out: A11ySource[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) out.push({ path: relative(ROOT, full).split(sep).join("/"), text: readFileSync(full, "utf8") });
    }
  };
  walk(join(ROOT, "e2e"));
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const spec = (path: string, body: string): A11ySource[] => [{ path, text: body }];
const report = (violations: readonly A11yViolation[]): string =>
  violations.map((v) => `${v.code} ${v.file}${v.label === undefined ? "" : ` (${v.label})`} — ${v.message}`).join("\n");

describe("e2e accessibility scan ownership", () => {
  test("every real e2e scan call is owned by a11y, table-a11y, the axe helper or an exact feature exception", () => {
    const violations = checkE2eA11y(realSources(), FEATURE_SCAN_ALLOWLIST);
    expect(report(violations), `e2e scan ownership violations:\n${report(violations)}`).toBe("");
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
      spec("e2e/feature.spec.ts", `await scan(page, "open picker");\nawait scan(page, "another state");`),
      allow,
    );
    expect(extraLabel.map((v) => [v.code, v.label])).toEqual([["A1", '"another state"']]);
    const duplicate = checkE2eA11y(spec("e2e/feature.spec.ts", `await scan(page, "open picker");\nawait scan(page, "open picker");`), allow);
    expect(duplicate.map((v) => [v.code, v.label, v.message])).toEqual([
      ["A2", '"open picker"', "exception allowlist expects 1 scan() call site(s), found 2"],
    ]);
  });

  test("planted: removing an allowlisted scan fails A2, and a stale exception with no call fails A3", () => {
    const allow: FeatureScanException[] = [
      { file: "e2e/feature.spec.ts", label: '"kept"', count: 2, reason: "two sites" },
      { file: "e2e/feature.spec.ts", label: '"removed"', count: 1, reason: "gone site" },
    ];
    const violations = checkE2eA11y(spec("e2e/feature.spec.ts", `await scan(page, "kept");`), allow);
    expect(violations.map((v) => [v.code, v.label, v.message])).toEqual([
      ["A2", '"kept"', "exception allowlist expects 2 scan() call site(s), found 1"],
      ["A3", '"removed"', "exception allowlist entry has no matching scan() call site"],
    ]);
  });

  test("planted: blank reasons, invalid counts, duplicates and owner-file exceptions fail A4", () => {
    const violations = checkE2eA11y(
      spec("e2e/feature.spec.ts", `await scan(page, "s");`),
      [
        { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "  " },
        { file: "e2e/feature.spec.ts", label: '"s"', count: 0, reason: "zero" },
        { file: "e2e/feature.spec.ts", label: '"s"', count: 1.5, reason: "fraction" },
        { file: "e2e/feature.spec.ts", label: '"s"', count: 1, reason: "duplicate" },
        { file: "e2e/a11y.spec.ts", label: '"owned"', count: 1, reason: "owner file" },
        { file: "e2e/feature.spec.ts", label: "", count: 1, reason: "empty label" },
      ],
    );
    expect(report(violations)).toContain("A4 e2e/feature.spec.ts (\"s\") — exception allowlist entry needs a non-empty reason");
    expect(violations.filter((v) => v.message.includes("positive integer")).map((v) => v.code)).toEqual(["A4", "A4"]);
    expect(violations.some((v) => v.code === "A4" && v.message === "duplicate exception allowlist entry")).toBe(true);
    expect(violations.filter((v) => v.message.includes("owner file")).map((v) => v.code)).toEqual(["A4"]);
    expect(violations.filter((v) => v.message.includes("needs a file and an exact label")).map((v) => v.code)).toEqual(["A4"]);
  });

  test("planted: owner specs and the axe helper may call scan(), and a support helper or aliased import may not", () => {
    const allow: FeatureScanException[] = [];
    const owned = [
      ...spec("e2e/a11y.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "home");\nawait scan(page, "gone");`),
      ...spec("e2e/table-a11y.spec.ts", `import { scan } from "./support/a11y";\nawait scan(page, "table lobby");`),
      ...spec("e2e/support/a11y.ts", `export async function scan(page: Page, label: string) {}`),
    ];
    expect(report(checkE2eA11y(owned, allow))).toBe("");
    const helper = checkE2eA11y(spec("e2e/support/helper.ts", `import { scan } from "./a11y";\nexport async function hidden(page: Page) { await scan(page, "hidden"); }`), allow);
    expect(helper.map((v) => [v.code, v.file])).toEqual([["A1", "e2e/support/helper.ts"]]);
    const aliased = checkE2eA11y(spec("e2e/feature.spec.ts", `import { scan as axe } from "./support/a11y";\nawait axe(page, "aliased");`), allow);
    expect(aliased.map((v) => [v.code, v.label])).toEqual([["A1", '"aliased"']]);
  });

  test("planted: a valid allowlisted feature scan with a reason passes", () => {
    const allow: FeatureScanException[] = [
      { file: "e2e/feature.spec.ts", label: '"open picker"', count: 1, reason: "dialog a walk cannot reach" },
    ];
    expect(report(checkE2eA11y(spec("e2e/feature.spec.ts", `await scan(page, "open picker");`), allow))).toBe("");
  });
});
