import { describe, expect, test } from "bun:test";
import * as prompts from "./prompts";
import { RED_PROMPTS, pickPrompts } from "./prompts";

// P8 (LLD 7 sections 6.3 and 11.1): a pack game writes red only, so the examples are red-only.
describe("writing prompts", () => {
  test("the prompt set is red-only: no green export", () => {
    expect(Object.keys(prompts)).not.toContain("GREEN_PROMPTS");
    expect(Object.keys(prompts)).not.toContain("PromptColour");
  });

  test("pickPrompts picks three distinct red prompts with the injected randomness", () => {
    const picks = pickPrompts(() => 0);
    expect(picks).toHaveLength(3);
    expect(picks).toEqual([RED_PROMPTS[0], RED_PROMPTS[1], RED_PROMPTS[2]]);
    expect(new Set(picks).size).toBe(3);
    for (const text of picks) expect((RED_PROMPTS as readonly string[]).includes(text)).toBe(true);
  });

  test("a picker at the top of the pool still yields three distinct prompts", () => {
    const picks = pickPrompts(() => 0.999999);
    expect(picks).toHaveLength(3);
    expect(new Set(picks).size).toBe(3);
  });
});
