import { describe, expect, test } from "bun:test";
import type { CallRequest, CallResponse } from "../firebase/callable";
import { CallError } from "../firebase/callable";
import { fakeGameDeps, flush } from "../../test/fakes/fakeGameDeps";
import { G, SECRET } from "../../test/fakes/fakeServices";
import { t } from "../i18n/t";
import { deleteGame, reissueLink, type HostDeps } from "./host";

type DeleteResponse = CallResponse<"deleteGame">;
type ReissueResponse = CallResponse<"reissueRejoinLink">;

function harness(over: Partial<HostDeps> = {}) {
  const f = fakeGameDeps();
  const deletes: CallRequest<"deleteGame">[] = [];
  const reissues: CallRequest<"reissueRejoinLink">[] = [];
  const deps: HostDeps = {
    ...f.deps,
    uuid: () => "key-1",
    deleteGame: async (req) => (deletes.push(req), { ok: true, deleting: true, sv: 1 } satisfies DeleteResponse),
    reissueRejoinLink: async (req) => (reissues.push(req), { ok: true, rejoinUrl: `https://dc.test/g/${G}#k=${SECRET}`, sv: 1 } satisfies ReissueResponse),
    ...over,
  };
  return { f, deps, deletes, reissues };
}

// C2/H7 (LLD 3 section 6.4, LLD 5 table, API15): delete is one key for every retry and NOT_FOUND is success.
describe("commands/host deleteGame", () => {
  test("C2 one idempotency key, reused across a transient retry; NOT_FOUND is applied", async () => {
    let calls = 0;
    const h = harness({
      deleteGame: async (req) => {
        h.deletes.push(req);
        if (calls++ === 0) throw new CallError("functions/unavailable");
        return { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };
      },
    });
    const cmd = deleteGame(G, h.deps);
    await flush();
    await h.f.advance(1000);
    expect(await cmd.promise).toEqual({ kind: "applied" });
    expect(h.deletes.map((r) => [r.gameId, r.idempotencyKey])).toEqual([[G, "key-1"], [G, "key-1"]]);
  });

  test("C2 another rejection is definitive, never retried, and carries its copy", async () => {
    const h = harness();
    let calls = 0;
    h.deps.deleteGame = async () => (calls++, { ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: 1 });
    const outcome = await deleteGame(G, h.deps).promise;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") expect(t(outcome.message.key)).toBe("You can't do that in this game.");
    expect(calls).toBe(1);
  });
});

// C2/H4 (LLD 4 section 6.1, LLD 7 section 7.4): reissue is one-shot; a NOT_FOUND names the player, not a card.
describe("commands/host reissueRejoinLink", () => {
  test("C2 one call, one playerId, the returned URL, and no automatic retry", async () => {
    const h = harness();
    expect(await reissueLink(G, "p_aaaaaaab", h.deps)).toEqual({ kind: "applied", rejoinUrl: `https://dc.test/g/${G}#k=${SECRET}` });
    expect(h.reissues).toEqual([{ gameId: G, playerId: "p_aaaaaaab" }]);
    const broken = harness();
    let calls = 0;
    broken.deps.reissueRejoinLink = async () => { calls++; throw new CallError("functions/unavailable"); };
    const outcome = await reissueLink(G, "p_aaaaaaab", broken.deps);
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") expect(t(outcome.message.key)).toBe("Couldn't confirm. Reissue again.");
    expect(calls).toBe(1);
  });

  test("C2 a NOT_FOUND is the player copy, never the card copy", async () => {
    const h = harness({ reissueRejoinLink: async () => ({ ok: false, reason: "NOT_FOUND", version: 0, sv: 1 }) });
    const outcome = await reissueLink(G, "p_aaaaaaab", h.deps);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") expect(t(outcome.message.key)).toBe("That player is no longer in the game.");
  });
});
