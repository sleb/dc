import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// HT8a (#161, LLD 7 section 7.1a): the 6.6 skip handler listens at the scene root for pointerdown and keydown, so nothing in the
// table, the hand, the Submitted screen or a card may stop or swallow those events. A source-read guard with a planted negative control.
const WEB = new URL("..", import.meta.url).pathname;
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
export const swallows = (text: string): boolean => /\b(preventDefault|stopPropagation|stopImmediatePropagation)\b/.test(strip(text));
const files = () => [
  ...readdirSync(join(WEB, "table")).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f)).map((f) => join("table", f)),
  // 6.6 (#163): the skip handler and the stage never swallow an event either.
  ...readdirSync(join(WEB, "motion")).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => join("motion", f)),
  "screens/Hand.tsx", "screens/Submitted.tsx", "ui/Card.tsx",
];

describe("skip invariants (HT8a)", () => {
  test("negative control: a planted preventDefault is caught, a comment is not", () => {
    expect(swallows("onPointerDown={(e) => e.preventDefault()}")).toBe(true);
    expect(swallows("e.stopPropagation();")).toBe(true);
    expect(swallows("// never call preventDefault here")).toBe(false);
  });

  test("the guard has sources to read", () => {
    expect(files()).toEqual(expect.arrayContaining([join("motion", "useMotion.ts"), join("table", "Seat.tsx"), join("table", "TableScene.tsx"), join("table", "ResultScene.tsx"), "screens/Hand.tsx", "ui/Card.tsx"]));
  });

  test("none of them calls preventDefault or stopPropagation", () => {
    for (const f of files()) expect({ f, swallows: swallows(readFileSync(join(WEB, f), "utf8")) }).toEqual({ f, swallows: false });
  });
});
