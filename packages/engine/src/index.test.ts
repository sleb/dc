import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACK_IDS, getPack } from "./index";
import type { Pack, PackId } from "./index";

describe("V9 public entry point", () => {
  test("exports exactly the names that exist so far (LLD 1 section 2.1); the Projector's exports (LLD 2) and `exportPools` (M10) extend this list later", async () => {
    const names = Object.keys(await import("./index")).sort();
    expect(names).toEqual(["EngineInvariantError", "PACK_IDS", "PROJECTOR_REV", "REMINDER_INTERVAL_MS", "DRAFT_REGION_FIELDS", "VIEW_REGION_FIELDS", "draftRegion", "fanOut", "getPack", "projectFeed", "toRoundDoc", "actorRole", "activePlayers", "awards", "cardText", "cardsStillToWrite", "checkText", "decide", "docIdOf", "effectiveTarget", "expectedSubmitters", "handOf", "isDepartedStatus", "isPaused", "isSeatedStatus", "makeProjector", "makeRng", "ownSubmission", "pauseReason", "playabilityReport", "playability", "project", "revealList", "seated", "seatUid", "shownToTable", "submissionOwner", "submittedBy", "viewerFor", "viewersOf", "votesFor", "waitingOn"].sort());
  });

  test("the pack interface is exported: getPack, PACK_IDS and the Pack/PackId types (#134)", () => {
    const id: PackId = "family";
    const pack: Pack = getPack(id);
    expect(PACK_IDS).toEqual(["family", "adult"]);
    expect(pack.id).toBe(id);
    expect(pack.red.length).toBeGreaterThan(0);
  });

  test("the pack's raw data arrays are internal, not exported from the entry (#134)", async () => {
    const names = Object.keys(await import("./index"));
    for (const hidden of ["FAMILY_RED", "FAMILY_GREEN", "ADULT_RED", "ADULT_GREEN", "PACKS", "PACK_VERSION"]) expect(names).not.toContain(hidden);
  });

  test("the Projector's internal seams are not exported: fanOutWith, assertViewDoc, sameContent, utf8Length (#29)", async () => {
    const names = Object.keys(await import("./index"));
    for (const hidden of ["fanOutWith", "assertViewDoc", "sameContent", "utf8Length"]) expect(names).not.toContain(hidden);
  });

  test("decide is the public pipeline over the real registry: an unregistered command is INVALID_ARGUMENT", async () => {
    const { decide } = await import("./index");
    const r = decide(null, { type: "__nope__" } as never, { now: 0, rng: (await import("./rng")).makeRng("s"), mintId: () => "c_0000000000", actor: { kind: "system" }, drafts: {} });
    expect(r).toStrictEqual({ ok: false, error: { code: "INVALID_ARGUMENT" } });
  });

  test("the package depends only on @dc/contracts, and src imports only relative paths or @dc/contracts (P5)", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies)).toEqual(["@dc/contracts"]);
    const bad: string[] = [];
    for (const file of new Glob("**/*.ts").scanSync(import.meta.dir)) {
      if (file.endsWith(".test.ts")) continue;
      const text = readFileSync(join(import.meta.dir, file), "utf8");
      for (const m of text.matchAll(/from\s+"([^"]+)"/g)) {
        const spec = m[1] ?? "";
        if (!spec.startsWith(".") && spec !== "@dc/contracts") bad.push(`${file}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
