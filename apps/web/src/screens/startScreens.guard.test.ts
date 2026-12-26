import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { createElement } from "react";
import { renderWith } from "../../test/render";
import { BackLink, Button, Field, GamesSwitch, LinkButton, ListLink, ListRow, Panel, Screen, Section, Select, Title } from "../ui/pixel";

// #259 (LLD 7 section 9.1): the three lazy start screens carry the M6 pixel language through the shared lazy-only
// ui/pixel.tsx primitives: ink borders, hard offset shadows, monospace uppercase labels, a gold current switch tab,
// 44 px targets and no raw hex; ui/kit.tsx and the invite stay on the M5 kit. Every predicate has a planted-regression
// control that must fail it.
const SRC = new URL("..", import.meta.url).pathname;
const read = (rel: string): string => {
  try {
    return readFileSync(joinPath(SRC, rel), "utf8");
  } catch {
    return "";
  }
};
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

function sources(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = joinPath(dir, entry.name);
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path, rel);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

const pixel = read("ui/pixel.tsx");
const home = read("screens/Home.tsx");
const past = read("screens/PastGames.tsx");
const host = read("screens/HostHome.tsx");
const kit = read("ui/kit.tsx");
const joinForm = read("screens/JoinForm.tsx");
const joinScreen = read("screens/Join.tsx");
const START = ["screens/Home.tsx", "screens/HostHome.tsx", "screens/PastGames.tsx"];

const hasInkBorder = (text: string) => text.includes("border-[3px] border-card-edge");
const hasHardShadow = (text: string) => text.includes("shadow-[0_3px_0_var(--color-card-edge)]");
const hasMonoUpper = (text: string) => text.includes("font-mono") && text.includes("uppercase");
const hasGoldCurrent = (text: string) => text.includes("bg-result-gold") && text.includes("text-card-edge");
const hasTouchTarget = (text: string) => /min-h-(?:11|12|\[46px\])/.test(text);
const hasStars = (text: string) => text.includes('"page"');
const hasHex = (text: string) => /#[0-9a-fA-F]{3,8}\b/.test(stripComments(text));

/** A lazy start screen uses the pixel module and takes no presentation primitive from kit; Loading is still shared. */
const usesPixel = (text: string) =>
  /from "\.\.\/ui\/pixel"/.test(text) && !/import \{[^}]*\b(?:Screen|Title|Button|ErrorText|Field|Note|Link)\b[^}]*\} from "\.\.\/ui\/kit"/.test(text);
const usesDirectWouter = (text: string) => /from "wouter"/.test(text);
const kitHasPixel = (text: string) => hasInkBorder(text) || hasHardShadow(text) || text.includes("bg-result-gold") || text.includes("font-mono");
const inviteStaysKit = (form: string, entry: string) =>
  /import \{[^}]*\bButton\b[^}]*\bField\b[^}]*\} from "\.\.\/ui\/kit"/.test(form) && !form.includes('from "../ui/pixel"') && !/\bui=/.test(entry);

function pixelImporters(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([name, text]) => name !== "ui/pixel.tsx" && /from "(?:\.\/|\.\.\/ui\/)pixel"/.test(text))
    .map(([name]) => name)
    .sort();
}

describe("pixel start-screen presentation guard (#259, LLD 7 section 9.1)", () => {
  test("ui/pixel.tsx defines ink borders, hard offset shadows, mono uppercase, gold current state and 44 px targets", () => {
    expect(hasInkBorder(pixel), "ink border").toBe(true);
    expect(hasHardShadow(pixel), "hard offset shadow").toBe(true);
    expect(hasMonoUpper(pixel), "mono uppercase labels").toBe(true);
    expect(hasGoldCurrent(pixel), "gold current state").toBe(true);
    expect(hasTouchTarget(pixel), "44 px target").toBe(true);
    // Planted regressions fail the same predicates for the stated reason.
    expect(hasInkBorder(pixel.replace("border-[3px] border-card-edge", "border border-muted")), "planted muted border").toBe(false);
    expect(hasHardShadow(pixel.replace("shadow-[0_3px_0_var(--color-card-edge)]", "shadow-lg")), "planted soft shadow").toBe(false);
    expect(hasMonoUpper(pixel.replace(/uppercase/g, "")), "planted no uppercase").toBe(false);
    expect(hasGoldCurrent(pixel.replace("bg-result-gold", "bg-fg")), "planted non-gold current tab").toBe(false);
    expect(hasGoldCurrent(pixel.replace("text-card-edge", "text-bg")), "planted non-ink current text").toBe(false);
    expect(hasTouchTarget(pixel.replace(/min-h-(?:11|12|\[46px\])/g, "p-1")), "planted no 44 px floor").toBe(false);
  });

  test("the shared Games switch is a nav named Games with route links and aria-current=page on the current tab", () => {
    expect(pixel).toContain('h("games.switch")');
    expect(pixel).toMatch(/<nav\b[^>]*aria-label=\{h\("games\.switch"\)\}/);
    expect(pixel).toMatch(/href="\/"/);
    expect(pixel).toMatch(/href="\/games"/);
    expect(hasStars(pixel), "page value").toBe(true);
    expect(pixel).toMatch(/aria-current=\{/);
    expect(hasStars(pixel.replace(/"page"/g, '"true"')), "planted wrong aria-current value").toBe(false);
  });

  test("Home, Past games and Host home use ui/pixel and no kit presentation primitives or direct wouter", () => {
    for (const [name, text] of [["Home", home], ["PastGames", past], ["HostHome", host]] as const) {
      expect(usesPixel(text), `${name} not on pixel primitives`).toBe(true);
      expect(usesDirectWouter(text), `${name} imports wouter directly`).toBe(false);
    }
    expect(usesPixel('import { Screen } from "../ui/kit";'), "planted kit Screen").toBe(false);
    expect(usesDirectWouter('import { Link } from "wouter";'), "planted wouter import").toBe(true);
  });

  test("only the three lazy start screens import ui/pixel", () => {
    const files = Object.fromEntries(sources(SRC).map((name) => [name, read(name)]));
    expect(pixelImporters(files)).toEqual(START);
    const planted = { ...files, "screens/Other.tsx": 'import { Screen } from "../ui/pixel";' };
    expect(pixelImporters(planted)).not.toEqual(START);
    expect(pixelImporters(planted)).toContain("screens/Other.tsx");
  });

  test("no raw hex colour in ui/pixel.tsx or the start screens (planted hex fails)", () => {
    for (const [name, text] of [["ui/pixel.tsx", pixel], ["Home", home], ["PastGames", past], ["HostHome", host]] as const) {
      expect(hasHex(text), `${name} has a raw hex colour`).toBe(false);
    }
    expect(hasHex("className=\"bg-[#ff0000]\" /* #259 */"), "planted hex").toBe(true);
    expect(hasHex("// #259 comment only"), "comment hex").toBe(false);
  });

  test("ui/kit.tsx stays the M5 kit with no pixel classes", () => {
    expect(kitHasPixel(kit), "kit carries pixel classes").toBe(false);
    expect(kit).toContain("export function Button");
    expect(kit).toContain("export function Field");
    expect(kitHasPixel(`${kit}\nconst x = "border-[3px] border-card-edge";`), "planted pixel class in kit").toBe(true);
  });

  test("JoinForm defaults to kit primitives and the invite passes no pixel presentation", () => {
    expect(inviteStaysKit(joinForm, joinScreen), "invite not on the kit default").toBe(true);
    expect(inviteStaysKit(joinForm, '<JoinForm gameId={gameId} ui={PIXEL_JOIN} />'), "planted pixel prop on invite").toBe(false);
  });

  test("rendered primitives give every control a 44 px floor and mono uppercase labels (planted undersized/bare controls fail)", async () => {
    const v = await renderWith(
      createElement(Screen, {
        id: "probe",
        children: [
          createElement(Title, { key: "title", children: "Probe" }),
          createElement(Section, { key: "section", children: "Section" }),
          createElement(Button, { key: "button", children: "Go" }),
          createElement(LinkButton, { key: "link-button", href: "/host", children: "Host" }),
          createElement(Field, { key: "field", label: "Email", defaultValue: "" }),
          createElement(Select, { key: "select", defaultValue: "", children: createElement("option", { value: "" }, "Auto") }),
          createElement(Panel, { key: "panel", children: createElement(ListRow, { href: "/g/a", children: "Row" }) }),
          createElement(ListLink, { key: "list-link", href: "/g/b", children: "Card" }),
          createElement(BackLink, { key: "back", href: "/", children: "Back" }),
          createElement(GamesSwitch, { key: "switch", current: "live" }),
        ],
      }),
    );
    const controls = [...v.container.querySelectorAll<HTMLElement>("a, button, input, select")];
    expect(controls.length).toBeGreaterThan(0);
    const missingTarget = controls.filter((el) => !hasTouchTarget(el.className));
    expect(missingTarget.map((el) => `${el.tagName}:${el.textContent}`)).toEqual([]);

    const labels = [...v.container.querySelectorAll<HTMLElement>("label, button, nav a, h2"), v.getByRole("link", { name: "Back" })];
    for (const el of labels) {
      expect(el.className, `${el.tagName} ${el.textContent} mono`).toContain("font-mono");
      expect(el.className, `${el.tagName} ${el.textContent} uppercase`).toContain("uppercase");
    }

    const planted = await renderWith(
      createElement(
        "div",
        null,
        createElement("button", { className: "px-2" }, "Small"),
        createElement("label", { className: "font-mono" }, "Bare"),
        createElement("button", { className: "font-mono uppercase min-h-11" }, "Small type"),
      ),
    );
    const plantedSmall = [...planted.container.querySelectorAll<HTMLElement>("button")].filter((el) => !hasTouchTarget(el.className));
    expect(plantedSmall.map((el) => el.textContent)).toEqual(["Small"]);
    const plantedBare = [...planted.container.querySelectorAll<HTMLElement>("label")].filter((el) => !el.className.includes("uppercase"));
    expect(plantedBare.map((el) => el.textContent)).toEqual(["Bare"]);
  });
});
