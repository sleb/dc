import { beforeEach, describe, expect, test } from "bun:test";
import type { CallRequest, CallResponse } from "../firebase/callable";
import { CallError } from "../firebase/callable";
import { fakeGameDeps, flush } from "../../test/fakes/fakeGameDeps";
import { G, SECRET } from "../../test/fakes/fakeServices";
import { h as lazyCopy } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { deleteGame, reissueLink, type HostDeps } from "./host";

type DeleteResponse = CallResponse<"deleteGame">;
type ReissueResponse = CallResponse<"reissueRejoinLink">;
const blocked = () => sessionStore.get().blocked;
beforeEach(resetSessions);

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

  test("C2 CLIENT_OUTDATED raises the hard block from both the thrown and the response arms", async () => {
    const thrown = harness();
    thrown.deps.deleteGame = async () => { throw new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }); };
    const a = await deleteGame(G, thrown.deps).promise;
    expect([a.kind, blocked()]).toEqual(["failed", "outdated"]);
    resetSessions();
    const body = harness({ deleteGame: async () => ({ ok: false, reason: "CLIENT_OUTDATED", version: 0, sv: 1 }) });
    const b = await deleteGame(G, body.deps).promise;
    expect([b.kind, blocked()]).toEqual(["failed", "outdated"]);
  });

  test("C2 after the backoffs the delete parks in still_trying with the same key, and kick sends it again", async () => {
    const h = harness();
    h.deps.deleteGame = async (req) => { h.deletes.push(req); throw new CallError("functions/unavailable") };
    const phases: string[] = [];
    const cmd = deleteGame(G, h.deps, (p) => phases.push(p));
    await h.f.advance(120_000);
    expect([h.deletes.length, phases.at(-1)]).toEqual([6, "still_trying"]);
    cmd.kick();
    await flush();
    expect(h.deletes).toHaveLength(7);
    expect(h.deletes.every((r) => r.idempotencyKey === "key-1")).toBe(true);
    cmd.cancel();
  });

  test("C2 a RATE_LIMITED rejection carries the seconds and the server's window", async () => {
    const h = harness({ deleteGame: async () => ({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 5000, sv: 1 }) });
    const outcome = await deleteGame(G, h.deps).promise;
    expect(outcome).toMatchObject({ kind: "rejected", reason: "RATE_LIMITED", retryAfterMs: 5000, message: { params: { seconds: 5 } } });
    if (outcome.kind === "rejected") expect(t(outcome.message.key, outcome.message.params)).toBe("Too many tries. Wait 5 seconds and try again.");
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
    if (outcome.kind === "failed") expect(outcome.message.key === "host.reissueRetry" ? lazyCopy("host.reissueRetry") : t(outcome.message.key)).toBe("Couldn't confirm. Reissue again.");
    expect(calls).toBe(1);
  });

  test("C2 a NOT_FOUND is the player copy, never the card copy", async () => {
    const h = harness({ reissueRejoinLink: async () => ({ ok: false, reason: "NOT_FOUND", version: 0, sv: 1 }) });
    const outcome = await reissueLink(G, "p_aaaaaaab", h.deps);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") expect(t(outcome.message.key)).toBe("That player is no longer in the game.");
  });

  test("C2 definitive thrown failures use their own copy; CLIENT_OUTDATED blocks; only an unknown outcome retries", async () => {
    const cases = [
      [new CallError("functions/unauthenticated"), "command.signIn", null],
      [new CallError("functions/invalid-argument"), "command.bug", null],
      [new CallError("functions/resource-exhausted"), "command.limit", null],
      [new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }), "blocked.outdated.title", "outdated"],
      [new CallError("functions/unavailable"), "host.reissueRetry", null],
    ] as const;
    for (const [error, key, block] of cases) {
      resetSessions();
      const h = harness({ reissueRejoinLink: async () => { throw error; } });
      const outcome = await reissueLink(G, "p_aaaaaaab", h.deps);
      expect([outcome.kind, outcome.kind === "failed" ? outcome.message.key : null, blocked()]).toEqual(["failed", key, block]);
    }
    const body = harness({ reissueRejoinLink: async () => ({ ok: false, reason: "CLIENT_OUTDATED", version: 0, sv: 1 }) });
    const outcome = await reissueLink(G, "p_aaaaaaab", body.deps);
    expect([outcome.kind, blocked()]).toEqual(["failed", "outdated"]);
  });

  test("C2 a RATE_LIMITED reissue carries the seconds and the server's window", async () => {
    const h = harness({ reissueRejoinLink: async () => ({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 9000, sv: 1 }) });
    const outcome = await reissueLink(G, "p_aaaaaaab", h.deps);
    expect(outcome).toMatchObject({ kind: "rejected", reason: "RATE_LIMITED", retryAfterMs: 9000, message: { params: { seconds: 9 } } });
    if (outcome.kind === "rejected") expect(t(outcome.message.key, outcome.message.params)).toBe("Too many tries. Wait 9 seconds and try again.");
  });
});
