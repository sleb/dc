import { describe, expect, spyOn, test } from "bun:test";
import type { RejoinResponse } from "@dc/contracts";
import { fakeLocation } from "../../test/fakes/fakeLocation";
import { memoryKv } from "../../test/fakes/fakeKv";
import { captureBoot, clearPendingRejoin, getPendingRejoin } from "./boot";
import { redeem, type RedeemDeps } from "./redeem";
import { createRegistry } from "./registry";

const G = "AbCdEfGhIjKlMnOpQrSt";
const SECRET = "s3cretValue_abcdefghij";
const OK: RejoinResponse = { ok: true, playerId: "p_abcdefgh", customToken: "tok", sv: 1 };
const NOT_FOUND: RejoinResponse = { ok: false, reason: "NOT_FOUND", version: 0, sv: 1 };

function rig(responses: (RejoinResponse | Error)[]) {
  const log: string[] = [];
  const waits: number[] = [];
  const seats: unknown[] = [];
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
  };
  return { deps, log, waits, seats };
}

describe("session/redeem", () => {
  test("T10 ok: sign in, persist {secret, playerId}, then strip the fragment, then clear memory", async () => {
    const r = rig([OK]);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_abcdefgh" });
    expect(r.log).toEqual(["rejoin", "signIn", "putSeat", "strip", "clear"]);
    expect(r.seats).toEqual([{ secret: SECRET, playerId: "p_abcdefgh" }]);
  });

  test("T10 a silent recover (no fragment) never strips or clears", async () => {
    const r = rig([OK]);
    await redeem(G, SECRET, false, r.deps);
    expect(r.log).toEqual(["rejoin", "signIn", "putSeat"]);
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
    const r = rig([new Error("unavailable"), new Error("offline"), OK]);
    expect(await redeem(G, SECRET, true, r.deps)).toEqual({ kind: "seat", playerId: "p_abcdefgh" });
    expect(r.log).toEqual(["rejoin", "wait", "rejoin", "wait", "rejoin", "signIn", "putSeat", "strip", "clear"]);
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
      const r = rig([new Error("unavailable"), OK]);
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
});
