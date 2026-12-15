import { describe, expect, test } from "bun:test";
import { ViewDocLooseSchema } from "@dc/contracts";
import { FIXTURE_NAMES, parsed, raw, variant } from "../../test/fixtures";
import { applyCommandResult, applyViewDoc, connState, initialGameState, type GameState } from "./viewReducer";

const NAME = "judging__player-submitter";
const from = (...docs: ReturnType<typeof parsed>[]): GameState => docs.reduce((s, d) => applyViewDoc(s, d, "server"), initialGameState);
const at = (version: number, viewsRev: number) => variant(NAME, { version, viewsRev });
const pair = (s: GameState) => [s.view?.version, s.viewsRev];

describe("game/viewReducer (LLD 7 section 4.2, WC1)", () => {
  test("T1 every view fixture applies from the empty state; only server or poll confirms", () => {
    for (const name of FIXTURE_NAMES) {
      for (const src of ["cache", "server", "poll"] as const) {
        const s = applyViewDoc(initialGameState, parsed(name), src);
        expect({ name, view: s.view, confirmed: s.confirmed }).toEqual({ name, view: parsed(name).view, confirmed: src !== "cache" });
      }
    }
    expect(applyViewDoc(from(at(9, 1)), at(10, 1), "cache").confirmed).toBe(true); // monotonic
  });

  test("T2 a lower (version, viewsRev) is discarded and an equal one accepted", () => {
    const s = from(at(9, 2));
    expect(applyViewDoc(s, at(8, 5), "server")).toBe(s);
    expect(applyViewDoc(s, at(9, 1), "server")).toBe(s);
    expect(pair(applyViewDoc(applyViewDoc(initialGameState, at(9, 2), "cache"), at(9, 2), "server"))).toEqual([9, 2]);
    expect(applyViewDoc(applyViewDoc(initialGameState, at(9, 2), "cache"), at(9, 2), "server").confirmed).toBe(true);
  });

  test("T2 a rebuild (same version, higher viewsRev) wins, and a later cached lower one is discarded", () => {
    const s = from(at(9, 1), at(9, 3));
    expect(pair(s)).toEqual([9, 3]);
    expect(applyViewDoc(s, at(9, 2), "cache")).toBe(s);
    expect(pair(from(at(9, 3), at(10, 1)))).toEqual([10, 1]);
  });

  test("T3 draftSeq never decreases and applies even on a stale view region (WC9)", () => {
    // Pin the rev too: `variant` otherwise inherits the fixture's current viewsRev, so a rev bump would silently turn the "stale" doc into a newer one.
    const draft = (version: number, draftSeq: number, card: string) => variant(NAME, { version, viewsRev: 1, draftSeq, draft: { red: [card], green: [] } });
    const s = from(draft(9, 2, "two"));
    expect(s.draftRegion).toEqual({ seq: 2, draft: { red: ["two"], green: [] } });
    expect(from(draft(9, 2, "two"), draft(10, 1, "one")).draftRegion.seq).toBe(2);
    const stale = applyViewDoc(s, draft(8, 3, "three"), "server");
    expect(pair(stale)).toEqual([9, 1]);
    expect(stale.draftRegion).toEqual({ seq: 3, draft: { red: ["three"], green: [] } });
    expect(from(draft(9, 2, "two"), at(10, 1)).draftRegion.seq).toBe(2); // a view-only write keeps it
  });

  test("T4 a command result is ordered by view.version only and leaves viewsRev and the draft alone", () => {
    const s = from(variant(NAME, { version: 9, viewsRev: 4, draftSeq: 2, draft: { red: [], green: [] } }));
    const view = (version: number) => at(version, 1).view!;
    // A replay: the response's `version` is lower than its view's, and the view still applies.
    const next = applyCommandResult(s, { view: view(10), version: 3 });
    expect(next.view?.version).toBe(10);
    expect([next.viewsRev, next.draftRegion, next.confirmed]).toEqual([4, s.draftRegion, true]);
    expect(applyCommandResult(s, { view: view(8), version: 99 })).toBe(s);
    expect(applyCommandResult(s, { view: view(9), version: 9 }).view).toEqual(view(9));
    expect(applyCommandResult(initialGameState, { view: view(1), version: 1 }).confirmed).toBe(true);
  });

  test("T5 view: null means spectating is unavailable, until a non-cached view returns", () => {
    const off = { ...parsed("lobby__spectator"), view: null };
    const s = applyViewDoc(from(parsed("lobby__spectator")), off, "server");
    expect(s.spectatorUnavailable).toBe(true);
    expect(s.view).not.toBeNull();
    expect(applyViewDoc(s, parsed("lobby__spectator"), "cache").spectatorUnavailable).toBe(true);
    expect(applyViewDoc(s, parsed("lobby__spectator"), "server").spectatorUnavailable).toBe(false);
  });

  test("#167 a pre-rev-7 doc without players[].talk reads null, a higher viewsRev wins at the same version and an older one is discarded", () => {
    const old = raw(NAME) as { view?: { players?: Record<string, unknown>[] } } & Record<string, unknown>;
    if (old.view?.players === undefined) throw new Error("fixture has no players");
    for (const p of old.view.players) delete p["talk"];
    const parsedOld = ViewDocLooseSchema.parse(old);
    if (parsedOld.view?.kind !== "live") throw new Error("not a live fixture");
    expect(parsedOld.view.players[0]!.talk).toBeNull();
    // schema 1 docs still parse: a rev-7 talk field is additive and no hard block happens
    expect(ViewDocLooseSchema.safeParse(parsed(NAME)).success).toBe(true);
    const atRev = (viewsRev: number) => variant(NAME, { version: 12, viewsRev });
    const rebuilt = from(atRev(7), atRev(8));
    expect(pair(rebuilt)).toEqual([12, 8]);
    expect(applyViewDoc(rebuilt, atRev(7), "server")).toBe(rebuilt);
    expect(applyViewDoc(rebuilt, atRev(6), "cache")).toBe(rebuilt);
    expect(pair(from(atRev(9), atRev(7)))).toEqual([12, 9]);
    expect(pair(applyViewDoc(from(atRev(8)), atRev(7), "server"))).toEqual([12, 8]);
    expect(pair(applyViewDoc(from(atRev(7)), atRev(8), "server"))).toEqual([12, 8]);
  });

  test("T9/T11 connection: connecting until the first view, then offline, reconnecting, saved, live", () => {
    const ok = { online: true, confirmFailed: false, errored: false, hasView: true, fromCache: false };
    expect(connState(ok)).toBe("live");
    expect(connState({ ...ok, fromCache: true })).toBe("saved");
    expect(connState({ ...ok, hasView: false })).toBe("connecting");
    expect(connState({ online: false, confirmFailed: true, errored: true, hasView: false, fromCache: false })).toBe("connecting"); // no chip before a view
    expect(connState({ ...ok, errored: true, fromCache: true })).toBe("reconnecting");
    expect(connState({ ...ok, errored: true, confirmFailed: true })).toBe("offline");
    expect(connState({ ...ok, online: false, errored: true })).toBe("offline");
  });
});
