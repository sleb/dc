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
