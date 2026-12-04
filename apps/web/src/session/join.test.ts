import { describe, expect, spyOn, test } from "bun:test";
import type { CallResponse } from "../firebase/callable";
import { memoryKv } from "../../test/fakes/fakeKv";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { CallError } from "../firebase/callable";
import { joinGame, readPending, type JoinDeps } from "./join";

type JoinResponseLoose = CallResponse<"joinGame">;
const G = "AbCdEfGhIjKlMnOpQrSt";
const SECRET = "s3cretValue_abcdefghij";
const CODE = { code: "BCDF" };
const OK: JoinResponseLoose = { ok: true, gameId: G, playerId: "p_abcdefgh", customToken: "tok", rejoinUrl: `https://dc.test/g/${G}#k=${SECRET}`, version: 2, replay: false, sv: 1 };
const rejected = (reason: string, extra: object = {}): JoinResponseLoose => ({ ok: false, reason, version: 0, sv: 1, ...extra });
const transient = () => new CallError("functions/unavailable");

/** Shared by every rig: a "reload" must not be handed the same UUIDs again, or a re-minted key would look reused. */
let minted = 0;

function rig(responses: (JoinResponseLoose | Error)[], over: Partial<JoinDeps> = {}) {
  const log: string[] = [];
  const keys: string[] = [];
  const waits: number[] = [];
  const session = memoryStorage();
  const kv = memoryKv();
  let i = 0;
  const deps: JoinDeps = {
    session,
    uuid: () => `00000000-0000-4000-8000-${String(++minted).padStart(12, "0")}`,
    join: async (_target, _name, key) => {
      keys.push(key);
      log.push("join");
      const r = responses[Math.min(i++, responses.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
    signIn: async () => void log.push("signIn"),
    putSeat: async (g, seat) => (log.push(`putSeat pending=${readPending(session) !== null}`), kv.set(g, seat)),
    remember: async (_g, name) => void log.push(`remember ${name}`),
    seated: () => void log.push(`seated pending=${readPending(session) !== null}`),
    persist: () => void log.push("persist"),
    appCheckOk: async () => true,
    online: () => true,
    wait: async (ms) => void waits.push(ms),
    held: async () => null,
    confirmSwitch: async () => (log.push("confirm"), true),
    ...over,
  };
  return { deps, log, keys, waits, session, kv };
}

describe("session/join (T3, LLD 7 section 6.1, WC6)", () => {
  test("ok: sign in, store the secret, drop the pending key, then the session goes live and storage is asked to persist", async () => {
    const r = rig([OK]);
    expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "joined", gameId: G, playerId: "p_abcdefgh", rejoinUrl: OK.rejoinUrl, stored: true });
    expect(r.log).toEqual(["join", "signIn", "putSeat pending=true", "remember Ann", "seated pending=false", "persist"]);
    expect(await r.kv.get<unknown>(G)).toEqual({ secret: SECRET, playerId: "p_abcdefgh" });
    expect(r.session.dump()).toBe("[]");
  });

  test("the key is minted once, stored before the call, and reused by retries and by a later attempt after a reload", async () => {
    const r = rig([transient()]);
    const seen: unknown[] = [];
    const join = r.deps.join;
    r.deps.join = (...a) => (seen.push(readPending(r.session)), join(...a));
    expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "unconfirmed" });
    expect(r.keys).toHaveLength(4);
    expect(new Set(r.keys).size).toBe(1);
    expect(r.waits).toEqual([1000, 2000, 4000]);
    expect(seen[0]).toEqual({ key: r.keys[0]!, target: CODE, displayName: "Ann" });
    // A reload keeps only sessionStorage.
    const again = rig([OK], { session: r.session });
    await joinGame(CODE, "Ann", again.deps);
    expect(again.keys).toEqual([r.keys[0]!]);
  });

  test("another target or name is another attempt, with a new key", async () => {
    const r = rig([transient()]);
    await joinGame(CODE, "Ann", r.deps);
    const first = r.keys[0];
    await joinGame({ code: "GHJK" }, "Ann", r.deps);
    await joinGame({ gameId: G }, "Ann", r.deps);
    await joinGame({ gameId: G }, "Bea", r.deps);
    expect(new Set([first, r.keys[4], r.keys[8], r.keys[12]]).size).toBe(4);
  });

  test("a definitive rejection drops the key; RATE_LIMITED keeps it, as it says nothing about an earlier attempt", async () => {
    for (const reason of ["NAME_TAKEN", "NOT_FOUND", "ROOM_FULL", "CONTENT_REJECTED"]) {
      const r = rig([rejected(reason)]);
      expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "rejected", reason });
      expect([reason, readPending(r.session)]).toEqual([reason, null]);
    }
    const limited = rig([rejected("RATE_LIMITED", { retryAfterMs: 2000 })]);
    expect(await joinGame(CODE, "Ann", limited.deps)).toEqual({ kind: "rejected", reason: "RATE_LIMITED", retryAfterMs: 2000 });
    expect(readPending(limited.session)).not.toBeNull();
    const detail = rig([rejected("CONTENT_REJECTED", { detail: "PROFANITY" })]);
    expect(await joinGame(CODE, "Ann", detail.deps)).toEqual({ kind: "rejected", reason: "CONTENT_REJECTED", detail: "PROFANITY" });
  });

  test("storage failure after sign-in: still joined, and the key stays so nothing is lost", async () => {
    const r = rig([OK], { putSeat: async () => Promise.reject(new Error("quota")) });
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined" });
    expect(r.log).toContain("seated pending=true");
  });

  test("a registry remember failure does not undo the stored seat or keep the join key", async () => {
    const r = rig([OK], { remember: async () => Promise.reject(new Error("quota")) });
    expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "joined", gameId: G, playerId: "p_abcdefgh", rejoinUrl: OK.rejoinUrl, stored: true });
    expect(readPending(r.session)).toBeNull();
    expect(r.log).toContain("seated pending=false");
  });

  test("a sign-in network error retries with the same key (the server replays the seat); another sign-in error fails and keeps it", async () => {
    let n = 0;
    const r = rig([OK], {
      signIn: async () => {
        if (n++ === 0) throw Object.assign(new Error("net"), { code: "auth/network-request-failed" });
      },
    });
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined" });
    expect(new Set(r.keys).size).toBe(1);
    expect(r.keys).toHaveLength(2);
    const bad = rig([OK], { signIn: async () => Promise.reject(new Error("boom")) });
    expect(await joinGame(CODE, "Ann", bad.deps)).toEqual({ kind: "failed" });
    expect(readPending(bad.session)).not.toBeNull();
  });

  test("internal retries once online; CLIENT_OUTDATED and a failed App Check probe block; a client bug drops the key", async () => {
    const internal = rig([new CallError("functions/internal")]);
    expect(await joinGame(CODE, "Ann", internal.deps)).toEqual({ kind: "unconfirmed" });
    expect(internal.keys).toHaveLength(2);
    const offline = rig([new CallError("functions/internal"), new CallError("functions/internal"), OK], { online: () => false });
    expect(await joinGame(CODE, "Ann", offline.deps)).toMatchObject({ kind: "joined" });
    const old = rig([new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" })]);
    expect(await joinGame(CODE, "Ann", old.deps)).toEqual({ kind: "blocked", reason: "outdated" });
    const check = rig([new CallError("functions/unauthenticated")], { appCheckOk: async () => false });
    expect(await joinGame(CODE, "Ann", check.deps)).toEqual({ kind: "blocked", reason: "appcheck" });
    const bug = rig([new CallError("functions/invalid-argument")]);
    expect(await joinGame(CODE, "Ann", bug.deps)).toEqual({ kind: "failed" });
    expect(readPending(bug.session)).toBeNull();
  });

  test("the key and the secret reach no console, and only sessionStorage holds the key", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
    try {
      const r = rig([OK]);
      await joinGame(CODE, "Ann", r.deps);
      expect(r.kv.dump()).not.toContain(r.keys[0]!);
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  test("an unreadable pending value is ignored", () => {
    const session = memoryStorage();
    for (const junk of ["{", "null", '{"key":1}']) {
      session.set("dc.join.pending", junk);
      expect(readPending(session)).toBeNull();
    }
  });
});

// T4 (LLD 7 sections 2.4 and 6.1; #48): joining a game this device already holds must not destroy that seat silently.
describe("session/join: a game this device already holds", () => {
  const other = { held: async () => ({ kind: "seat" as const, playerId: "p_otherone", name: "Sam" }) };

  test("asks the switch question before signing in; Cancel keeps the current session and drops the join key", async () => {
    const asked: unknown[] = [];
    const r = rig([OK], { ...other, confirmSwitch: async (...a) => (asked.push(a), false) });
    expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "kept", gameId: G });
    expect(asked).toEqual([[G, "Sam"]]);
    expect(r.log).toEqual(["join"]);
    expect(readPending(r.session)).toBeNull();
  });

  test("Switch replaces the seat: sign in, store the new secret and go live", async () => {
    const r = rig([OK], other);
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined", playerId: "p_abcdefgh", stored: true });
    expect(r.log).toEqual(["join", "confirm", "signIn", "putSeat pending=true", "remember Ann", "seated pending=false", "persist"]);
  });

  test("a replay of the seat this device already holds asks nothing", async () => {
    const r = rig([OK], { held: async () => ({ kind: "seat" as const, playerId: "p_abcdefgh", name: "Ann" }) });
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined" });
    expect(r.log).not.toContain("confirm");
  });

  test("a host session asks with the generic question", async () => {
    const asked: unknown[] = [];
    const r = rig([OK], { held: async () => ({ kind: "host" as const }), confirmSwitch: async (...a) => (asked.push(a), true) });
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined" });
    expect(asked).toEqual([[G, null]]);
  });

  test("a held read that fails does not block the join", async () => {
    const r = rig([OK], { held: async () => Promise.reject(new Error("idb")) });
    expect(await joinGame(CODE, "Ann", r.deps)).toMatchObject({ kind: "joined" });
    expect(r.log).not.toContain("confirm");
  });

  test("a storage failure still carries the response's personal link", async () => {
    const r = rig([OK], { putSeat: async () => Promise.reject(new Error("quota")) });
    expect(await joinGame(CODE, "Ann", r.deps)).toEqual({ kind: "joined", gameId: G, playerId: "p_abcdefgh", rejoinUrl: OK.rejoinUrl, stored: false });
  });
});
