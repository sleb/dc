import { expect, test } from "bun:test";
import exportsList from "../exports.json";

// R1 (LLD 5 sections 3.1 and 3.3, LLD 8 sections 3.1, 3.2 and 4): the entry point exports every deployed callable;
// the three claim callables ship in 10.5 and bring functions/exports.json to 20 names (17 callables plus three
// non-callables).
test("the package entry point loads and exports the deck and claim callables", async () => {
  const mod = (await import("./index")) as Record<string, unknown>;
  expect(mod).toBeDefined();
  for (const name of ["saveCard", "editDeck", "startClaim", "previewClaim", "claimCards"]) {
    expect([name, typeof mod[name]]).toEqual([name, "function"]);
    expect(exportsList).toContain(name);
  }
  expect(exportsList).toHaveLength(20);
});
