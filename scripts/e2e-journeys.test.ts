import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { BANNED_JOURNEY_APIS, checkJourneyLayoutOwners, checkJourneySources, type JourneySource, type JourneyViolation } from "./e2e-journeys";

// Policy test for journey specs (docs/testing.md 4.10 J1, 4.7 L4, LLD 7 section 11, B1, TT9, TT12): journey specs carry
// step arrival and cross-device state only, never browser layout/geometry/styling/screenshot APIs; contract 4.7 lists
// the exact browser layout owners; and the docs agree on the moved owners and the removed section 6 gap.

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** Contract 4.7's exact browser layout owners, including the three layout specs this step adds. */
export const LAYOUT_OWNERS = [
  "lobby-layout",
  "host-console-layout",
  "table-talk-layout",
  "table-clearance",
  "scene-header",
  "hand-fold",
  "judge-fold",
  "writing-layout",
  "writing-primer",
  "start-screens",
  "table-scene",
] as const;

/** Literal pin for the banned journey API list so deleting or weakening an entry fails naming the missing API. */
export const EXPECTED_BANNED_JOURNEY_APIS = [
  "getBoundingClientRect",
  "getClientRects",
  "getComputedStyle",
  "boundingBox",
  "scrollWidth",
  "clientWidth",
  "scrollHeight",
  "clientHeight",
  "offsetWidth",
  "offsetHeight",
  "innerWidth",
  "innerHeight",
  "viewportSize",
  "setViewportSize",
  "screenshot",
  "testInfo.attach",
  "elementHandle",
  "compareDocumentPosition",
  "toHaveCSS",
  "toHaveScreenshot",
  "toHaveClass",
  'getAttribute("class")',
  'toHaveAttribute("class")',
  "className",
  "classList",
] as const;

/** The journey specs named by docs/testing.md 4.10 (owning journey names, unchanged by this step). */
const JOURNEYS = ["smoke", "join", "return", "membership", "draft", "full-game", "host-console", "table-talk"] as const;

/** The text under a markdown heading, up to the next heading of the same or a higher level. */
function sectionStarting(md: string, prefix: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(prefix));
  if (start < 0) return "";
  const level = /^#+/.exec(lines[start]!)![0].length;
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && /^#+/.exec(l)![0].length <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

const inlineCode = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
const report = (violations: readonly JourneyViolation[]): string =>
  violations
    .map((v) => `${v.code} ${v.file}${v.line === undefined ? "" : `:${v.line}`}${v.api === undefined ? "" : ` (${v.api})`} — ${v.message}`)
    .join("\n");

const testing = read("docs/testing.md");
const lld = read("docs/lld/07-web-client.md");
const contract47 = sectionStarting(testing, "### 4.7 ");
const contract410 = sectionStarting(testing, "### 4.10 ");
const gap6 = sectionStarting(testing, "## 6. ");

/** The journey spec paths named in docs/testing.md 4.10's "Owns." line. */
function journeySpecsFrom(md: string): string[] {
  const owns = /^\*\*Owns\.\*\*([^\n]*)/m.exec(sectionStarting(md, "### 4.10 "))?.[1] ?? "";
  return inlineCode(owns).map((name) => `e2e/${name}.spec.ts`);
}

/** The browser spec names on contract 4.7's "Real CSS" bullet. */
function realCssOwners(md: string): string[] {
  const lines = sectionStarting(md, "### 4.7 ").split("\n");
  const start = lines.findIndex((line) => line.startsWith("- Real CSS:"));
  if (start < 0) return [];
  const bullet: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (i > start && line.startsWith("- ")) break;
    bullet.push(line);
  }
  return inlineCode(bullet.join("\n"));
}

function rowOf(md: string, label: string): string | undefined {
  return md
    .split("\n")
    .find((line) => line.startsWith(`| ${label} |`));
}

/** A table row plus the detail block headed by its first cell, so a "must not say" check covers text moved below the table. */
function entryOf(md: string, label: string): string {
  const block = new RegExp(`^\\*\\*${label}\\*\\*\\n((?:(?:[ \\t]*- [^\\n]*)?\\n)+)`, "m").exec(md)?.[1] ?? "";
  return `${rowOf(md, label) ?? ""}\n${block}`;
}

/** A top-level `- \`name\`` bullet plus its indented lines, so a "must not say" check covers text moved below it. */
function bulletBlock(md: string, name: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`- \`${name}\``));
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && /^\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join("\n").trimEnd();
}

describe("journey layout ownership policy", () => {
  test("planted: a spec bullet is read with its indented lines, up to the next top-level line", () => {
    const md = "- `join` one:\n  - two\n\n  three\n- `other` four\n\n- `last` five\nprose\n";
    expect(bulletBlock(md, "join")).toBe("- `join` one:\n  - two\n\n  three");
    expect(bulletBlock(md, "last")).toBe("- `last` five");
    expect(bulletBlock(md, "missing")).toBe("");
  });


  test("docs/testing.md 4.10 names the expected journey specs", () => {
    expect(journeySpecsFrom(testing)).toEqual(JOURNEYS.map((name) => `e2e/${name}.spec.ts`));
    expect(contract410).toContain("**Owns.**");
  });

  test("journey specs named in 4.10 use no banned layout/geometry/screenshot APIs", () => {
    const sources: JourneySource[] = journeySpecsFrom(testing).map((path) => ({ path, text: read(path) }));
    const violations = checkJourneySources(sources);
    expect(report(violations), `journey layout API violations:\n${report(violations)}`).toBe("");
  });

  test("banned journey API list is pinned to the literal expected list", () => {
    const expected = new Set<string>(EXPECTED_BANNED_JOURNEY_APIS);
    const actual = new Set<string>(BANNED_JOURNEY_APIS);
    const missing = [...EXPECTED_BANNED_JOURNEY_APIS].filter((api) => !actual.has(api));
    const extra = [...BANNED_JOURNEY_APIS].filter((api) => !expected.has(api));
    expect({ missing, extra }, "banned journey API list drift").toEqual({ missing: [], extra: [] });
  });

  test("planted: every banned journey API fails J1, and comments are ignored", () => {
    const clean: JourneySource = {
      path: "e2e/x.spec.ts",
      text: `// getBoundingClientRect, screenshot, toHaveScreenshot and testInfo.attach in a comment are not calls
const note = "className";
test("x", async ({ page }) => { await expect(page.getByText("x")).toBeVisible(); });`,
    };
    expect(report(checkJourneySources([clean]))).toBe("");
    for (const api of EXPECTED_BANNED_JOURNEY_APIS) {
      const text =
        api === "testInfo.attach"
          ? `test("x", async ({ page }, testInfo) => { await testInfo.attach("shot", { body: "x" }); });`
          : api === "toHaveCSS"
            ? `test("x", async ({ page }) => { await expect(page.locator("div")).toHaveCSS("color", "red"); });`
            : api === "toHaveScreenshot"
              ? `test("x", async ({ page }) => { await expect(page).toHaveScreenshot(); });`
              : api === 'getAttribute("class")'
                ? `test("x", async ({ page }) => { await page.locator("div").getAttribute("class"); });`
                : api === 'toHaveAttribute("class")'
                  ? `test("x", async ({ page }) => { await expect(page.locator("div")).toHaveAttribute("class", "x"); });`
                  : `test("x", async ({ page }) => { const value = (page as any).${api}; void value; });`;
      const violations = checkJourneySources([{ path: "e2e/x.spec.ts", text }]);
      expect(violations.map((v) => [v.code, v.api]), api).toEqual([["J1", api]]);
    }
  });

  test("planted: attach fails J1 through any receiver, alias, renamed parameter, destructuring and element access", () => {
    const cases: Array<[string, string]> = [
      ["renamed test parameter", `test("x", async ({ page }, reporter) => { await reporter.attach("a", {}); });`],
      ["alias", `test("x", async ({ page }, testInfo) => { const info = testInfo; await info.attach("a", {}); });`],
      ["destructured", `test("x", async ({ page }, testInfo) => { const { attach } = testInfo; await attach("a", {}); });`],
      ["renamed destructured", `test("x", async ({ page }, testInfo) => { const { attach: save } = testInfo; await save("a", {}); });`],
      ["element access any receiver", `test("x", async ({ page }, reporter) => { await reporter["attach"]("a", {}); });`],
      ["template element access", "test(\"x\", async ({ page }, reporter) => { await reporter[`attach`](\"a\", {}); });"],
    ];
    for (const [name, text] of cases) {
      const violations = checkJourneySources([{ path: "e2e/x.spec.ts", text }]);
      expect(violations.map((v) => [v.code, v.api]), name).toEqual([["J1", "testInfo.attach"]]);
    }
  });

  test("planted: string-literal class attribute reads fail J1 while other attributes pass", () => {
    const allowed = checkJourneySources([
      {
        path: "e2e/x.spec.ts",
        text: `test("x", async ({ page }) => { await page.locator("a").getAttribute("href"); await expect(page.locator("div")).toHaveAttribute("data-x", "y"); });`,
      },
    ]);
    expect(report(allowed)).toBe("");
    const violations = checkJourneySources([
      {
        path: "e2e/x.spec.ts",
        text: `test("x", async ({ page }) => { await page.locator("div").getAttribute("class"); await expect(page.locator("div")).toHaveAttribute("class", "x"); });`,
      },
    ]);
    expect(violations.map((v) => [v.code, v.api])).toEqual([
      ["J1", 'getAttribute("class")'],
      ["J1", 'toHaveAttribute("class")'],
    ]);
  });

  test("planted: element-access forms, testInfo[\"attach\"] and toHaveScreenshot fail J1", () => {
    const violations = checkJourneySources([
      {
        path: "e2e/x.spec.ts",
        text: `test("x", async ({ page }, testInfo) => { void (page as any)["getBoundingClientRect"]; await testInfo["attach"]("a", {}); await expect(page).toHaveScreenshot(); });`,
      },
    ]);
    expect(violations.map((v) => [v.code, v.api])).toEqual([
      ["J1", "getBoundingClientRect"],
      ["J1", "testInfo.attach"],
      ["J1", "toHaveScreenshot"],
    ]);
  });

  test("contract 4.7 lists exactly the expected browser layout owners", () => {
    const owners = realCssOwners(testing);
    const violations = checkJourneyLayoutOwners(owners, LAYOUT_OWNERS);
    expect(report(violations), `contract 4.7 layout owner drift:\n${report(violations)}`).toBe("");
    expect(contract47).toContain("- Real CSS:");
  });

  test("planted: missing, unexpected and duplicate layout owners fail J2", () => {
    expect(checkJourneyLayoutOwners(["lobby-layout"], ["lobby-layout", "host-console-layout"]).map((v) => [v.code, v.message])).toEqual([
      ["J2", 'contract 4.7 is missing layout owner "host-console-layout"'],
    ]);
    expect(checkJourneyLayoutOwners(["lobby-layout", "join"], ["lobby-layout"]).map((v) => [v.code, v.message])).toEqual([
      ["J2", 'contract 4.7 lists unexpected layout owner "join"'],
    ]);
    expect(checkJourneyLayoutOwners(["lobby-layout", "lobby-layout"], ["lobby-layout"]).map((v) => [v.code, v.message])).toEqual([
      ["J2", 'contract 4.7 lists layout owner "lobby-layout" 2 times'],
    ]);
  });

  test("docs agree on the new layout owners, moved journey claims and the removed section 6 gap", () => {
    expect(gap6).not.toMatch(/Journeys `join`, `full-game`, `host-console` and `table-talk`/);
    expect(gap6).not.toMatch(/lobby layout/i);

    const feature = sectionStarting(lld, "### 7.1a ");
    expect(feature).toContain("one browser assertion in `e2e/table-talk-layout.spec.ts`");
    expect(feature).not.toContain("one browser assertion in `e2e/table-talk.spec.ts`");

    const component = sectionStarting(lld, "### 11.1 ");
    const lobbyRow = rowOf(component, "Lobby layout") ?? "";
    expect(lobbyRow).toContain("e2e/lobby-layout");
    for (const label of ["Lobby layout", "Host console player rows", "Table talk", "Standings HUD band"]) {
      expect(entryOf(component, label).split("\n- ").length, label).toBeGreaterThan(1);
    }
    expect(entryOf(component, "Lobby layout")).not.toContain("e2e/join");
    const hostRow = rowOf(component, "Host console player rows") ?? "";
    expect(hostRow).toContain("e2e/host-console-layout");
    expect(entryOf(component, "Host console player rows")).not.toContain("e2e/host-console.spec.ts");
    const talkRow = rowOf(component, "Table talk") ?? "";
    expect(talkRow).toContain("e2e/table-talk-layout");
    const bandRow = rowOf(component, "Standings HUD band") ?? "";
    expect(bandRow).toContain("table-talk-layout");
    expect(entryOf(component, "Standings HUD band")).not.toContain("full-game");
    expect(lld).not.toContain("e2e/join");

    const e2e = sectionStarting(lld, "### 11.2 ");
    expect(e2e).toContain("`table-talk-layout` E1 talk trigger");
    for (const name of ["lobby-layout", "host-console-layout", "table-talk-layout"]) expect(e2e).toContain(`- \`${name}\``);
    expect(e2e).not.toContain("standingsStrip");
    expect(bulletBlock(e2e, "join")).not.toContain("LC2");
    expect(bulletBlock(e2e, "join")).not.toContain("#233");
    expect(bulletBlock(e2e, "join")).not.toContain("390x844");
    expect(bulletBlock(e2e, "full-game")).not.toContain("standingsStrip");
    expect(bulletBlock(e2e, "full-game")).not.toContain("toHaveText");
    expect(bulletBlock(e2e, "host-console")).not.toContain("44 px");
    expect(bulletBlock(e2e, "table-talk")).not.toContain("E1");
    expect(bulletBlock(e2e, "table-talk")).not.toContain("compact");
    expect(bulletBlock(e2e, "membership")).toContain("remove, leave, start, write screen");
    expect(bulletBlock(e2e, "membership")).toContain("Spectator Board");
    expect(bulletBlock(e2e, "lobby-layout")).not.toContain("membership");
    expect(bulletBlock(e2e, "lobby-layout")).not.toContain("Spectator Board");

    const axe = sectionStarting(lld, "### 11.3 ");
    expect(axe).toContain("compact talk bubble once at N=10 (`table-talk-layout`)");
  });
});
