import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// LLD 7 section 10.1: the rare and late-mounted screens ride the lazy Sheets chunk, so the entry stays under its cap. A static
// import of one of them from the game route would put it back in the entry.
const game = readFileSync(new URL("./Game.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../app/App.tsx", import.meta.url), "utf8");
const sheets = readFileSync(new URL("../ui/Sheets.tsx", import.meta.url), "utf8");
const MOVED = ["Over", "Gone", "Departed", "Board", "SitOut", "Paused", "JudgeReveal", "JudgeWait", "JudgingWait", "NeedsLink", "DepartureNotice", "CommandNotice"];

describe("lazy game screens (#219 entry budget)", () => {
  test("Game.tsx imports none of the moved screens statically, and loads each from the Sheets chunk", () => {
    for (const name of MOVED) {
      expect(game, `${name} statically imported`).not.toMatch(new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from "\\./`, "m"));
      expect(game, `${name} lazy`).toContain(`const ${name} = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.${name} })));`);
    }
  });
  test("Sheets re-exports every moved screen and Game mounts each behind a Suspense fallback", () => {
    for (const name of MOVED) {
      expect(sheets, `${name} not re-exported by Sheets`).toMatch(new RegExp(`^export \\{[^}]*\\b${name}\\b[^}]*\\} from "`, "m"));
      expect(game, `${name} not mounted behind Suspense`).toMatch(new RegExp(`<Suspense fallback=\\{(?:LOADING|null)\\}><${name}(?=\\s|/|>)`));
    }
  });
  test("negative control: a static import would be caught", () => {
    expect('import { Over } from "./Over";').toMatch(new RegExp(`^import \\{[^}]*\\bOver\\b[^}]*\\} from "\\./`, "m"));
  });
  test("App.tsx loads UpdateBanner lazily from the Sheets chunk (#229 entry budget)", () => {
    expect(app, "UpdateBanner statically imported").not.toMatch(/^import \{[^}]*\bUpdateBanner\b[^}]*\} from "\.\/UpdateBanner"/m);
    expect(app).toContain('const UpdateBanner = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.UpdateBanner })));');
    expect(app).toContain("<Suspense fallback={null}><UpdateBanner /></Suspense>");
    expect(sheets).toContain('export { UpdateBanner } from "../app/UpdateBanner";');
  });
});

// 10.6 V9: bookmark code rides the lazy Sheets chunk; no entry screen imports it statically.
const write = readFileSync(new URL("./Write.tsx", import.meta.url), "utf8");
const hand = readFileSync(new URL("./Hand.tsx", import.meta.url), "utf8");
const result = readFileSync(new URL("./ResultPanel.tsx", import.meta.url), "utf8");
const me = readFileSync(new URL("./Me.tsx", import.meta.url), "utf8");
const bookmarkImport = /\bfrom\s+["']\.\.?\/bookmarks\//;
const staticBookmarkName = /^import\b[^;]*\bBookmark\b[^;]*from\s/m;

describe("lazy bookmark controls (10.6 V9)", () => {
  test("entry screens import no bookmark module and load Bookmark lazily from the Sheets chunk", () => {
    for (const [name, text] of [["Game.tsx", game], ["App.tsx", app], ["Write.tsx", write], ["Hand.tsx", hand], ["ResultPanel.tsx", result], ["Me.tsx", me]] as const) {
      expect(text, `${name} statically imports bookmarks`).not.toMatch(bookmarkImport);
      expect(text, `${name} statically imports Bookmark`).not.toMatch(staticBookmarkName);
    }
    for (const [name, text] of [["Write.tsx", write], ["Hand.tsx", hand], ["ResultPanel.tsx", result]] as const) {
      expect(text, `${name} lazy Bookmark`).toContain('const Bookmark = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.Bookmark })));');
      expect(text, `${name} mounts Bookmark behind Suspense`).toMatch(/<Suspense fallback=\{null\}><Bookmark\b/);
    }
    expect(sheets).toContain('export { Bookmark } from "../bookmarks/Bookmark";');
    expect(sheets).toContain('export { useSavedCards } from "../bookmarks/state";');
    expect(me).toContain('import { useSavedCards } from "../ui/Sheets";');
  });

  test("negative controls: a planted static import or marker is caught", () => {
    expect('import { Bookmark } from "../bookmarks/Bookmark";', "planted static path").toMatch(bookmarkImport);
    expect('import { Bookmark } from "../ui/Sheets";', "planted static name").toMatch(staticBookmarkName);
    expect('const x = lazy(() => import("../bookmarks/Bookmark").then((m) => ({ default: m.Bookmark })));').not.toContain('const Bookmark = lazy(() => import("../ui/Sheets")');
  });
});

describe("lazy writing explainer and empty note (10.6 ruling A)", () => {
  test("Write.tsx loads WriteIntro lazily from Sheets and reads no explainer or empty-note copy directly", () => {
    expect(write, "WriteIntro lazy import").toContain('const WriteIntro = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.WriteIntro })));');
    expect(write, "WriteIntro mounted behind Suspense").toContain("<Suspense fallback={null}><WriteIntro empty={written === 0} /></Suspense>");
    expect(write, "Write.tsx still reads explainer or empty copy").not.toMatch(/write\.(?:redWhat|greenWhat|empty)/);
    expect(sheets).toContain('export { WritingPrimer, WriteIntro } from "../screens/writingPrimer";');
    expect('const x = {t("write.redWhat")};', "planted entry copy").toMatch(/write\.(?:redWhat|greenWhat|empty)/);
  });
});
