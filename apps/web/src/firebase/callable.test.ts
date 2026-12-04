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

// T1 (#48): the callables of LLD 7 section 5.1 parse leniently; the ones no screen calls yet stay strict until 5.7.
test("T1 an added field passes the eight loose callables and fails the others", async () => {
  const ok = { ok: true, playerId: "p_abcdefgh", customToken: "t", sv: 1, added: 1 };
  expect(await callCallable("rejoin", { gameId: G, secret: "s" }, deps(async () => ok))).toEqual(ok as never);
  const profile = { ok: false, reason: "NEW", version: 0, sv: 2 };
  expect(await callCallable("hostProfile", {}, deps(async () => profile))).toEqual(profile as never);
  const strict = callCallable("deleteGame", { gameId: G, idempotencyKey: "k" }, deps(async () => ({ ok: true, deleting: true, sv: 1, added: 1 })));
  expect(strict).rejects.toMatchObject({ code: "invalid_response" });
});
