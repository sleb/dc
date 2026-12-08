import { describe, expect, test } from "bun:test";
import type { Settings } from "../src/index";
import { SettingsPatchSchema, SettingsSchema } from "../src/index";

const ok = (v: unknown) => SettingsPatchSchema.safeParse(v).success;
const variants = { pitch: true, writeIn: false, redraw: false, peoplesChoice: false };
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>(): void => undefined;
assertType<Equal<Settings["pack"], "family" | "adult">>();

const full: Settings = {
  pack: "family",
  targetOverride: null,
  profanity: "on",
  variants: { pitch: false, writeIn: false, redraw: false, peoplesChoice: false },
  spectators: { enabled: false, vote: false },
  writeCountsOverride: null,
};

describe("C9 settings patch", () => {
  test("C1 Settings has a required pack enum: family and adult pass, an unknown id and a missing key fail", () => {
    expect(SettingsSchema.safeParse(full).success).toBe(true);
    for (const pack of ["family", "adult"]) expect(SettingsSchema.safeParse({ ...full, pack }).success).toBe(true);
    expect(SettingsSchema.safeParse({ ...full, pack: "teen" }).success).toBe(false);
    expect(SettingsSchema.safeParse({ ...full, pack: "FAMILY" }).success).toBe(false);
    const { pack: _pack, ...missing } = full;
    expect(SettingsSchema.safeParse(missing).success).toBe(false);
  });
  test("C2 pack is optional in a patch, an unknown id fails, an unknown key is stripped", () => {
    expect(ok({ pack: "family" })).toBe(true);
    expect(ok({ pack: "adult" })).toBe(true);
    expect(ok({ pack: "teen" })).toBe(false);
    expect(SettingsPatchSchema.parse({ pack: "adult", extra: 1 })).toEqual({ pack: "adult" });
    expect(ok({ pack: "adult", variants })).toBe(true);
  });
  test("targetOverride is 2..10 or null", () => {
    expect(ok({ targetOverride: 2 })).toBe(true);
    expect(ok({ targetOverride: 10 })).toBe(true);
    expect(ok({ targetOverride: null })).toBe(true);
    expect(ok({ targetOverride: 1 })).toBe(false);
    expect(ok({ targetOverride: 11 })).toBe(false);
    expect(ok({ targetOverride: 2.5 })).toBe(false);
  });
  test("profanity is on or off", () => {
    expect(ok({ profanity: "on" })).toBe(true);
    expect(ok({ profanity: "off" })).toBe(true);
    expect(ok({ profanity: "maybe" })).toBe(false);
  });
  test("variants and spectators must be complete objects", () => {
    expect(ok({ variants })).toBe(true);
    expect(ok({ variants: { pitch: true } })).toBe(false);
    expect(ok({ spectators: { enabled: true, vote: false } })).toBe(true);
    expect(ok({ spectators: { enabled: true } })).toBe(false);
  });
  test("writeCountsOverride ranges 0..10 or null", () => {
    expect(ok({ writeCountsOverride: { red: 0, green: 10 } })).toBe(true);
    expect(ok({ writeCountsOverride: null })).toBe(true);
    expect(ok({ writeCountsOverride: { red: 11, green: 0 } })).toBe(false);
    expect(ok({ writeCountsOverride: { red: 0, green: -1 } })).toBe(false);
    expect(ok({ writeCountsOverride: { red: 1 } })).toBe(false);
  });
  test("empty patch parses; every key is optional", () => {
    expect(ok({})).toBe(true);
  });
});

describe("Settings type", () => {
  test("requires every key, with no undefined", () => {
    // @ts-expect-error missing keys and undefined values are compile errors
    const bad: Settings = { targetOverride: undefined };
    expect(bad).toBeDefined();
  });
});
