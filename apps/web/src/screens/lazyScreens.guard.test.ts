import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// LLD 7 section 10.1: the rare and late-mounted screens ride the lazy Sheets chunk, so the entry stays under its cap. A static
// import of one of them from the game route would put it back in the entry.
const game = readFileSync(new URL("./Game.tsx", import.meta.url), "utf8");
const MOVED = ["Over", "Gone", "Departed", "Board", "SitOut", "Paused", "JudgeWait", "JudgingWait", "NeedsLink", "DepartureNotice", "CommandNotice"];

describe("lazy game screens (#219 entry budget)", () => {
  test("Game.tsx imports none of the moved screens statically, and loads each from the Sheets chunk", () => {
    for (const name of MOVED) {
      expect(game, `${name} statically imported`).not.toMatch(new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from "\\./`, "m"));
      expect(game, `${name} lazy`).toContain(`const ${name} = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.${name} })));`);
    }
  });
  test("negative control: a static import would be caught", () => {
    expect('import { Over } from "./Over";').toMatch(new RegExp(`^import \\{[^}]*\\bOver\\b[^}]*\\} from "\\./`, "m"));
  });
});
