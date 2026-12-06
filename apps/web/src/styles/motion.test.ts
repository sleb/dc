import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A2 (WC12, LLD 7 section 9.1): every animation and transition utility is behind `motion-safe:`, so reduced motion
// removes motion without hiding any state. A static source rule: the next component that adds one is caught.
const SRC = new URL("..", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return entry.name.endsWith(".tsx") || entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("motion-safe (A2, LLD 7 section 9.1)", () => {
  test("no animate- or transition- utility lacks the motion-safe: prefix", () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      // Only quoted class strings: prose in a comment is not a utility.
      for (const literal of text.matchAll(/(["'`])([^"'`]*)\1/g)) {
        for (const utility of literal[2]!.split(/\s+/)) {
          if (!/^(?:[\w-]+:)*(?:animate-[\w-]+|transition(?:-[\w-]+)?)$/.test(utility)) continue;
          if (!utility.startsWith("motion-safe:")) offenders.push(`${file}: ${utility}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
