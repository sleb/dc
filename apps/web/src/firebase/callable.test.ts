import { expect, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { callCallable, CallError, type CallDeps } from "./callable";

const G = "AbCdEfGhIjKlMnOpQrSt";
const deps = (result: () => Promise<unknown>, seen: unknown[] = []): CallDeps => ({ call: async (name, payload) => (seen.push([name, payload]), result()) });

test("callCallable adds v, parses the response with the contract schema, and throws a typed CallError otherwise", async () => {
  const seen: unknown[] = [];
  const ok = { ok: true as const, playerId: "p_abcdefgh", customToken: "t", sv: 1 };
  expect(await callCallable("rejoin", { gameId: G, secret: "s" }, deps(async () => ok, seen))).toEqual(ok);
  expect(seen).toEqual([["rejoin", { v: CONTRACT_V, gameId: G, secret: "s" }]]);
  const bad = callCallable("rejoin", { gameId: G, secret: "s" }, deps(async () => ({ nonsense: 1 })));
  expect(bad).rejects.toMatchObject({ code: "invalid_response" });
  const down = callCallable("rejoin", { gameId: G, secret: "s" }, deps(async () => { throw Object.assign(new Error("x"), { code: "functions/unavailable", details: { reason: "d" } }); }));
  expect(down).rejects.toBeInstanceOf(CallError);
  expect(down).rejects.toMatchObject({ code: "functions/unavailable", details: { reason: "d" } });
});

test("T13 `command` parses leniently (LLD 5 section 2.6)", async () => {
  const view = { kind: "departed", audience: "departed", gameId: G, version: 4, reason: "evicted", added: 1 };
  const send = (body: unknown) => callCallable("command", { gameId: G, idempotencyKey: "k", type: "leave", expectedVersion: undefined, payload: {} }, deps(async () => body));
  const ok = { ok: true, version: 4, view, replay: false, sv: 2, added: "x" };
  expect(await send(ok)).toEqual(ok as never);
  const no = { ok: false, reason: "SOMETHING_NEW", version: 4, detail: "odd", sv: 2, added: "x" };
  expect(await send(no)).toEqual(no as never);
  expect(send({ ok: true, sv: 1 })).rejects.toMatchObject({ code: "invalid_response" });
});

// A5 (5.8, #52): every parsed response feeds its `sv` to the soft-version callback; an absent or non-numeric one is ignored
// and a response that fails to parse reports nothing.
test("A5 onVersion sees each parsed response's sv and never sees an unparseable one", async () => {
  const seen: unknown[] = [];
  const withVersion = { call: async () => ({ ok: true, playerId: "p_abcdefgh", customToken: "t", sv: 9 }), onVersion: (sv: unknown) => void seen.push(sv) };
  await callCallable("rejoin", { gameId: G, secret: "s" }, withVersion);
  expect(seen).toEqual([9]);
  const absent = { call: async () => ({ ok: true, playerId: "p_abcdefgh", customToken: "t" }), onVersion: (sv: unknown) => void seen.push(sv) };
  await expect(callCallable("rejoin", { gameId: G, secret: "s" }, absent) as Promise<unknown>).rejects.toMatchObject({ code: "invalid_response" });
  expect(seen).toEqual([9]);
});

// T1 (5.7, #51): `deleteGame` and `reissueRejoinLink` parse leniently too; the strict server pairs still refuse an added field.
test("T1 an added field passes every loose callable the web calls", async () => {
  const ok = { ok: true, playerId: "p_abcdefgh", customToken: "t", sv: 1, added: 1 };
  expect(await callCallable("rejoin", { gameId: G, secret: "s" }, deps(async () => ok))).toEqual(ok as never);
  const profile = { ok: false, reason: "NEW", version: 0, sv: 2 };
  expect(await callCallable("hostProfile", {}, deps(async () => profile))).toEqual(profile as never);
  const deleted = { ok: true, deleting: true, sv: 1, added: 1 };
  expect(await callCallable("deleteGame", { gameId: G, idempotencyKey: "k" }, deps(async () => deleted))).toEqual(deleted as never);
  const reissued = { ok: true, rejoinUrl: "u", sv: 1, added: 1 };
  expect(await callCallable("reissueRejoinLink", { gameId: G, playerId: "p_abcdefgh" }, deps(async () => reissued))).toEqual(reissued as never);
});
