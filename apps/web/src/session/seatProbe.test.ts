import { beforeEach, describe, expect, test } from "bun:test";
import { classifyAuthError, onNotAuthorized, probeSeat, watchSeat, type ProbeDeps } from "./seatProbe";
import { resetSessions, sessionStore } from "./sessionStore";

const G = "AbCdEfGhIjKlMnOpQrSt";
const APP = `game-${G}`;
beforeEach(resetSessions);

function rig(failWith?: string) {
  const handlers = { visible: [] as (() => void)[], online: [] as (() => void)[] };
  const refreshed: string[] = [];
  const deps: ProbeDeps = {
    forceRefresh: async (app) => {
      refreshed.push(app);
      if (failWith) throw Object.assign(new Error(failWith), { code: failWith });
      return "token";
    },
    onVisible: (cb) => (handlers.visible.push(cb), () => void handlers.visible.splice(0)),
    onOnline: (cb) => (handlers.online.push(cb), () => void handlers.online.splice(0)),
  };
  return { deps, handlers, refreshed };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const needsLink = () => sessionStore.get().sessions[G];

describe("session/seatProbe (LLD 7 section 3.3)", () => {
  test("T13 classifyAuthError: the four token codes are revoked, a network error is transient", () => {
    for (const c of ["auth/user-token-expired", "auth/user-disabled", "auth/user-not-found", "auth/invalid-user-token"]) expect(classifyAuthError(c)).toBe("revoked");
    expect(classifyAuthError("auth/network-request-failed")).toBe("transient");
    expect(classifyAuthError("auth/something-new")).toBe("transient");
  });

  test("T14 probeSeat forces a refresh and classifies live, revoked and transient", async () => {
    expect(await probeSeat(APP, rig().deps)).toBe("live");
    expect(await probeSeat(APP, rig("auth/user-token-expired").deps)).toBe("revoked");
    expect(await probeSeat(APP, rig("auth/network-request-failed").deps)).toBe("transient");
  });

  test("T14 watchSeat probes on start, visible and online, with no onIdTokenChanged involved; a rejection goes to needsLink", async () => {
    const r = rig("auth/user-token-expired");
    const stop = watchSeat(G, APP, r.deps);
    await flush();
    expect(r.refreshed).toEqual([APP]);
    expect(needsLink()).toEqual({ status: "needsLink", gameId: G, reason: "revoked" });
    r.handlers.visible[0]!();
    r.handlers.online[0]!();
    await flush();
    expect(r.refreshed).toHaveLength(3);
    stop();
    expect(r.handlers.visible).toHaveLength(0);
  });

  test("T14 a healthy seat stays out of needsLink", async () => {
    const r = rig();
    watchSeat(G, APP, r.deps);
    await flush();
    expect(needsLink()).toBeUndefined();
  });

  test("a probe still in flight when the watcher is disposed cannot revoke the session", async () => {
    const stop = watchSeat(G, APP, rig("auth/user-token-expired").deps);
    stop();
    await flush();
    expect(needsLink()).toBeUndefined();
  });

  test("an older probe answering after a newer one is ignored", async () => {
    let rejectFirst: (e: unknown) => void = () => {};
    let n = 0;
    const r = rig();
    r.deps.forceRefresh = () => (n++ === 0 ? new Promise((_, reject) => (rejectFirst = reject)) : Promise.resolve("token"));
    watchSeat(G, APP, r.deps);
    r.handlers.visible[0]!();
    await flush();
    rejectFirst(Object.assign(new Error("old"), { code: "auth/user-token-expired" }));
    await flush();
    expect(needsLink()).toBeUndefined();
  });

  test("T15 NOT_AUTHORIZED/seat_revoked goes to needsLink without probing", async () => {
    const r = rig();
    await onNotAuthorized(G, APP, "seat_revoked", r.deps);
    expect(r.refreshed).toEqual([]);
    expect(needsLink()).toEqual({ status: "needsLink", gameId: G, reason: "revoked" });
  });

  test("T15 no detail probes: revoked goes to needsLink, success and a network error do not", async () => {
    await onNotAuthorized(G, APP, undefined, rig("auth/invalid-user-token").deps);
    expect(needsLink()?.status).toBe("needsLink");
    resetSessions();
    await onNotAuthorized(G, APP, undefined, rig().deps);
    await onNotAuthorized(G, APP, undefined, rig("auth/network-request-failed").deps);
    expect(needsLink()).toBeUndefined();
    await onNotAuthorized(G, APP, "own_card", rig("auth/user-token-expired").deps);
    expect(needsLink()).toBeUndefined();
  });
});
