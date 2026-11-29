import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { CommandEnvelopeSchema, CONTRACT_V } from "@dc/contracts";
import type { CommandEnvelope, GameView } from "@dc/contracts";
import { HttpsError } from "firebase-functions/v2/https";
import type { Firestore } from "firebase-admin/firestore";
import type { CallableRequest } from "firebase-functions/v2/https";
import type { Principal } from "./api/principal";
import { bucket } from "./api/limits";
import type { LimitHandle } from "./api/limits";
import { RejectionError } from "./api/reject";
import { fingerprint } from "./api/fingerprint";
import { commandHandler, commandLimits } from "./command";
import type { CommandSeam } from "./command";
import type { CommandInput, CommandOutcome, Deps } from "./store";

// V8 to V10 (LLD 5 sections 5.1, 6.1, 7.3; API4, API5, API7): the handler mapping (`{run, db}` injected), the spectator
// branch and the limits builder. The wrapper half (strict output, `api.done.replay`, `invalidRequest()` logging) is in
// api/callable.test.ts; the HTTP half is functions/test-integration/command.test.ts.

const GAME = "g".repeat(20);
const HOST = "host-uid";
const SEAT = `seat:${GAME}:p_abcdef27`;
const uuid = () => crypto.randomUUID();
const view = (): GameView => (JSON.parse(readFileSync(join(import.meta.dir, "../../packages/contracts/fixtures/views/lobby__host.json"), "utf8")) as { view: GameView }).view;

const deps: Deps = { clock: () => 1_700_000_000_000, newSeed: () => "seed", mintId: () => "c_0000000000" };
const limits: LimitHandle = { refund: async () => {}, fail: async () => {} };
const req = {} as CallableRequest;

function envelope(type: CommandEnvelope["type"], payload: Record<string, unknown>, over: Record<string, unknown> = {}): CommandEnvelope {
  return CommandEnvelopeSchema.parse({ v: CONTRACT_V, gameId: GAME, idempotencyKey: uuid(), type, payload, ...over });
}

interface Stub { calls: CommandInput[]; seam: CommandSeam }
function stub(outcome: CommandOutcome): Stub {
  const calls: CommandInput[] = [];
  return { calls, seam: { run: async (_db, _deps, i) => { calls.push(i); return outcome; }, db: () => ({}) as Firestore } };
}

const asHost = (): Principal => ({ kind: "host", uid: HOST });
const asSeat = (): Principal => ({ kind: "seat", uid: SEAT, gameId: GAME, playerId: "p_abcdef27", authTime: 1, ep: 0 });
const asSpectator = (): Principal => ({ kind: "spectator", uid: "anon-uid" });

const run = (s: Stub, input: CommandEnvelope, principal: Principal = asHost()) => commandHandler(s.seam)({ input, principal, deps, limits, req });
const errorOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe("V8 handler mapping", () => {
  test("an accepted outcome is {ok:true, version, view, replay} and the run gets the Engine command, actor, key and fingerprint", async () => {
    const input = envelope("startGame", {});
    const s = stub({ kind: "accepted", version: 7, view: view(), replay: false });
    const body = await run(s, input);
    expect(body).toEqual({ ok: true, version: 7, view: view(), replay: false });
    expect(s.calls).toHaveLength(1);
    const call = s.calls[0]!;
    expect(call.gameId).toBe(GAME);
    expect(call.actor).toEqual({ kind: "user", uid: HOST });
    expect(call.idemKey).toBe(input.idempotencyKey);
    expect(JSON.parse(JSON.stringify(call.cmd))).toEqual({ type: "startGame" });
    expect(call.meta).toEqual({ fp: fingerprint("startGame", {}) });
  });

  test("a draft-only save passes its draftSeq through", async () => {
    const s = stub({ kind: "accepted", version: 3, view: view(), replay: false, draftSeq: 4 });
    const body = await run(s, envelope("saveDraft", { red: ["a"], green: [] }), asSeat());
    expect(body).toMatchObject({ ok: true, version: 3, replay: false, draftSeq: 4 });
  });

  test("a rejecting outcome is {ok:false, reason, detail?, version} with the decision version", async () => {
    const s = stub({ kind: "rejected", rejection: { code: "NOT_PLAYABLE", detail: "no_submissions" }, version: 7 });
    const body = await run(s, envelope("closeSubmissions", {}, { expectedVersion: 6 }));
    expect(body).toEqual({ ok: false, reason: "NOT_PLAYABLE", detail: "no_submissions", version: 7 });
  });

  test("deleting and a null view are internal failures, never a body", async () => {
    for (const outcome of [{ kind: "deleting" as const }, { kind: "accepted" as const, version: 1, view: null, replay: false }]) {
      const e = await errorOf(run(stub(outcome), envelope("startGame", {})));
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(HttpsError);
      expect(String((e as Error).message)).toMatch(/unreachable/i);
    }
  });

  test("a replay whose stored fingerprint differs is invalid-argument INVALID_REQUEST", async () => {
    const s = stub({ kind: "accepted", version: 5, view: view(), replay: true, meta: { fp: "000000000000" } });
    const e = (await errorOf(run(s, envelope("startGame", {})))) as HttpsError;
    expect(e).toBeInstanceOf(HttpsError);
    expect(e.code).toBe("invalid-argument");
    expect(e.message).toBe("INVALID_REQUEST");
    expect(e.details).toBeUndefined();
  });

  test("a replay with the same fingerprint is ok with replay true", async () => {
    const fp = fingerprint("startGame", {});
    const s = stub({ kind: "accepted", version: 5, view: view(), replay: true, meta: { fp } });
    const body = await run(s, envelope("startGame", {}));
    expect(body).toMatchObject({ ok: true, version: 5, replay: true });
  });
});

describe("V10 the spectator branch", () => {
  test("a spectator's non-castVote command is NOT_AUTHORIZED version 0 and never reaches the Engine", async () => {
    for (const input of [envelope("startGame", {}), envelope("saveDraft", { red: [], green: [] })]) {
      const s = stub({ kind: "accepted", version: 1, view: view(), replay: false });
      const e = (await errorOf(run(s, input, asSpectator()))) as RejectionError;
      expect(e).toBeInstanceOf(RejectionError);
      expect(e).toMatchObject({ reason: "NOT_AUTHORIZED", version: 0 });
      expect(s.calls).toHaveLength(0);
    }
  });

  test("a spectator's castVote reaches the Engine and returns its answer, never NOT_AUTHORIZED", async () => {
    const s = stub({ kind: "rejected", rejection: { code: "INVALID_ARGUMENT" }, version: 0 });
    const body = await run(s, envelope("castVote", { round: 1, submissionId: "c_aaaaaaaaaa" }), asSpectator());
    expect(body).toMatchObject({ ok: false, reason: "INVALID_ARGUMENT", version: 0 });
    expect(s.calls).toHaveLength(1);
  });
});

describe("V9 commandLimits", () => {
  const ctx = (o: { uid: string | null; provider: string; input: CommandEnvelope }): Parameters<typeof commandLimits>[0] => ({ db: {} as Firestore, uid: o.uid, provider: o.provider, input: o.input, ipHash: null });
  const kinds = async (input: CommandEnvelope, provider: string, uid = HOST): Promise<readonly string[]> => (await commandLimits(ctx({ uid, provider, input }))).map((s) => s.kind);

  test("an anonymous caller (including saveDraft) is vote_uid; saveDraft is draft_uid otherwise; everyone else cmd_uid", async () => {
    expect(await kinds(envelope("saveDraft", { red: [], green: [] }), "password")).toEqual(["draft_uid"]);
    // The anonymous provider is checked first: a refused spectator's saveDraft must spend the tighter 60/h vote bucket.
    expect(await kinds(envelope("saveDraft", { red: [], green: [] }), "anonymous")).toEqual(["vote_uid"]);
    expect(await kinds(envelope("castVote", { round: 1, submissionId: "c_aaaaaaaaaa" }), "anonymous")).toEqual(["vote_uid"]);
    expect(await kinds(envelope("startGame", {}), "custom")).toEqual(["cmd_uid"]);
    expect(await kinds(envelope("castVote", { round: 1, submissionId: "c_aaaaaaaaaa" }), "custom")).toEqual(["cmd_uid"]);
  });

  test("the spec is the bucket() row with the caller's uid as its raw key, never an IP", async () => {
    const input = envelope("startGame", {});
    const [spec] = await commandLimits(ctx({ uid: HOST, provider: "password", input }));
    expect(spec).toEqual(bucket("cmd_uid", HOST));
    expect(spec?.raw).toBe(HOST);
    expect(JSON.stringify(spec)).not.toMatch(/\d{1,3}(\.\d{1,3}){3}/);
    // No uid to key on (a guest never reaches `command`): the bucket is declared but skipped, so no counter is written.
    const [none] = await commandLimits(ctx({ uid: null, provider: "", input }));
    expect(none).toEqual(bucket("cmd_uid", null));
  });
});
