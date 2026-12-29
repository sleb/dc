import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { discoverE2eFiles } from "./e2e-files";
import { checkE2eSeeding, UI_JOIN_FILES, UI_WRITING_FILES, type SeedingSource, type SeedingViolation } from "./e2e-seeding";

// Policy test for e2e setup ownership (docs/testing.md 4.10/4.12 TT7, TT8, B1, TT9, LLD 7 section 11.2): only the named
// flow-owner specs drive UI join (`e2e/join.spec.ts`) or UI writing/typing/Finish (`e2e/draft.spec.ts`,
// `e2e/offline.spec.ts`, `e2e/keyboard.spec.ts`). Every other e2e source seeds players and phase through the emulator
// helper `e2e/support/seed.ts` without calling the UI helpers or driving join/write controls. Planted fixtures prove
// helper calls, aliases, namespace/dynamic imports and join/write interaction tokens fail for the stated reason. Bounded
// static policy: wrapper functions, computed property keys, re-exports through another module, non-literal dynamic
// imports and edits made inside evaluate callbacks are left to source review (simple string constants and local
// locator/label aliases are resolved, and evaluate/evaluateAll count when their callback performs an element
// interaction); the UI helper implementation `e2e/support/game.ts` is skipped because the allowlists govern its call sites.

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** The text under a markdown heading, up to the next heading of the same or a higher level. */
function sectionStarting(md: string, prefix: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(prefix));
  if (start < 0) return "";
  const level = /^#+/.exec(lines[start]!)![0].length;
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && /^#+/.exec(l)![0].length <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

const EXPECTED_JOIN_OWNERS = ["e2e/join.spec.ts"] as const;
const EXPECTED_WRITING_OWNERS = ["e2e/draft.spec.ts", "e2e/offline.spec.ts", "e2e/keyboard.spec.ts"] as const;

function realSources(root = ROOT): SeedingSource[] {
  return discoverE2eFiles(root).map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

const spec = (path: string, body: string): SeedingSource[] => [{ path, text: body }];
const report = (violations: readonly SeedingViolation[]): string =>
  violations.map((v) => `${v.code} ${v.file}${v.line === undefined ? "" : `:${v.line}`}${v.helper === undefined ? "" : ` (${v.helper})`}${v.control === undefined ? "" : ` (${v.control})`} — ${v.message}`).join("\n");

describe("e2e UI flow ownership policy", () => {
  test("owner allowlists are pinned to the exact named files", () => {
    expect([...UI_JOIN_FILES]).toEqual([...EXPECTED_JOIN_OWNERS]);
    expect([...UI_WRITING_FILES]).toEqual([...EXPECTED_WRITING_OWNERS]);
  });

  test("every real e2e UI join/write call and control interaction is in an owner spec", () => {
    const violations = checkE2eSeeding(realSources());
    expect(report(violations), `e2e seeding ownership violations:\n${report(violations)}`).toBe("");
  });

  test("planted: nested and symlinked e2e sources are discovered and checked for UI flow ownership", () => {
    const root = mkdtempSync(join(tmpdir(), "dc-e2e-seeding-"));
    try {
      mkdirSync(join(root, "e2e", "nested"), { recursive: true });
      mkdirSync(join(root, "shared"), { recursive: true });
      const source = `import { joinByCode } from "../support/game";\nawait joinByCode(page, "BCDF", "Ana");`;
      writeFileSync(join(root, "e2e", "nested", "feature.spec.ts"), source);
      writeFileSync(join(root, "shared", "linked.spec.ts"), source);
      symlinkSync(join(root, "shared"), join(root, "e2e", "linked"), "dir");
      const discovered = realSources(root);
      expect(discovered.map((s) => s.path)).toEqual(["e2e/linked/linked.spec.ts", "e2e/nested/feature.spec.ts"]);
      expect(checkE2eSeeding(discovered).map((v) => [v.code, v.file])).toEqual([
        ["S1", "e2e/linked/linked.spec.ts"],
        ["S1", "e2e/nested/feature.spec.ts"],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("planted: joinByCode and writeCards outside their owners fail S1 and S2 naming file and line", () => {
    const violations = checkE2eSeeding(
      spec(
        "e2e/feature.spec.ts",
        `import { createGame, joinByCode, writeCards } from "./support/game";
test("x", async ({ page }) => {
  await joinByCode(page, "BCDF", "Ana");
  await writeCards(page);
});`,
      ),
    );
    expect(violations.map((v) => [v.code, v.file, v.line, v.helper])).toEqual([
      ["S1", "e2e/feature.spec.ts", 3, "joinByCode"],
      ["S2", "e2e/feature.spec.ts", 4, "writeCards"],
    ]);
  });

  test("planted: owners may call only their own flow helpers; join calling writeCards fails and draft calling joinByCode fails", () => {
    expect(report(checkE2eSeeding(spec("e2e/join.spec.ts", `import { joinByCode, joinByLink } from "./support/game";\nawait joinByCode(p, c, n);\nawait joinByLink(p, i, n);`)))).toBe("");
    expect(report(checkE2eSeeding(spec("e2e/draft.spec.ts", `import { writeCards } from "./support/game";\nawait writeCards(p);`)))).toBe("");
    expect(checkE2eSeeding(spec("e2e/join.spec.ts", `import { writeCards } from "./support/game";\nawait writeCards(p);`)).map((v) => v.code)).toEqual(["S2"]);
    expect(checkE2eSeeding(spec("e2e/keyboard.spec.ts", `import { joinByCode } from "./support/game";\nawait joinByCode(p, c, n);`)).map((v) => v.code)).toEqual(["S1"]);
  });

  test("planted: aliased, namespace, element-access and dynamic-import helper calls fail S1/S2", () => {
    const cases: Array<[string, string, "S1" | "S2"]> = [
      ["aliased import", `import { joinByCode as join } from "./support/game";\nawait join(p, c, n);`, "S1"],
      ["local alias", `import { writeCards } from "./support/game";\nconst type = writeCards;\nawait type(p);`, "S2"],
      ["namespace property", `import * as game from "./support/game";\nawait game.joinByLink(p, i, n);`, "S1"],
      ["namespace element", `import * as game from "./support/game";\nawait game["writeCards"](p);`, "S2"],
      ["namespace destructure", `import * as game from "./support/game";\nconst { joinByCode: join } = game;\nawait join(p, c, n);`, "S1"],
      ["dynamic import destructure", `const { writeCards: write } = await import("./support/game");\nawait write(p);`, "S2"],
      ["dynamic import namespace", `const game = await import("./support/game");\nawait game["joinByCode"](p, c, n);`, "S1"],
      ["nested support helper", `import { joinByCode } from "./game";\nawait joinByCode(p, c, n);`, "S1"],
    ];
    for (const [name, source, code] of cases) {
      const path = name === "nested support helper" ? "e2e/support/helper.ts" : "e2e/feature.spec.ts";
      const violations = checkE2eSeeding(spec(path, source));
      expect(violations.map((v) => v.code), name).toEqual([code]);
    }
  });

  test("planted: join-screen control interactions fail S3 in non-owners and pass in join", () => {
    const cases: Array<[string, string]> = [
      ["join button", `await page.getByRole("button", { name: "Join game" }).click();`],
      ["join as", `await page.getByRole("button", { name: "Join as Ana" }).tap();`],
      ["join as regex", `await page.getByRole("button", { name: /^Join as / }).click();`],
      ["your name fill", `await page.getByLabel("Your name").fill("Ana");`],
      ["invite screen locator", `await page.locator('[data-screen="invite"] button').click();`],
    ];
    for (const [name, source] of cases) {
      expect(checkE2eSeeding(spec("e2e/feature.spec.ts", source)).map((v) => v.code), name).toEqual(["S3"]);
      expect(report(checkE2eSeeding(spec("e2e/join.spec.ts", source))), name).toBe("");
    }
  });

  test("planted: writing-screen control interactions fail S4 in non-owners and pass in the writing owners", () => {
    const cases: Array<[string, string]> = [
      ["add card", `await page.getByRole("button", { name: "Add a card" }).click();`],
      ["red card fill", `await page.getByRole("textbox", { name: "Red card 1", exact: true }).fill("x");`],
      ["red card template", "await page.getByRole(\"textbox\", { name: `Red card ${i}` }).fill(\"x\");"],
      ["finish", `await page.getByRole("button", { name: "Finish writing" }).click();`],
      ["write locator", `await page.locator('[data-screen="write"] [data-save]').click();`],
      ["const selector", `const WRITE = '[data-screen="write"]';\nawait page.locator(WRITE).click();`],
    ];
    for (const [name, source] of cases) {
      expect(checkE2eSeeding(spec("e2e/feature.spec.ts", source)).map((v) => v.code), name).toEqual(["S4"]);
      for (const owner of UI_WRITING_FILES) expect(report(checkE2eSeeding(spec(owner, source))), `${name} in ${owner}`).toBe("");
    }
  });

  test("docs record the seeding helper, strict flow owners and the removed section 6 gap", () => {
    const testing = read("docs/testing.md");
    expect(sectionStarting(testing, "## 6. ")).not.toContain("Table specs build large tables repeatedly through the UI");
    expect(sectionStarting(testing, "## 6. ")).not.toContain("no API seeding helper");
    const journeys = sectionStarting(testing, "### 4.10 ");
    expect(journeys).toContain("e2e/support/seed.ts");
    expect(journeys).toContain("scripts/e2e-seeding.test.ts");
    expect(journeys).toContain("only `join` drives UI join");
    expect(journeys).toContain("only `draft`, `offline`, `keyboard` drive UI writing/typing/Finish");
    expect(journeys).toContain("specs that seed additional seats or a post-lobby phase");
    expect(journeys).not.toContain("every other spec seeds");
    expect(sectionStarting(testing, "### 4.12 ")).toContain("scripts/e2e-seeding.test.ts");

    const lld7 = read("docs/lld/07-web-client.md");
    const harness = sectionStarting(lld7, "### 11.2 ");
    expect(harness).toContain("e2e/support/seed.ts");
    expect(harness).toContain("storeHarness");
    expect(harness).toContain("scripts/e2e-seeding.test.ts");
    expect(harness).toContain("- `seed` (desktop only)");
    expect(harness).toMatch(/UI join only in `join`; UI writing\/typing\/Finish only in `draft`, `offline`, `keyboard`/);
    expect(harness).toContain("specs that seed additional seats or a post-lobby phase");
    expect(harness).not.toContain("every other spec uses the helper");

    expect(read("scripts/README.md")).toContain("`e2e-seeding.ts`, `e2e-seeding.test.ts`");
    expect(read("scripts/README.md")).toContain("specs that seed additional seats or a post-lobby phase");
    expect(read("scripts/README.md")).not.toContain("every other spec seeds through");
    expect(read("docs/lld/00-platform-build-deploy.md")).toContain("e2e seeding helper (`e2e/support/seed.ts`) uses the same emulator-only `storeHarness`");
  });

  test("planted: locator aliases and evaluate/dispatchEvent/pressSequentially fail S3/S4", () => {
    const cases: Array<[string, string, "S3" | "S4"]> = [
      ["join locator alias", `const join = page.getByRole("button", { name: "Join game" });\nawait join.click();`, "S3"],
      ["writing locator alias", `const finish = page.getByRole("button", { name: "Finish writing" });\nawait finish.click();`, "S4"],
      ["label const through alias", `const label = "Finish writing";\nconst finish = page.getByRole("button", { name: label });\nawait finish.click();`, "S4"],
      ["alias of alias", `const finish = page.getByRole("button", { name: "Finish writing" });\nconst done = finish;\nawait done.click();`, "S4"],
      ["evaluate on locator", `await page.getByRole("button", { name: "Finish writing" }).evaluate((el) => (el as HTMLButtonElement).click());`, "S4"],
      ["evaluate on alias", `const finish = page.getByRole("button", { name: "Finish writing" });\nawait finish.evaluate((el) => (el as HTMLButtonElement).click());`, "S4"],
      ["dispatchEvent", `await page.getByRole("button", { name: "Join game" }).dispatchEvent("click");`, "S3"],
      ["pressSequentially", `await page.getByRole("textbox", { name: "Red card 1", exact: true }).pressSequentially("x");`, "S4"],
    ];
    for (const [name, source, code] of cases) {
      expect(checkE2eSeeding(spec("e2e/feature.spec.ts", source)).map((v) => v.code), name).toEqual([code]);
    }
  });

  test("planted: read-only locator aliases and unrelated aliases pass", () => {
    const clean = spec(
      "e2e/writing-layout.spec.ts",
      `const finish = page.getByRole("button", { name: "Finish writing" });
const label = "Finish writing";
const other = page.getByRole("button", { name: "Play" });
await expect(finish).toBeVisible();
await other.click();
void label;`,
    );
    expect(report(checkE2eSeeding(clean))).toBe("");
  });

  test("planted: read-only locators, host setup helpers, comments and the UI helper implementation pass", () => {
    const clean: SeedingSource[] = [
      {
        path: "e2e/writing-layout.spec.ts",
        text: `// joinByCode, writeCards and page.getByRole("button", { name: "Finish writing" }).click() in a comment are not calls.
import { createGame, expectPlayers, signInAsHost } from "./support/game";
test("x", async ({ page }) => {
  await signInAsHost(page);
  await createGame(page, "Maya");
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeVisible();
});`,
      },
      {
        path: "e2e/support/game.ts",
        text: `export async function joinByCode(page, code, name) { await page.getByLabel("Room code").fill(code); await page.getByRole("button", { name: "Join game" }).click(); }\nexport async function writeCards(page) { await page.getByRole("textbox", { name: "Red card 1" }).fill("x"); }`,
      },
      {
        path: "e2e/support/seed.ts",
        text: `import { signInAsHost, createGame } from "./game";\nexport async function seed(host, device) { await signInAsHost(host); return createGame(host, "Maya"); }`,
      },
    ];
    expect(report(checkE2eSeeding(clean))).toBe("");
  });
});
