import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { setReduceMotion } from "../lib/reduceMotion";
import { keys, safeLocal } from "../lib/storage";
import { useReducedMotion } from "./useReducedMotion";

// V6 (LLD 7 sections 6.1 and 9.1): reduced motion is the system media query OR the `dc.reduceMotion` setting, read in one place.
const realMatchMedia = window.matchMedia;
let media = false;
let listeners: Array<() => void> = [];
const stubMedia = () => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion") && media,
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: () => void) => (listeners = listeners.filter((l) => l !== fn)),
  })) as unknown as typeof window.matchMedia;
};
beforeEach(() => {
  media = false;
  listeners = [];
  localStorage.clear();
  stubMedia();
});
afterEach(() => {
  window.matchMedia = realMatchMedia;
  localStorage.clear();
});

describe("useReducedMotion (V6)", () => {
  for (const [mediaOn, setting, expected] of [[false, null, false], [true, null, true], [false, "on", true], [true, "on", true], [false, "off", false], [true, "off", true]] as const) {
    test(`media ${mediaOn} x setting ${String(setting)} is ${expected}`, () => {
      media = mediaOn;
      if (setting !== null) safeLocal.set(keys.reduceMotion, setting);
      expect(renderHook(() => useReducedMotion()).result.current).toBe(expected);
    });
  }

  test("it follows the media query and the setting while mounted", () => {
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    act(() => {
      media = true;
      for (const fn of listeners) fn();
    });
    expect(result.current).toBe(true);
    act(() => {
      media = false;
      for (const fn of listeners) fn();
    });
    expect(result.current).toBe(false);
    act(() => setReduceMotion(true));
    expect(result.current).toBe(true);
    act(() => setReduceMotion(false));
    expect(result.current).toBe(false);
  });

  test("setReduceMotion writes on or off to the given storage", () => {
    const stored: Record<string, string> = {};
    setReduceMotion(true, { set: (k, v) => void (stored[k] = v) });
    expect(stored).toEqual({ "dc.reduceMotion": "on" });
    setReduceMotion(false, { set: (k, v) => void (stored[k] = v) });
    expect(stored).toEqual({ "dc.reduceMotion": "off" });
  });

  test("a MediaQueryList with only addListener and removeListener still follows the query", () => {
    let added: Array<() => void> = [];
    window.matchMedia = ((query: string) => ({
      matches: media, media: query,
      addListener: (fn: () => void) => added.push(fn),
      removeListener: (fn: () => void) => (added = added.filter((l) => l !== fn)),
    })) as unknown as typeof window.matchMedia;
    const { result, unmount } = renderHook(() => useReducedMotion());
    expect(added.length).toBe(1);
    act(() => {
      media = true;
      for (const fn of added) fn();
    });
    expect(result.current).toBe(true);
    unmount();
    expect(added.length).toBe(0);
  });

  test("a missing matchMedia reads as no preference", () => {
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    expect(renderHook(() => useReducedMotion()).result.current).toBe(false);
  });

  test("it is the only source file that queries prefers-reduced-motion or reads the setting key", () => {
    const src = new URL("..", import.meta.url).pathname;
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const reads = (pattern: RegExp) => walk(src).filter((f) => pattern.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))).map((f) => f.slice(src.length));
    expect(reads(/\(prefers-reduced-motion/)).toEqual(["table/useReducedMotion.ts"]);
    expect(reads(/keys\.reduceMotion/).sort()).toEqual(["lib/reduceMotion.ts"]);
  });
});
