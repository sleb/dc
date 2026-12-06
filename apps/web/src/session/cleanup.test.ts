import { describe, expect, test } from "bun:test";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { keys } from "../lib/storage";
import { cleanupGame, type CleanupDeps } from "./cleanup";

// C1 (WC15, LLD 7 sections 6.1 and 10.2): leave, removal and Gone clear the game-local keys, the seat secret, the registry
// entry and the game app's cache, in that order, and one failing step never stops the next.
const G = "AbCdEfGhIjKlMnOpQrSt";

function harness(over: Partial<CleanupDeps> = {}) {
  const local = memoryStorage();
  const session = memoryStorage();
  local.set(keys.draft(G), "d");
  local.set(keys.votes(G), "v");
  local.set(keys.draft("other"), "keep");
  session.set(`dc.sel.${G}.2`, "s");
  session.set(`dc.intent.${G}.host`, "i");
  session.set("dc.intent.other.host", "keep");
  const steps: string[] = [];
  let seat: { secret: string } | undefined = { secret: "old" };
  const deps: CleanupDeps = {
    local,
    session,
    deleteSeat: async () => { steps.push("seat"); seat = undefined; },
    forgetSeat: async (_id, secret) => { steps.push("forget"); if (seat?.secret === secret) seat = undefined; },
    deleteGame: async () => void steps.push("record"),
    signOut: async () => void steps.push("signout"),
    clearCache: async () => void steps.push("cache"),
    ...over,
  };
  return { local, session, steps, deps, seat: () => seat };
}

describe("session/cleanup (WC15)", () => {
  test("C1 clears the keys, then the seat, the registry entry, the app's Auth user and the cache; another game survives", async () => {
    const h = harness();
    await cleanupGame(G, h.deps);
    expect(h.steps).toEqual(["seat", "record", "signout", "cache"]);
    expect(h.local.keys()).toEqual(["dc.draft.other"]);
    expect(h.session.keys()).toEqual(["dc.intent.other.host"]);
  });

  test("C1 a failing registry or cache step does not leave the local keys behind or skip the rest", async () => {
    const h = harness({
      deleteSeat: async () => {
        throw new Error("idb");
      },
      signOut: async () => {
        throw new Error("auth");
      },
      clearCache: async () => {
        throw new Error("db");
      },
    });
    await cleanupGame(G, h.deps);
    expect(h.steps).toEqual(["record"]); // the failing steps were attempted and swallowed
    expect(h.local.keys()).toEqual(["dc.draft.other"]);
    expect(h.session.keys()).toEqual(["dc.intent.other.host"]);
  });

  test("C1 a revoked stale tab forgets only its own secret and leaves the shared app and record alone", async () => {
    const h = harness();
    // Another tab already stored the reissued secret; this tab still holds the old one.
    h.deps.forgetSeat = async (_id, secret) => { h.steps.push("forget"); if (secret === "new") throw new Error("must not forget the new secret"); };
    await cleanupGame(G, h.deps, { revoked: true, secret: "old" });
    expect(h.steps).toEqual(["forget"]);
    expect(h.local.keys()).toEqual(["dc.draft.other"]);
    expect(h.session.keys()).toEqual(["dc.intent.other.host"]);
  });
});
