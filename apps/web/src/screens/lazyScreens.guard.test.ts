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
