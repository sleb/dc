import { beforeEach, describe, expect, test } from "bun:test";
import type { RedeemResult } from "./redeem";
import type { Facts } from "./resolve";
import { answerSwitch, askSwitch, blockApp, markDeparted, markGone, markNeedsLink, markSeated, resetSessions, restartableSessions, sessionStore, startSession, type SessionDeps, type SessionState } from "./sessionStore";

const G = "AbCdEfGhIjKlMnOpQrSt";
const noFacts: Facts = { gameUserUid: null, gameUserAnonymous: false, hostSignedIn: false, registryRole: null, storedSecret: null, hostViewDocExists: async () => false };

function rig(over: { facts?: Partial<Facts>; redeem?: RedeemResult; pending?: { gameId: string; secret: string } | null } = {}) {
  const calls = { facts: 0, redeem: [] as unknown[][] };
  const deps: SessionDeps = {
    getPending: () => over.pending ?? null,
    facts: async () => (calls.facts++, { ...noFacts, ...over.facts }),
    redeem: async (...args) => (calls.redeem.push(args), over.redeem ?? { kind: "seat", playerId: "p_abcdefgh" }),
  };
  return { deps, calls };
}
const state = () => sessionStore.get().sessions[G];
beforeEach(resetSessions);

describe("session/sessionStore", () => {
  test("T7 recover: rejoin ok gives a seat on the game app", async () => {
    const r = rig({ facts: { registryRole: "seat", storedSecret: "s" } });
    await startSession(G, r.deps);
    expect(state()).toEqual({ status: "live", kind: "seat", gameId: G, appName: `game-${G}`, playerId: "p_abcdefgh" });
    expect(r.calls.redeem).toEqual([[G, "s", false]]);
  });

  test("T7 recover NOT_FOUND, and a remembered seat with no secret, give needsLink", async () => {
    await startSession(G, rig({ facts: { registryRole: "seat", storedSecret: "s" }, redeem: { kind: "notFound" } }).deps);
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "notFound" });
    resetSessions();
    await startSession(G, rig({ facts: { registryRole: "seat" } }).deps);
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "missing" });
  });

  test("T7 startSession is idempotent per gameId (StrictMode double effect)", async () => {
    const r = rig({ facts: { registryRole: "seat", storedSecret: "s" } });
    await Promise.all([startSession(G, r.deps), startSession(G, r.deps)]);
    await startSession(G, r.deps);
    expect(r.calls.facts).toBe(1);
    expect(r.calls.redeem).toHaveLength(1);
  });

  test("a pending #k= for this game redeems from the link; rate limiting is carried to needsLink", async () => {
    const r = rig({ pending: { gameId: G, secret: "k" }, redeem: { kind: "rateLimited", retryAfterSec: 30 } });
    const done = startSession(G, r.deps);
    expect(state()).toEqual({ status: "redeeming" });
    await done;
    expect(r.calls.redeem).toEqual([[G, "k", true]]);
    expect(r.calls.facts).toBe(0);
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "rateLimited", retryAfterSec: 30 });
  });

  test("a pending fragment for another game is not redeemed here", async () => {
    const r = rig({ pending: { gameId: "ZZZZZZZZZZZZZZZZZZZZ", secret: "k" } });
    await startSession(G, r.deps);
    expect(r.calls.redeem).toEqual([]);
    expect(state()).toEqual({ status: "invite", gameId: G });
  });

  test("host and spectator resolve onto the right Firebase app", async () => {
    await startSession(G, rig({ facts: { hostSignedIn: true, registryRole: "host" } }).deps);
    expect(state()).toMatchObject({ status: "live", kind: "host", appName: "[DEFAULT]" });
    resetSessions();
    await startSession(G, rig({ facts: { gameUserUid: "a", gameUserAnonymous: true } }).deps);
    expect(state()).toMatchObject({ status: "live", kind: "spectator", appName: `game-${G}` });
  });

  test("blockApp and markNeedsLink are the single entries for hard blocks and revocation", () => {
    blockApp("outdated");
    expect(sessionStore.get().blocked).toBe("outdated");
    markNeedsLink(G, "revoked");
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "revoked" });
  });

  test("a blocked redeem raises the app-wide block", async () => {
    await startSession(G, rig({ pending: { gameId: G, secret: "k" }, redeem: { kind: "blocked", reason: "outdated" } }).deps);
    expect(sessionStore.get().blocked).toBe("outdated");
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "failed" });
  });

  test("a rejected facts() ends in a failed state, not resolving, and a later start tries again", async () => {
    const broken = rig().deps;
    broken.facts = async () => Promise.reject(new Error("indexedDB blocked"));
    await startSession(G, broken);
    expect(state()).toEqual({ status: "needsLink", gameId: G, reason: "failed" });
    await startSession(G, rig().deps);
    expect(state()).toEqual({ status: "invite", gameId: G });
  });

  test("T7 gone and departed are statuses that a later needsLink cannot override, and a start keeps them", async () => {
    markGone(G);
    expect(state()).toEqual({ status: "gone", gameId: G });
    markNeedsLink(G, "revoked");
    await startSession(G, rig().deps);
    expect(state()?.status).toBe("gone");
    resetSessions();
    markDeparted(G, "removed");
    markNeedsLink(G, "revoked");
    expect(state()).toEqual({ status: "departed", gameId: G, reason: "removed" });
  });
});

test("a join makes the game's session a live seat, replacing whatever it was", async () => {
  await startSession(G, rig().deps);
  expect(state()).toEqual({ status: "invite", gameId: G });
  markSeated(G, "p_abcdefgh");
  expect(state()).toEqual({ status: "live", kind: "seat", gameId: G, appName: `game-${G}`, playerId: "p_abcdefgh" });
  await startSession(G, rig().deps); // the Game route mounting afterwards resolves nothing again
  expect(state()?.status).toBe("live");
});

test("only sessions a host sign-in can change are restarted, never final or live ones", () => {
  const sessions: Record<string, SessionState> = {
    a: { status: "needsLink", gameId: "a", reason: "missing" },
    b: { status: "invite", gameId: "b" },
    c: { status: "gone", gameId: "c" },
    d: { status: "departed", gameId: "d", reason: "left" },
    e: { status: "live", kind: "seat", gameId: "e", appName: "game-e" },
    f: { status: "resolving" },
    g: { status: "redeeming" },
    h: { status: "confirmSwitch", gameId: "h", name: null },
  };
  expect(restartableSessions(sessions)).toEqual(["a", "b"]);
});

test("T4 askSwitch shows the question and resolves with the answer; one answer only", async () => {
  const asked = askSwitch(G, "Ann");
  expect(state()).toEqual({ status: "confirmSwitch", gameId: G, name: "Ann" });
  answerSwitch(G, false);
  answerSwitch(G, true);
  expect(await asked).toBe(false);
  expect(state()).toEqual({ status: "redeeming" });
});
