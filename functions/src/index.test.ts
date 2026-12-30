import { expect, test } from "bun:test";
import exportsList from "../exports.json";

// R1 (LLD 5 sections 3.1 and 3.3, LLD 8 sections 3.1 and 4): the entry point exports every deployed callable;
// saveCard and editDeck ship in 10.4 and bring functions/exports.json to 17 names (14 callables plus three non-callables).
test("the package entry point loads and exports saveCard and editDeck", async () => {
  const mod = (await import("./index")) as Record<string, unknown>;
  expect(mod).toBeDefined();
  expect(typeof mod["saveCard"]).toBe("function");
  expect(typeof mod["editDeck"]).toBe("function");
  expect(exportsList).toHaveLength(17);
  expect(exportsList).toEqual(expect.arrayContaining(["saveCard", "editDeck"]));
});
