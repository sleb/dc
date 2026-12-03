// The command client through a real `GameSession` on fake deps (LLD 7 section 5).
import { beforeEach, describe, expect, test } from "bun:test";
import { CommandEnvelopeSchema, type ClientCommandType, type CommandResponseLoose } from "@dc/contracts";
import { act, render } from "@testing-library/react";
import { coded, fakeGameDeps, flush, snap } from "../../test/fakes/fakeGameDeps";
import { parsed, variant } from "../../test/fixtures";
import { CallError } from "../firebase/callable";
import { t } from "../i18n/t";
import { GameContext, GameSession, useCommand } from "../game/GameSession";
import { blockApp, markNeedsLink, resetSessions, sessionStore, type SessionState } from "../session/sessionStore";
import type { Outcome } from "./client";

const G = "AbCdEfGhIjKlMnOpQrSt";
const APP = `game-${G}`;
const NAME = "judging__player-submitter"; // version 9
const CARD = { cardId: "c_aaaaaaaaaa" };
const PICK = { submissionId: "c_aaaaaaaaab" };
type Kind = "seat" | "host";
const state = () => sessionStore.get().sessions[G];
const blocked = () => sessionStore.get().blocked;
const err = (code: string, details?: unknown) => new CallError(`functions/${code}`, details);
const outdated = () => err("failed-precondition", { reason: "CLIENT_OUTDATED" });
const applied = (version = 10, over: Partial<Extract<CommandResponseLoose, { ok: true }>> = {}): CommandResponseLoose => ({
  ok: true, version, view: variant(NAME, { version }).view!, replay: false, sv: 1, ...over,
});
const rejected = (reason: string, detail?: string, retryAfterMs?: number): CommandResponseLoose => ({
  ok: false, reason, version: 9, sv: 1, ...(detail ? { detail } : {}), ...(retryAfterMs ? { retryAfterMs } : {}),
});
beforeEach(resetSessions);

async function start(kind: Kind = "seat", confirmed = true) {
  const f = fakeGameDeps();
  const appName = kind === "host" ? "[DEFAULT]" : APP;
  const live: SessionState = { status: "live", kind, gameId: G, appName };
  sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: live } }));
  const game = new GameSession({ gameId: G, kind, appName }, f.deps);
  await flush();
  if (confirmed) f.listener().next(snap(parsed(NAME)));
  await flush();
  const outcomes: Outcome[] = [];
  const send: GameSession["send"] = (type, payload) => {
    const p = game.send(type, payload);
    void p.then((o) => outcomes.push(o));
    return p;
  };
  const call = (i = -1) => f.calls.at(i)!;
  const reply = async (r: CommandResponseLoose) => (call().reply(r), await flush());
  const failWith = async (e: unknown) => (call().fail(e), await flush());
  const slots = () => game.commands.get().slots;
  const version = () => game.store.get().view?.version;
  return { f, game, send, call, reply, failWith, slots, version, outcomes };
}
const key = (slot: string) => `dc.intent.${G}.${slot}`;

describe("the intent (A1, LLD 7 section 5.1, WC3)", () => {
  test("T1 one key and the tap-time expectedVersion, frozen across retries; absent on the other commands", async () => {
    const r = await start();
    void r.send("confirmSubmission", CARD);
    expect(r.call().request).toEqual({ gameId: G, idempotencyKey: "00000000-0000-4000-8000-000000000001", type: "confirmSubmission", payload: CARD, expectedVersion: 9 });
    expect(r.call().appName).toBe(APP);
    r.f.listener().next(snap(variant(NAME, { version: 12 })));
    await r.failWith(err("unavailable"));
    await r.f.advance(500);
    expect(r.call().request).toEqual(r.call(0).request);
    void r.send("startGame", {});
    expect("expectedVersion" in r.call().request).toBe(false);
    expect(r.call().request.idempotencyKey).not.toBe(r.call(0).request.idempotencyKey);
    void r.send("pickWinner", PICK);
    expect(r.call().request.expectedVersion).toBe(12);
    r.game.dispose();
  });

  test("T1 the payload is copied at the tap: later edits to the caller's objects are not sent", async () => {
    const r = await start();
    const draft = { red: ["one"], green: [] as string[] };
    void r.send("saveDraft", draft);
    draft.red.push("two");
    draft.green = ["three"];
    await r.failWith(err("unavailable"));
    await r.f.advance(500);
    expect([r.f.calls.length, r.call().request.payload]).toEqual([2, { red: ["one"], green: [] }]);
    r.game.dispose();
  });

  test("T1 no undefined value reaches the SDK, which would send it as null", async () => {
    // What `@firebase/functions` does to a request on the way out.
    const encoded = (v: unknown): unknown =>
      v === undefined || v === null ? null : Array.isArray(v) ? v.map(encoded)
        : typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encoded(x)])) : v;
    const r = await start();
    void r.send("confirmSubmission", { ...CARD, pitch: undefined });
    void r.send("updateSettings", { patch: { targetOverride: null, profanity: undefined } });
    for (const { request } of r.f.calls) {
      const wire = encoded({ v: 1, ...request });
      expect([request.type, CommandEnvelopeSchema.safeParse(wire).success]).toEqual([request.type, true]);
    }
    expect(r.call().request.payload).toEqual({ patch: { targetOverride: null } });
    expect("pitch" in r.call(0).request.payload).toBe(false);
    r.game.dispose();
  });

  test("T2 the key is stored at mint and removed on every definitive answer", async () => {
    const answers = [applied(), rejected("STALE"), err("invalid-argument"), err("resource-exhausted"), rejected("RATE_LIMITED", undefined, 1000)];
    for (const answer of answers) {
      resetSessions();
      const r = await start();
      void r.send("confirmSubmission", CARD);
      expect(r.f.stored.get(key("submit"))).toBe(r.call().request.idempotencyKey);
      if (answer instanceof Error) await r.failWith(answer);
      else await r.reply(answer);
      expect(r.f.stored.size).toBe(0);
      r.game.dispose();
    }
  });

  test("T2 the key is kept while unconfirmed, and a new session never reuses it", async () => {
    const r = await start();
    r.f.commandResult = () => err("unavailable");
    void r.send("confirmSubmission", CARD);
    await r.f.advance(60_000);
    const old = r.call().request.idempotencyKey;
    expect(r.f.stored.get(key("submit"))).toBe(old);
    r.game.dispose();
    expect(r.f.stored.get(key("submit"))).toBe(old);
    const next = new GameSession({ gameId: G, kind: "seat", appName: APP }, { ...r.f.deps, uuid: () => "fresh" });
    await flush();
    r.f.listener().next(snap(parsed(NAME)));
    void next.send("confirmSubmission", CARD);
    expect(r.call().request.idempotencyKey).toBe("fresh");
    next.dispose();
  });

  test("T3 a repeat tap shares the promise and sends nothing; a different command on the slot is busy", async () => {
    const r = await start();
    const first = r.send("confirmSubmission", CARD);
    expect(r.send("confirmSubmission", { ...CARD, pitch: undefined })).toBe(first);
    expect(await r.send("confirmSubmission", { cardId: "c_bbbbbbbbbb" })).toEqual({ kind: "busy" });
    expect(await r.send("redraw", {})).toEqual({ kind: "busy" });
    await r.failWith(err("unavailable"));
    expect(r.slots().submit).toEqual({ type: "confirmSubmission", phase: "backoff" });
    expect(r.send("confirmSubmission", CARD)).toBe(first);
    expect(r.f.calls).toHaveLength(1);
    void r.send("startGame", {}); // another slot is free
    expect(r.f.calls).toHaveLength(2);
    r.game.dispose();
  });

  test("T3 in still_trying the same command retries with its key; a different one supersedes it", async () => {
    const r = await start();
    r.f.commandResult = () => err("unavailable");
    const first = r.send("confirmSubmission", CARD);
    await r.f.advance(60_000);
    r.f.commandResult = null;
    expect(r.send("confirmSubmission", CARD)).toBe(first);
    expect(r.call().request).toEqual(r.call(0).request);
    r.f.commandResult = () => err("unavailable");
    await r.failWith(err("unavailable"));
    await r.f.advance(60_000);
    expect(r.slots().submit?.phase).toBe("still_trying");
    r.f.commandResult = null;
    void r.send("redraw", {});
    expect(await first).toEqual({ kind: "unconfirmed" });
    expect(r.call().request.type).toBe("redraw");
    expect(r.call().request.idempotencyKey).not.toBe(r.call(0).request.idempotencyKey);
    expect(r.f.stored.get(key("submit"))).toBe(r.call().request.idempotencyKey);
    expect(r.slots().submit).toEqual({ type: "redraw", phase: "pending" });
    r.game.dispose();
  });
});

describe("a still_trying intent after the view has moved", () => {
  test("T3 the same tap supersedes it: new key, new expectedVersion; in flight it still shares", async () => {
    const r = await start();
    r.f.commandResult = () => err("unavailable");
    const first = r.send("closeSubmissions", {});
    r.f.listener().next(snap(variant(NAME, { version: 12 })));
    expect(r.send("closeSubmissions", {})).toBe(first); // still in flight: unchanged
    await r.f.advance(60_000);
    expect(r.slots().host?.phase).toBe("still_trying");
    r.f.commandResult = null;
    const second = r.send("closeSubmissions", {});
    expect(second).not.toBe(first);
    expect(await first).toEqual({ kind: "unconfirmed" });
    expect(r.call().request.idempotencyKey).not.toBe(r.call(0).request.idempotencyKey);
    expect([r.call(0).request.expectedVersion, r.call().request.expectedVersion]).toEqual([9, 12]);
    r.game.dispose();
  });
});

describe("retries (A2, LLD 7 section 5.2)", () => {
  test("T4 exhausted retries leave the promise pending; retry() and online resend the same request", async () => {
    const r = await start();
    r.f.commandResult = () => err("deadline-exceeded");
    void r.send("startGame", {});
    await r.f.advance(60_000);
    expect([r.f.calls.length, r.slots().lifecycle?.phase, r.outcomes]).toEqual([6, "still_trying", []]);
    r.game.retry("lifecycle");
    await r.f.advance(60_000);
    expect(r.f.calls).toHaveLength(12);
    r.f.commandResult = () => applied();
    r.f.emit("online");
    await flush();
    expect(r.outcomes).toEqual([{ kind: "applied", replay: false }]);
    expect(new Set(r.f.calls.map((c) => JSON.stringify(c.request))).size).toBe(1);
    expect(r.slots()).toEqual({});
    r.game.retry("lifecycle"); // nothing held
    expect(r.f.calls).toHaveLength(13);
    r.game.dispose();
  });

  test("T6 unauthenticated refreshes the tokens once and retries the same request", async () => {
    const r = await start();
    void r.send("startGame", {});
    await r.failWith(err("unauthenticated"));
    expect([r.f.tokenRefreshes, r.f.calls.length]).toEqual([1, 2]);
    expect(r.call().request).toEqual(r.call(0).request);
    await r.reply(applied());
    expect(r.outcomes).toEqual([{ kind: "applied", replay: false }]);
    r.game.dispose();
  });

  test("T6 unauthenticated twice: sign in again; a seat is probed (revoked needs a link), a host never", async () => {
    const message = { key: "command.signIn" as const };
    for (const kind of ["seat", "host"] as const) {
      resetSessions();
      const r = await start(kind);
      r.f.refreshError = coded("auth/user-token-expired");
      r.f.refreshes = 0;
      void r.send("startGame", {});
      await r.failWith(err("unauthenticated"));
      await r.failWith(err("unauthenticated"));
      expect(r.outcomes).toEqual([{ kind: "failed", message }]);
      expect([r.f.calls.length, r.f.appCheckProbes, r.f.refreshes]).toEqual([2, 1, kind === "seat" ? 1 : 0]);
      expect(state()?.status).toBe(kind === "seat" ? "needsLink" : "live");
      r.game.dispose();
    }
  });

  test("T6 unauthenticated twice with App Check failing blocks the app and skips the seat probe", async () => {
    const r = await start();
    r.f.appCheckError = new Error("blocked");
    r.f.refreshes = 0;
    void r.send("startGame", {});
    await r.failWith(err("unauthenticated"));
    await r.failWith(err("unauthenticated"));
    expect([blocked(), r.f.refreshes, state()?.status]).toEqual(["appcheck", 0, "live"]);
    expect(r.outcomes).toEqual([{ kind: "unconfirmed" }]);
    r.game.dispose();
  });

  test("T6 disposed while the App Check probe is pending: no block", async () => {
    const r = await start();
    let answer!: () => void;
    r.f.appCheckGate = new Promise<void>((done) => (answer = done));
    r.f.appCheckError = new Error("blocked");
    void r.send("startGame", {});
    await r.failWith(err("unauthenticated"));
    await r.failWith(err("unauthenticated"));
    r.game.dispose();
    answer();
    await flush();
    expect([blocked(), r.outcomes]).toEqual([null, [{ kind: "unconfirmed" }]]);
  });

  test("T6 disposed before the unauthenticated answer: no token refresh and no second call", async () => {
    const r = await start();
    void r.send("startGame", {});
    r.game.dispose();
    await r.failWith(err("unauthenticated"));
    expect([r.f.tokenRefreshes, r.f.calls.length]).toEqual([0, 1]);
  });

  test("T6 disposed during the token refresh: no second call", async () => {
    const r = await start();
    let done!: () => void;
    r.f.refreshGate = new Promise<void>((resolve) => (done = resolve));
    void r.send("startGame", {});
    await r.failWith(err("unauthenticated"));
    r.game.dispose();
    done();
    await flush();
    expect(r.f.calls).toHaveLength(1);
  });

  test("T7 invalid-argument and resource-exhausted are definitive", async () => {
    for (const [code, message] of [["invalid-argument", "command.bug"], ["resource-exhausted", "command.limit"]] as const) {
      resetSessions();
      const r = await start();
      void r.send("startGame", {});
      await r.failWith(err(code));
      await r.f.advance(60_000);
      expect([r.f.calls.length, r.outcomes, r.slots()]).toEqual([1, [{ kind: "failed", message: { key: message } }], {}]);
      r.game.dispose();
    }
  });

  test("T7 CLIENT_OUTDATED blocks, settles the others and stops further calls", async () => {
    const r = await start();
    void r.send("startGame", {});
    await r.failWith(err("unavailable")); // waiting in backoff
    void r.send("confirmSubmission", CARD);
    await r.failWith(outdated());
    expect(blocked()).toBe("outdated");
    expect(r.outcomes).toEqual([{ kind: "failed", message: { key: "blocked.outdated.title" } }, { kind: "unconfirmed" }]);
    expect(await r.send("redraw", {})).toEqual({ kind: "unavailable" });
    r.f.emit("online");
    await r.f.advance(60_000);
    expect([r.f.calls.length, r.slots()]).toEqual([2, {}]);
    r.game.dispose();
  });

  test("T8 RATE_LIMITED locks the slot for retryAfterMs", async () => {
    const r = await start();
    void r.send("startGame", {});
    await r.reply(rejected("RATE_LIMITED", undefined, 5000));
    const limited = (ms: number): Outcome => ({ kind: "rejected", reason: "RATE_LIMITED", retryAfterMs: ms, message: { key: "reject.rateLimited", params: { seconds: Math.ceil(ms / 1000) } } });
    expect(r.outcomes).toEqual([limited(5000)]);
    expect(r.slots().lifecycle).toEqual({ type: "startGame", phase: "limited", until: 5000 });
    await r.f.advance(3500);
    expect(await r.send("endGame", {})).toEqual(limited(1500));
    r.game.retry("lifecycle");
    expect(r.f.calls).toHaveLength(1);
    await r.f.advance(1500);
    expect(r.slots()).toEqual({});
    void r.send("endGame", {});
    expect(r.f.calls).toHaveLength(2);
    r.game.dispose();
  });
});

describe("rate limit without retryAfterMs", () => {
  test("T8 the copy has a number and the slot locks for the 1 s floor", async () => {
    const r = await start();
    void r.send("startGame", {});
    await r.reply(rejected("RATE_LIMITED"));
    const message = { key: "reject.rateLimited" as const, params: { seconds: 1 } };
    expect(r.outcomes).toEqual([{ kind: "rejected", reason: "RATE_LIMITED", retryAfterMs: 1000, message }]);
    expect(t(message.key, message.params)).not.toContain("{");
    expect(r.slots().lifecycle).toEqual({ type: "startGame", phase: "limited", until: 1000 });
    await r.f.advance(1000);
    expect(r.slots()).toEqual({});
    r.game.dispose();
  });
});

describe("removePlayer NOT_FOUND", () => {
  test("T10 says the player is gone, not a card", async () => {
    const r = await start("host");
    void r.send("removePlayer", { playerId: "p_aaaaaaaa" });
    await r.reply(rejected("NOT_FOUND"));
    expect(r.outcomes.map((o) => o.kind === "rejected" && t(o.message.key))).toEqual(["That player is no longer in the game."]);
    r.game.dispose();
  });
});

describe("outcomes (A3, A4, LLD 7 sections 5.3, 9.4, WC2, WC4)", () => {
  test("T9 nothing changes before the response; ok:true and a replay apply the view", async () => {
    const r = await start();
    const before = r.game.store.get();
    void r.send("confirmSubmission", CARD);
    expect(r.game.store.get()).toBe(before);
    await r.reply(applied(10));
    expect(r.version()).toBe(10);
    void r.send("saveDraft", { red: [], green: [] });
    await r.reply(applied(11, { version: 3, replay: true, draftSeq: 7 }));
    expect(r.version()).toBe(11);
    expect(r.outcomes).toEqual([{ kind: "applied", replay: false }, { kind: "applied", replay: true, draftSeq: 7 }]);
    r.game.dispose();
  });

  test("T9 a leave whose tombstone disposes the session still reports applied", async () => {
    const r = await start();
    void r.send("leave", {});
    await r.reply({ ok: true, version: 10, view: { ...parsed("departed__left").view!, version: 10 }, replay: false, sv: 1 });
    expect(r.game.signal.aborted).toBe(true);
    expect(r.outcomes).toEqual([{ kind: "applied", replay: false }]);
    expect(r.f.stored.size).toBe(0);
  });

  test("T9 a leave whose tombstone arrives from the listener first ends by its reason and drops its key", async () => {
    // `left` and `gone` (a lobby leave) show the leave's effect; `removed` means the host got there first.
    for (const [reason, outcome] of [["left", { kind: "applied", replay: false }], ["gone", { kind: "applied", replay: false }], ["removed", { kind: "unconfirmed" }]] as const) {
      resetSessions();
      const r = await start();
      void r.send("leave", {});
      void r.send("redraw", {});
      r.f.listener().next(snap(variant(`departed__${reason}`, { version: 10 })));
      await flush();
      expect([reason, state()?.status, r.outcomes.length]).toEqual([reason, "departed", 2]);
      expect(r.outcomes).toContainEqual(outcome);
      expect(r.outcomes).toContainEqual({ kind: "unconfirmed" }); // the other send stays unknown
      expect([...r.f.stored.keys()]).toEqual([key("submit")]);
      r.call(0).reply(applied(11)); // the late response changes nothing
      await flush();
      expect(r.outcomes).toHaveLength(2);
    }
  });

  test("T10 ok:false is never resent, STALE included, and carries its copy", async () => {
    const r = await start();
    const reads = r.f.reads.length;
    void r.send("confirmSubmission", CARD);
    await r.reply(rejected("STALE"));
    await r.f.advance(60_000);
    expect([r.f.calls.length, r.f.reads.length - reads, r.version()]).toEqual([1, 0, 9]);
    expect(r.outcomes).toEqual([{ kind: "rejected", reason: "STALE", message: { key: "reject.stale" } }]);
    void r.send("removeCard", CARD);
    await r.reply(rejected("NOT_PLAYABLE", "minimums"));
    expect(r.outcomes[1]).toEqual({ kind: "rejected", reason: "NOT_PLAYABLE", detail: "minimums", message: { key: "reject.removeCardMinimums" } });
    void r.send("startGame", {});
    await r.reply(rejected("SOMETHING_NEW", "odd"));
    expect(r.outcomes[2]).toEqual({ kind: "rejected", reason: "SOMETHING_NEW", detail: "odd", message: { key: "error.generic" } });
    r.game.dispose();
  });

  test("T10 re-syncs where section 9.4 says, and only there", async () => {
    const cases: [ClientCommandType, string, string | undefined, number][] = [
      ["startGame", "NOT_AUTHORIZED", undefined, 1], ["startGame", "NOT_AUTHORIZED", "sitting_out", 0],
      ["startGame", "WRONG_PHASE", undefined, 1], ["finishWriting", "WRONG_PHASE", "finished", 0],
      ["pickWinner", "NOT_FOUND", undefined, 1], ["castVote", "NOT_FOUND", undefined, 1], ["removeCard", "NOT_FOUND", undefined, 1],
      ["removePlayer", "NOT_FOUND", undefined, 1], ["startGame", "NOT_FOUND", undefined, 0], ["redraw", "NOT_IN_HAND", undefined, 0],
    ];
    const r = await start("host");
    for (const [type, reason, detail, expected] of cases) {
      const reads = r.f.reads.length;
      void r.send(type, { round: 1 } as never);
      await r.reply(rejected(reason, detail));
      expect([type, reason, detail, r.f.reads.length - reads]).toEqual([type, reason, detail, expected]);
    }
    expect([r.f.refreshes, state()?.status]).toEqual([0, "live"]); // a host is never probed as a seat
    r.game.dispose();
  });

  test("T10 a seat's NOT_AUTHORIZED: seat_revoked needs a link without a probe; no detail probes; other details do neither", async () => {
    for (const [detail, error, status, probes] of [["seat_revoked", null, "needsLink", 0], [undefined, coded("auth/user-token-expired"), "needsLink", 1], [undefined, null, "live", 1], ["own_card", null, "live", 0]] as const) {
      resetSessions();
      const r = await start();
      r.f.refreshError = error;
      r.f.refreshes = 0;
      void r.send("startGame", {});
      await r.reply(rejected("NOT_AUTHORIZED", detail));
      expect([detail, state()?.status, r.f.refreshes]).toEqual([detail, status, probes]);
      expect(r.outcomes.map((o) => o.kind)).toEqual(["rejected"]);
      r.game.dispose();
    }
  });
});

describe("availability and teardown (A5, WC14)", () => {
  test("T11 unconfirmed, disposed or blocked is unavailable and sends nothing", async () => {
    const cold = await start("seat", false);
    expect(await cold.send("startGame", {})).toEqual({ kind: "unavailable" });
    cold.f.listener().next(snap(parsed(NAME), true));
    expect(await cold.send("startGame", {})).toEqual({ kind: "unavailable" });
    cold.f.listener().next(snap(parsed(NAME)));
    cold.game.dispose();
    expect(await cold.send("startGame", {})).toEqual({ kind: "unavailable" });
    resetSessions();
    const other = await start();
    blockApp("schema");
    expect(await other.send("startGame", {})).toEqual({ kind: "unavailable" });
    expect([cold.f.calls.length, other.f.calls.length, other.f.stored.size]).toEqual([0, 0, 0]);
    other.game.dispose();
  });

  test("T11 dispose or a hard block settles every send, leaves no timer and ignores a late response", async () => {
    for (const end of [(g: GameSession) => g.dispose(), () => markNeedsLink(G, "revoked"), () => blockApp("schema")]) {
      resetSessions();
      const r = await start();
      void r.send("endGame", {});
      await r.reply(rejected("RATE_LIMITED", undefined, 90_000));
      void r.send("confirmSubmission", CARD);
      const late = r.call();
      void r.send("pickWinner", PICK);
      await r.failWith(err("unavailable"));
      end(r.game);
      late.reply(applied(20));
      await flush();
      expect(r.outcomes.slice(1)).toEqual([{ kind: "unconfirmed" }, { kind: "unconfirmed" }]);
      expect([r.version(), r.slots()]).toEqual([9, {}]);
      const calls = r.f.calls.length;
      r.game.dispose();
      await r.f.advance(200_000);
      expect([r.f.calls.length, r.f.timerCount(), r.f.handlerCount()]).toEqual([calls, 0, 0]);
    }
  });

  test("T11 useCommand follows the slot", async () => {
    const r = await start();
    const Probe = () => <p>{useCommand("lifecycle")?.phase ?? "idle"}</p>;
    const v = render(<GameContext value={r.game}><Probe /></GameContext>);
    expect(v.container.textContent).toBe("idle");
    act(() => void r.send("startGame", {}));
    expect(v.container.textContent).toBe("pending");
    await act(() => r.reply(applied()));
    expect(v.container.textContent).toBe("idle");
    r.game.dispose();
  });
});
