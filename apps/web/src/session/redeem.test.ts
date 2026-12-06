import { describe, expect, spyOn, test } from "bun:test";
import type { RejoinResponse } from "@dc/contracts";
import { fakeLocation } from "../../test/fakes/fakeLocation";
import { memoryKv } from "../../test/fakes/fakeKv";
import { CallError } from "../firebase/callable";
import { captureBoot, clearPendingRejoin, getPendingRejoin } from "./boot";
import { redeem, type RedeemDeps } from "./redeem";
import { createRegistry } from "./registry";

const G = "AbCdEfGhIjKlMnOpQrSt";
const SECRET = "s3cretValue_abcdefghij";
const OK: RejoinResponse = { ok: true, playerId: "p_abcdefgh", customToken: "tok", sv: 1 };
const NOT_FOUND: RejoinResponse = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };

const transient = () => new CallError("functions/unavailable");

function rig(responses: (RejoinResponse | Error)[], over: Partial<RedeemDeps> = {}) {
  const log: string[] = [];
  const waits: number[] = [];
  const seats: unknown[] = [];
  const remembered: unknown[][] = [];
  let i = 0;
  const deps: RedeemDeps = {
    rejoin: async () => {
      log.push("rejoin");
      const r = responses[Math.min(i++, responses.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
    signIn: async () => void log.push("signIn"),
    putSeat: async (_g, seat) => void (log.push("putSeat"), seats.push(seat)),
    strip: () => void log.push("strip"),
    clearPending: () => void log.push("clear"),
    wait: async (ms) => void (log.push("wait"), waits.push(ms)),
    rememberSeat: async (...a) => void (log.push("remember"), remembered.push(a)),
    deleteSeat: async (_g, secret) => void log.push(`deleteSeat ${secret}`),
    appCheckOk: async () => (log.push("appCheck"), true),
    online: () => true,
    currentPlayer: async () => null,
    confirmSwitch: async () => (log.push("confirm"), true),
    ...over,
  };
  return { deps, log, waits, seats, remembered };
}

describe("session/redeem", () => {
  test("T10 ok: sign in, persist {secret, playerId}, then strip the fragment, then clear memory", async () => {
    const r = rig([OK]);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_abcdefgh", secret: SECRET });
    expect(r.log).toEqual(["rejoin", "signIn", "putSeat", "remember", "strip", "clear"]);
    expect(r.seats).toEqual([{ secret: SECRET, playerId: "p_abcdefgh" }]);
  });

  test("T10 a silent recover (no fragment) never strips or clears", async () => {
    const r = rig([OK]);
    await redeem(G, SECRET, false, r.deps);
    expect(r.log).toEqual(["rejoin", "signIn", "putSeat", "remember"]);
  });

  test("T11 NOT_FOUND strips and clears; RATE_LIMITED too, carrying the wait in seconds", async () => {
    const a = rig([NOT_FOUND]);
    expect(await redeem(G, SECRET, true, a.deps)).toEqual({ kind: "notFound" });
    expect(a.log).toEqual(["rejoin", "strip", "clear"]);
    const b = rig([{ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 90_500, sv: 1 }]);
    expect(await redeem(G, SECRET, true, b.deps)).toEqual({ kind: "rateLimited", retryAfterSec: 91 });
    expect(b.log).toEqual(["rejoin", "strip", "clear"]);
  });

  test("T12 a transient failure keeps the fragment and retries with backoff until a definitive answer", async () => {
    const r = rig([transient(), new CallError("functions/deadline-exceeded"), OK]);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_abcdefgh", secret: SECRET });
    expect(r.log).toEqual(["rejoin", "wait", "rejoin", "wait", "rejoin", "signIn", "putSeat", "remember", "strip", "clear"]);
    expect(r.waits).toEqual([1000, 2000]);
  });

  test("T12 the secret appears in no history.state, URL, storage key or console after redeem", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
    try {
      const f = fakeLocation(`/g/${G}#k=${SECRET}`);
      captureBoot(f.location, f.history);
      const pending = getPendingRejoin()!;
      expect(pending.secret).toBe(SECRET);
      const kv = memoryKv();
      const registry = createRegistry(kv, memoryKv());
      const r = rig([transient(), OK]);
      r.deps.putSeat = (g, seat) => registry.putSeat(g, seat);
      r.deps.strip = (g) => f.history.replaceState(null, "", `/g/${g}`);
      r.deps.clearPending = clearPendingRejoin;
      await redeem(pending.gameId, pending.secret, true, r.deps);
      expect(JSON.stringify(f.calls)).not.toContain(SECRET);
      expect(f.location.hash).toBe("");
      expect(kv.keys().join()).not.toContain(SECRET);
      expect(getPendingRejoin()).toBeNull();
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  test("a client below MIN_V blocks as outdated, without retrying and keeping the fragment for the reload", async () => {
    const r = rig([new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" })]);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "blocked", reason: "outdated" });
    expect(r.log).toEqual(["rejoin"]);
  });

  test("unauthenticated probes App Check: a failed probe blocks; a good one retries once and then fails", async () => {
    const bad = rig([new CallError("functions/unauthenticated")], { appCheckOk: async () => false });
    expect(await redeem(G, SECRET, true, bad.deps)).toEqual({ kind: "blocked", reason: "appcheck" });
    expect(bad.log).toEqual(["rejoin"]);
    const good = rig([new CallError("functions/unauthenticated")]);
    expect(await redeem(G, SECRET, true, good.deps)).toEqual({ kind: "failed" });
    expect(good.log).toEqual(["rejoin", "appCheck", "wait", "rejoin", "appCheck"]);
  });

  test("internal retries once when online and keeps retrying while offline", async () => {
    const internal = () => new CallError("functions/internal");
    const on = rig([internal()]);
    expect(await redeem(G, SECRET, true, on.deps)).toEqual({ kind: "failed" });
    expect(on.log).toEqual(["rejoin", "wait", "rejoin"]);
    const off = rig([internal(), internal(), internal(), OK], { online: () => false });
    expect(await redeem(G, SECRET, true, off.deps)).toMatchObject({ kind: "seat" });
    expect(off.waits).toEqual([1000, 2000, 4000]);
  });

  test("an error that is not transient fails at once and keeps the fragment", async () => {
    for (const e of [new CallError("invalid_response"), new CallError("functions/invalid-argument"), new Error("boom")]) {
      const r = rig([e]);
      expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "failed" });
      expect(r.log).toEqual(["rejoin"]);
    }
  });

  test("a sign-in network error retries; any other sign-in error fails", async () => {
    let n = 0;
    const net = rig([OK], {
      signIn: async () => {
        if (n++ === 0) throw Object.assign(new Error("net"), { code: "auth/network-request-failed" });
      },
    });
    expect(await redeem(G, SECRET, true, net.deps)).toMatchObject({ kind: "seat" });
    expect(net.waits).toEqual([1000]);
    const other = rig([OK], { signIn: async () => Promise.reject(Object.assign(new Error("no"), { code: "auth/invalid-custom-token" })) });
    expect(await redeem(G, SECRET, true, other.deps)).toEqual({ kind: "failed" });
    expect(other.log).toEqual(["rejoin"]);
  });

  test("a storage failure after sign-in still gives the seat, without calling rejoin again, and keeps the link", async () => {
    const noSeat = rig([OK], { putSeat: async () => Promise.reject(new Error("quota")) });
    expect(await redeem(G, SECRET, true, noSeat.deps)).toMatchObject({ kind: "seat" });
    expect(noSeat.log).toEqual(["rejoin", "signIn", "remember"]);
    const noRole = rig([OK], { rememberSeat: async () => Promise.reject(new Error("quota")) });
    expect(await redeem(G, SECRET, true, noRole.deps)).toMatchObject({ kind: "seat" });
    expect(noRole.log).toEqual(["rejoin", "signIn", "putSeat"]);
  });

  test("a silent recover answered NOT_FOUND drops the dead secret; a link answered NOT_FOUND leaves storage alone", async () => {
    const r = rig([NOT_FOUND]);
    await redeem(G, SECRET, false, r.deps);
    expect(r.log).toEqual(["rejoin", `deleteSeat ${SECRET}`]);
  });
});

// T4 (LLD 7 section 2.4 step 2; #48): the question is asked only when this device holds a seat as someone else.
describe("session/redeem: switching seats", () => {
  const other = { currentPlayer: async () => "p_otherone" };

  test("T4 a redeemed seat updates the remembered name for the player it signed in", async () => {
    const r = rig([OK]);
    await redeem(G, SECRET, true, r.deps);
    expect(r.remembered).toEqual([[G, "p_abcdefgh"]]);
  });

  test("T4 no seat, or the same player: no question", async () => {
    for (const current of [null, "p_abcdefgh"]) {
      const r = rig([OK], { currentPlayer: async () => current });
      await redeem(G, SECRET, true, r.deps);
      expect(r.log).toEqual(["rejoin", "signIn", "putSeat", "remember", "strip", "clear"]);
    }
  });

  test("T4 another player: ask before signing in; confirm replaces the seat", async () => {
    const asked: unknown[] = [];
    const r = rig([OK], other);
    r.deps.confirmSwitch = async (...args) => (asked.push(args), r.log.push("confirm"), true);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_abcdefgh", secret: SECRET });
    expect(asked).toEqual([[G, "p_otherone"]]);
    expect(r.log).toEqual(["rejoin", "confirm", "signIn", "putSeat", "remember", "strip", "clear"]);
  });

  test("T4 cancel keeps the current seat and its secret, and discards the link", async () => {
    const r = rig([OK], { ...other, confirmSwitch: async () => false });
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_otherone" });
    expect(r.log).toEqual(["rejoin", "strip", "clear"]);
    expect(r.seats).toEqual([]);
  });

  test("T4 a sign-in retry after confirming does not ask twice", async () => {
    let n = 0;
    const r = rig([OK], {
      ...other,
      signIn: async () => {
        if (n++ === 0) throw Object.assign(new Error("net"), { code: "auth/network-request-failed" });
      },
    });
    await redeem(G, SECRET, true, r.deps);
    expect(r.log.filter((l) => l === "confirm")).toHaveLength(1);
  });

  test("T4 an unreadable current user is treated as no seat", async () => {
    const r = rig([OK], { currentPlayer: async () => Promise.reject(new Error("idb")) });
    expect(await redeem(G, SECRET, true, r.deps)).toMatchObject({ kind: "seat" });
    expect(r.log).not.toContain("confirm");
  });
});
