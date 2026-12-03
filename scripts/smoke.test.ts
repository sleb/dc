import { join } from "node:path";
import { expect, test } from "bun:test";
import * as smokeModule from "./smoke";
import { exitCodeFor, smoke, lookupUser } from "./smoke";
import type { CallResult, QueryResult, SmokeDeps } from "./smoke";
import { QUERIES } from "../functions/src/store/queries";
import type { DeclaredQuery } from "../functions/src/store/queries";
import { CONTRACT_V } from "../packages/contracts/src/version";

// V5 and V6 (issue #15): the post-deploy smoke decides pass or fail, so its mapping from what staging answers to an
// exit code is tested here without a network. Every dependency that would reach Google is injected.

const PROJECT = "deepcuts-staging";
const TOKEN = "debug-token-sentinel-1";
const MINTED = "minted-debug-token-sentinel-2";
const APP_CHECK = "app-check-token-sentinel-4";
const SIGNER = "fn-runtime@deepcuts-staging.iam.gserviceaccount.com";
const UID = "smoke-uid-sentinel-6";

const b64urlJson = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
const idTokenFor = (claims: Record<string, unknown>): string => `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson(claims)}.signature`;

type CallOptions = {
  env?: Record<string, string | undefined>;
  ping?: CallResult;
  noToken?: CallResult;
  minted?: string;
  appCheckToken?: string;
  registerError?: Error;
  exchangeError?: Error;
  deleteTokenError?: Error;
  /** Per query id: what the fake `runQuery` answers (default ok) or throws. */
  queries?: Record<string, QueryResult | Error>;
  lobby?: CallResult;
  lobbyNoToken?: CallResult;
  /** The nth (1-based) forged-XFF `rejoin` call; the default is the staging boundary, 11 misses then a lock. */
  rejoin?: (index: number, data: unknown) => CallResult;
  identity?: {
    uid?: string;
    now?: () => number;
    signBlob?: (signer: string, message: Uint8Array) => Promise<{ keyId: string; signature: Uint8Array }>;
    signIn?: (token: string, index: number) => Promise<{ idToken: string }>;
    disable?: (uid: string) => Promise<void>;
    lookup?: (uid: string) => Promise<{ disabled: boolean } | null>;
    delete?: (uid: string) => Promise<void>;
  };
};
type Options = CallOptions;

function harness(o: Options = {}) {
  const rec = {
    calls: [] as string[],
    bodies: [] as unknown[],
    registered: [] as string[],
    exchanges: [] as string[],
    tokenDeletes: 0,
    lines: [] as string[],
    queries: [] as string[],
    lobbyBodies: [] as unknown[],
    rejoinBodies: [] as unknown[],
    rejoinHeaders: [] as (Record<string, string> | undefined)[],
    signed: [] as { signer: string; message: Uint8Array }[],
    signIns: [] as string[],
    signInAppCheck: [] as string[],
    disables: [] as string[],
    lookups: [] as string[],
    deletes: [] as string[],
    events: [] as string[],
    keyIds: [] as string[],
  };
  const ok = (result: unknown): CallResult => ({ ok: true, result });
  // The staging model: Cloud Run appends the address it observed, and the limiter derives the bucket from the LAST
  // entry. The 11th miss is still NOT_FOUND; the 12th meets the lock. A first-entry limiter would see every forged
  // value as a new IP and never lock, which is exactly what S6 must catch.
  const realClient = "203.0.113.250";
  const rejoinCounts = new Map<string, number>();
  const deps: Partial<SmokeDeps> = {
    env: o.env ?? { APPCHECK_DEBUG_TOKEN: TOKEN },
    log: (line) => void rec.lines.push(line),
    mintToken: () => {
      rec.calls.push("mint");
      return o.minted ?? MINTED;
    },
    registerDebugToken: async (token) => {
      if (o.registerError) throw o.registerError;
      rec.registered.push(token);
      rec.calls.push("register");
      return async () => {
        if (o.deleteTokenError) throw o.deleteTokenError;
        rec.tokenDeletes += 1;
        rec.calls.push("unregister");
      };
    },
    exchangeDebugToken: async (debugToken) => {
      rec.exchanges.push(debugToken);
      if (o.exchangeError) throw o.exchangeError;
      return o.appCheckToken ?? APP_CHECK;
    },
    call: async (name, data, appCheckToken, headers) => {
      rec.calls.push(appCheckToken === undefined ? `${name}:no-token` : `${name}:token`);
      rec.bodies.push(data);
      if (appCheckToken !== undefined && appCheckToken !== (o.appCheckToken ?? APP_CHECK)) throw new Error(`call sent App Check token ${appCheckToken}`);
      if (name === "ping") {
        return appCheckToken === undefined ? (o.noToken ?? { ok: false, status: 401, code: "unauthenticated" }) : (o.ping ?? ok({ ok: true, node: "v22.23.2" }));
      }
      if (name === "lobbyInfo") {
        rec.lobbyBodies.push(data);
        return appCheckToken === undefined ? (o.lobbyNoToken ?? { ok: false, status: 401, code: "unauthenticated" }) : (o.lobby ?? ok({ ok: true, joinable: false, sv: CONTRACT_V }));
      }
      if (name === "rejoin") {
        const index = rec.rejoinBodies.length + 1;
        rec.rejoinBodies.push(data);
        rec.rejoinHeaders.push(headers);
        if (o.rejoin) return o.rejoin(index, data);
        // Staging: the 11th failure sets the lock and still answers NOT_FOUND; the 12th is refused.
        const received = `${headers?.["X-Forwarded-For"] ?? ""}, ${realClient}`;
        const derived = received.split(",").map((entry) => entry.trim()).filter(Boolean).at(-1) ?? "";
        const count = (rejoinCounts.get(derived) ?? 0) + 1;
        rejoinCounts.set(derived, count);
        return count <= 11
          ? ok({ ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V })
          : ok({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 60000, sv: CONTRACT_V });
      }
      throw new Error(`smoke called an unexpected callable: ${name}`);
    },
    runQuery: async (q: DeclaredQuery) => {
      rec.queries.push(q.id);
      const answer = o.queries?.[q.id];
      if (answer instanceof Error) throw answer;
      return answer ?? { ok: true };
    },
    newUid: () => {
      rec.events.push("uid");
      return o.identity?.uid ?? UID;
    },
    now: () => {
      rec.events.push("now");
      return o.identity?.now?.() ?? 1700000000 + rec.events.length;
    },
    signBlob: async (signer, message) => {
      rec.events.push("signblob");
      rec.signed.push({ signer, message });
      if (o.identity?.signBlob) return o.identity.signBlob(signer, message);
      const keyId = "key-id-sentinel";
      rec.keyIds.push(keyId);
      return { keyId, signature: new Uint8Array([1, 2, 3]) };
    },
    signInWithCustomToken: async (customToken, appCheckToken) => {
      rec.events.push("signin");
      rec.signIns.push(customToken);
      rec.signInAppCheck.push(appCheckToken);
      if (o.identity?.signIn) return o.identity.signIn(customToken, rec.signIns.length);
      if (rec.disables.length > 0) throw new Error("POST accounts:signInWithCustomToken answered 400 USER_DISABLED");
      return { idToken: idTokenFor({ uid: o.identity?.uid ?? UID, ep: 0 }) };
    },
    disableUser: async (uid) => {
      rec.events.push("disable");
      rec.disables.push(uid);
      if (o.identity?.disable) await o.identity.disable(uid);
    },
    lookupUser: async (uid) => {
      rec.events.push("lookup");
      rec.lookups.push(uid);
      if (o.identity?.lookup) return o.identity.lookup(uid);
      return rec.deletes.length > 0 ? null : { disabled: rec.disables.length > 0 };
    },
    deleteUser: async (uid) => {
      rec.events.push("delete");
      rec.deletes.push(uid);
      if (o.identity?.delete) await o.identity.delete(uid);
    },
  };
  return { deps, rec };
}

test("V5 ping with a token that returns ok on Node 22 and a tokenless rejection pass", async () => {
  const { deps, rec } = harness({ noToken: { ok: false, status: 401, code: "unauthenticated" } });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.calls.slice(0, 2)).toEqual(["ping:token", "ping:no-token"]);
  // The exact body: the wrapper's version gate answers CLIENT_OUTDATED without `v` (the mocked `call` used to hide it).
  expect(rec.bodies.slice(0, 2)).toEqual([{ v: CONTRACT_V }, { v: CONTRACT_V }]);
  expect(rec.lines).toContain("ping: ok (node v22.23.2)");
  expect(rec.lines).toContain("no App Check token: rejected (unauthenticated)");
});

test("V5 failed-precondition is accepted for the tokenless call, any other code is not", async () => {
  for (const code of ["failed-precondition", "unauthenticated"]) {
    const { deps } = harness({ noToken: { ok: false, status: 412, code } });
    expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  }
  for (const code of ["internal", "permission-denied", "invalid-argument"]) {
    const { deps } = harness({ noToken: { ok: false, status: 500, code } });
    const out = await smoke({ project: PROJECT, deps });
    expect(out.ok).toBe(false);
    expect(out.reasons.join(" ")).toContain(code);
  }
});

test("V5 a tokenless call that succeeds fails the run: App Check is not enforced", async () => {
  const { deps } = harness({ noToken: { ok: true, result: { ok: true, node: "v22.23.2" } } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("no App Check token");
});

test("V5 a ping failure, a ping that is not ok, and a Node that is not 22 each fail with one reason", async () => {
  const failures = await smoke({ project: PROJECT, deps: harness({ ping: { ok: false, status: 500, code: "internal" } }).deps });
  expect(failures.reasons).toHaveLength(1);
  expect(failures.reasons[0]).toContain("internal");

  const notOk = await smoke({ project: PROJECT, deps: harness({ ping: { ok: true, result: { ok: false, node: "v22.1.0" } } }).deps });
  expect(notOk.reasons[0]).toContain("ok: true");

  const node20 = await smoke({ project: PROJECT, deps: harness({ ping: { ok: true, result: { ok: true, node: "v20.11.1" } } }).deps });
  expect(node20.ok).toBe(false);
  expect(node20.reasons[0]).toContain("v20.11.1");
});

test("V6 APPCHECK_DEBUG_TOKEN is used as it is, and nothing is minted, registered or deleted", async () => {
  const { deps, rec } = harness();
  await smoke({ project: PROJECT, deps });
  expect(rec.registered).toEqual([]);
  expect(rec.tokenDeletes).toBe(0);
  expect(rec.calls).not.toContain("mint");
});

test("V6 otherwise a token is minted, registered through App Check, and deleted afterwards", async () => {
  const { deps, rec } = harness({ env: {} });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.registered).toEqual([MINTED]);
  expect(rec.tokenDeletes).toBe(1);
  expect(rec.lines).toContain("App Check debug token: registered for this run");
  expect(rec.lines).toContain("App Check debug token: deleted");
});

test("V6 the minted token is deleted even when a check fails", async () => {
  const { deps, rec } = harness({ env: {}, noToken: { ok: true, result: { ok: true, node: "v22.23.2" } } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(rec.tokenDeletes).toBe(1);
});

test("V6 the debug token is exchanged for an App Check token before any call, and the exchange failure fails the run", async () => {
  const { deps, rec } = harness({ env: {} });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.exchanges).toEqual([MINTED]);

  const failed = harness({ exchangeError: new Error("INVALID_DEBUG_TOKEN") });
  const out = await smoke({ project: PROJECT, deps: failed.deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("INVALID_DEBUG_TOKEN");
  expect(failed.rec.calls).not.toContain("ping:token");
});

test("V6 a registration failure names the fallback and fails before any call", async () => {
  const { deps, rec } = harness({ env: {}, registerError: new Error("PERMISSION_DENIED: appcheck.debugTokens.create") });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("APPCHECK_DEBUG_TOKEN");
  expect(out.reasons.join(" ")).toContain("PERMISSION_DENIED");
  expect(rec.calls).not.toContain("ping:token");
});

test("V6 a debug token that cannot be deleted fails the run", async () => {
  const { deps } = harness({ env: {}, deleteTokenError: new Error("RESOURCE_EXHAUSTED") });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("RESOURCE_EXHAUSTED");
});

test("V6 no token value is ever printed: not in the outcome lines and not in the failure reasons", async () => {
  const secrets = [TOKEN, MINTED, APP_CHECK];
  const assertClean = (text: string) => {
    for (const secret of secrets) expect(text).not.toContain(secret);
  };

  for (const env of [{ APPCHECK_DEBUG_TOKEN: TOKEN }, {}]) {
    const { deps, rec } = harness({ env });
    const out = await smoke({ project: PROJECT, deps });
    expect(out).toEqual({ ok: true, reasons: [] });
    assertClean(rec.lines.join("\n"));
    assertClean(out.reasons.join("\n"));
    expect(rec.lines).toContain("ping: ok (node v22.23.2)");
  }

  // The failure paths are the only ones that can print an error, and Google's messages can echo what we sent: each
  // error here carries the token, and both the stdout lines and the stderr reasons must still be clean.
  const cases: { opts: Options; name: string }[] = [
    { name: "register", opts: { env: {}, registerError: new Error(`POST debugTokens rejected token ${MINTED}`) } },
    { name: "exchange", opts: { env: {}, exchangeError: new Error(`INVALID_ARGUMENT for ${MINTED}`) } },
    { name: "delete", opts: { env: {}, deleteTokenError: new Error(`DELETE /v1/projects/p/apps/a/debugTokens/${MINTED} failed`) } },
    { name: "exchange-env-token", opts: { env: { APPCHECK_DEBUG_TOKEN: TOKEN }, exchangeError: new Error(`INVALID_ARGUMENT for ${TOKEN}`) } },
  ];
  for (const c of cases) {
    const { deps, rec } = harness(c.opts);
    const out = await smoke({ project: PROJECT, deps });
    expect(out.ok).toBe(false);
    assertClean(rec.lines.join("\n"));
    assertClean(out.reasons.join("\n"));
    expect(out.reasons.join("\n")).toContain("<redacted>");
  }
});

test("V6 exit code 0 for a pass and 1 for a failure, so the CI gate lands on the outcome", async () => {
  const passed = await smoke({ project: PROJECT, deps: harness().deps });
  expect(exitCodeFor(passed)).toBe(0);

  const failed = await smoke({ project: PROJECT, deps: harness({ noToken: { ok: true, result: { ok: true, node: "v22.23.2" } } }).deps });
  expect(exitCodeFor(failed)).toBe(1);

  const errored = await smoke({ project: PROJECT, deps: harness({ env: {}, registerError: new Error("PERMISSION_DENIED") }).deps });
  expect(exitCodeFor(errored)).toBe(1);
});

test("V5 the CLI rejects --diag (the diag callable was removed in #15) and any other unknown flag", () => {
  const at = (args: string[]) =>
    Bun.spawnSync(["bun", "scripts/smoke.ts", ...args], { cwd: join(import.meta.dir, ".."), stdin: "ignore" });
  const diag = at(["--project", PROJECT, "--diag"]);
  expect(diag.exitCode).toBe(2);
  expect(diag.stderr.toString()).toContain("unknown argument: --diag");
  const unknown = at(["--project", PROJECT, "--force"]);
  expect(unknown.exitCode).toBe(2);
  expect(unknown.stderr.toString()).toContain("--force");
});

test("V5 the CLI refuses to run without --project and on an unknown flag", () => {
  const at = (args: string[]) =>
    Bun.spawnSync(["bun", "scripts/smoke.ts", ...args], { cwd: join(import.meta.dir, ".."), stdin: "ignore" });
  const missing = at([]);
  expect(missing.exitCode).toBe(2);
  expect(missing.stderr.toString()).toContain("--project");
  const unknown = at(["--project", PROJECT, "--force"]);
  expect(unknown.exitCode).toBe(2);
  expect(unknown.stderr.toString()).toContain("--force");
});

// S1 and S2 (#32): the deployed indexes. The emulator ignores composite indexes, so the smoke runs every declared
// query (functions/src/store/queries.ts) against the deployed project; a missing index fails the deploy.

test("S1 the smoke runs every declared query, once each, in declaration order, and logs each", async () => {
  const { deps, rec } = harness();
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.queries).toEqual(QUERIES.map((q) => q.id));
  for (const q of QUERIES) expect(rec.lines).toContain(`query ${q.id}: ok`);
});

test("S1 a missing or building index (FAILED_PRECONDITION) is a hard failure naming the query", async () => {
  const { deps } = harness({ queries: { stuckDeletions: { ok: false, status: "FAILED_PRECONDITION", message: "The query requires an index." } } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons).toHaveLength(1);
  expect(out.reasons[0]).toContain("stuckDeletions");
  expect(out.reasons[0]).toContain("index");
  expect(out.reasons[0]).toContain("FAILED_PRECONDITION");
});

test("S1 PERMISSION_DENIED is a distinct failure naming the likely missing role, not an index", async () => {
  const { deps } = harness({ queries: { gamesByHost: { ok: false, status: "PERMISSION_DENIED", message: "Missing or insufficient permissions." } } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons).toHaveLength(1);
  expect(out.reasons[0]).toContain("gamesByHost");
  expect(out.reasons[0]).toContain("PERMISSION_DENIED");
  expect(out.reasons[0]).toContain("datastore.entities.list");
  expect(out.reasons[0]).not.toContain("missing or building index");
});

test("S1 any other error, and a thrown runQuery, fail the run too; the remaining queries still run", async () => {
  const { deps, rec } = harness({ queries: { waitingOn: { ok: false, status: "UNAVAILABLE", message: "try later" }, seatBySecret: new Error("network down") } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons).toHaveLength(2);
  expect(out.reasons.join(" ")).toContain("waitingOn");
  expect(out.reasons.join(" ")).toContain("UNAVAILABLE");
  expect(out.reasons.join(" ")).toContain("seatBySecret");
  expect(out.reasons.join(" ")).toContain("network down");
  expect(rec.queries).toEqual(QUERIES.map((q) => q.id));
});

test("S1 the queries run even when the App Check part fails (they do not depend on it)", async () => {
  const { deps, rec } = harness({ exchangeError: new Error("INVALID_DEBUG_TOKEN") });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(rec.queries).toEqual(QUERIES.map((q) => q.id));
});

// S2: the real runQuery, against a fake fetch.
type Sent = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> };
const ACCESS = "access-token-sentinel-5";
function fakeFetch(answer: { status: number; body: unknown }) {
  const sent: Sent[] = [];
  const f = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    sent.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { sent, f };
}
const byId = (id: string) => {
  const q = QUERIES.find((x) => x.id === id);
  if (!q) throw new Error(`no query ${id}`);
  return q;
};

test("S2 runQueryRest posts a structured query with limit 1 to the Firestore REST runQuery, bearer token in the header", async () => {
  const { sent, f } = fakeFetch({ status: 200, body: [{ readTime: "2026-01-01T00:00:00Z" }] });
  const run = smokeModule.runQueryRest(PROJECT, { fetch: f, token: async () => ACCESS });
  expect(await run(byId("identityCleanup"))).toEqual({ ok: true });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.method).toBe("POST");
  expect(sent[0]?.url).toBe(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`);
  expect(sent[0]?.headers["Authorization"]).toBe(`Bearer ${ACCESS}`);
  expect(sent[0]?.body).toEqual({
    structuredQuery: {
      from: [{ collectionId: "outbox", allDescendants: true }],
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            { fieldFilter: { field: { fieldPath: "topic" }, op: "EQUAL", value: { stringValue: "identity" } } },
            { unaryFilter: { field: { fieldPath: "notifDoneAt" }, op: "IS_NULL" } },
            { fieldFilter: { field: { fieldPath: "at" }, op: "LESS_THAN", value: { integerValue: "0" } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: "at" }, direction: "ASCENDING" }],
      limit: 1,
    },
  });
});

test("S2 a subcollection query goes to a probe parent document; one filter is not wrapped; no where when there is none", async () => {
  const { sent, f } = fakeFetch({ status: 200, body: [{ readTime: "2026-01-01T00:00:00Z" }] });
  const run = smokeModule.runQueryRest(PROJECT, { fetch: f, token: async () => ACCESS });
  await run(byId("seatBySecret"));
  await run(byId("roundsByNumber"));
  expect(sent[0]?.url).toBe(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/games/smoke-probe:runQuery`);
  expect(sent[0]?.body).toEqual({
    structuredQuery: {
      from: [{ collectionId: "seats", allDescendants: false }],
      where: { fieldFilter: { field: { fieldPath: "secretHash" }, op: "EQUAL", value: { stringValue: "probe" } } },
      limit: 1,
    },
  });
  expect(sent[1]?.body).toEqual({
    structuredQuery: { from: [{ collectionId: "rounds", allDescendants: false }], orderBy: [{ field: { fieldPath: "round" }, direction: "ASCENDING" }], limit: 1 },
  });
});

test("S2 an API error maps to its status, and the access token never appears in what comes back", async () => {
  const { f } = fakeFetch({ status: 400, body: { error: { code: 400, status: "FAILED_PRECONDITION", message: `The query requires an index (token ${ACCESS})` } } });
  const run = smokeModule.runQueryRest(PROJECT, { fetch: f, token: async () => ACCESS });
  const out = await run(byId("gamesByHost"));
  expect(out.ok).toBe(false);
  if (!out.ok) {
    expect(out.status).toBe("FAILED_PRECONDITION");
    expect(out.message).not.toContain(ACCESS);
    expect(out.message).toContain("<redacted>");
  }
});

test("S2 a token failure throws without a token value", async () => {
  const { f } = fakeFetch({ status: 200, body: [] });
  const run = smokeModule.runQueryRest(PROJECT, { fetch: f, token: async () => Promise.reject(new Error("no access token")) });
  await expect(run(byId("gamesByHost"))).rejects.toThrow("no access token");
});

test("S2 a null value under any operator but == is refused, not rewritten to another filter", () => {
  const q = { ...byId("outboxRedrive"), where: [{ field: "processedAt", op: "<" as const, value: null }] };
  expect(() => smokeModule.structuredQuery(q)).toThrow("outboxRedrive");
  expect(() => smokeModule.structuredQuery(byId("outboxRedrive"))).not.toThrow();
});

// S3 to S10 (#44): the staging probes the emulator cannot make. `lobbyInfo` proves the pre-join path is callable with a
// real App Check token and refused without one; the forged-X-Forwarded-For probe proves the limiter derives the address
// from the last entry Cloud Run appends, not from the client-controlled leftmost one (LLD 5 sections 7.2 and 10.5).

const okResult = (result: unknown): CallResult => ({ ok: true, result });
const ROOM_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

test("S3 lobbyInfo with the token is ok:true, joinable:false, with exactly {v, target:{code}} and a code that is random, not fixed", async () => {
  // Three runs: a hard-coded code (the pre-#44 `BBBB`) collides with a real game and accumulates `code_code`, so the
  // property under test is that every run draws a fresh code, not merely that the code uses the alphabet.
  const codes: string[] = [];
  for (let run = 0; run < 3; run += 1) {
    const { deps, rec } = harness();
    expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
    expect(rec.lobbyBodies).toHaveLength(2);
    const [withToken, withoutToken] = rec.lobbyBodies as { v: number; target: { code: string } }[];
    expect(withToken).toEqual(withoutToken);
    if (!withToken) throw new Error("no lobbyInfo body");
    const body = withToken;
    expect(body.v).toBe(CONTRACT_V);
    expect(Object.keys(body).sort()).toEqual(["target", "v"]);
    expect(Object.keys(body.target)).toEqual(["code"]);
    expect(body.target.code).toMatch(ROOM_CODE);
    expect(body.target.code).not.toBe("BBBB");
    expect(rec.lines).toContain("lobbyInfo: ok (joinable false)");
    codes.push(body.target.code);
  }
  expect(new Set(codes).size).toBeGreaterThan(1);
});

test("S4 the same lobbyInfo without an App Check token is rejected in TOKENLESS_CODES; success fails the run", async () => {
  for (const code of ["unauthenticated", "failed-precondition"]) {
    const { deps, rec } = harness({ lobbyNoToken: { ok: false, status: 401, code } });
    expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
    expect(rec.lines).toContain(`lobbyInfo without App Check token: rejected (${code})`);
  }

  const succeeded = harness({ lobbyNoToken: okResult({ ok: true, joinable: false, sv: CONTRACT_V }) });
  const out = await smoke({ project: PROJECT, deps: succeeded.deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("lobbyInfo");
  expect(out.reasons.join(" ")).toContain("no App Check token");

  const wrong = harness({ lobbyNoToken: { ok: false, status: 500, code: "internal" } });
  const other = await smoke({ project: PROJECT, deps: wrong.deps });
  expect(other.ok).toBe(false);
  expect(other.reasons.join(" ")).toContain("internal");
});

test("S5 a body rejection from lobbyInfo (for example RATE_LIMITED) fails the run, naming the reason", async () => {
  const { deps, rec } = harness({ lobby: okResult({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 1000, sv: CONTRACT_V }) });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons).toHaveLength(1);
  expect(out.reasons[0]).toContain("RATE_LIMITED");
  expect(rec.calls.filter((c) => c.startsWith("lobbyInfo:"))).toHaveLength(1);
});

test("S6 the forged-X-Forwarded-For probe makes 12 rejoin calls on one game, distinct leftmost entries, 11 misses and a lock", async () => {
  const { deps, rec } = harness();
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });

  expect(rec.rejoinBodies).toHaveLength(12);
  const bodies = rec.rejoinBodies as { v: number; gameId: string; secret: string }[];
  const first = bodies[0];
  if (!first) throw new Error("no rejoin body");
  for (const b of bodies) expect(b).toEqual(first);
  expect(first.v).toBe(CONTRACT_V);
  expect(first.gameId).toMatch(/^[A-Za-z0-9]{20}$/);
  // 22 base64url characters: the secret takes the hash path, not the malformed-input path.
  expect(first.secret).toMatch(/^[A-Za-z0-9_-]{22}$/);

  const forged = rec.rejoinHeaders.map((h) => h?.["X-Forwarded-For"] ?? "");
  expect(new Set(forged).size).toBe(12);
  for (const value of forged) {
    expect(value).not.toBe("");
    // One entry each: the forged value is the leftmost one the client can set. Cloud Run appends the real address.
    expect(value).not.toContain(",");
  }
  expect(rec.calls.filter((c) => c === "rejoin:token")).toHaveLength(12);
  expect(rec.lines.some((l) => l.includes("forged X-Forwarded-For probe: ok"))).toBe(true);
});

test("S7 a 12th call that is NOT_FOUND fails, naming the last-entry assumption and the no-append alternative", async () => {
  const { deps } = harness({ rejoin: () => okResult({ ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V }) });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  const text = out.reasons.join(" ");
  expect(text).toContain("12");
  expect(text.toLowerCase()).toContain("last");
  expect(text).toContain("X-Forwarded-For");
  expect(text.toLowerCase()).toContain("append");
});

test("S8 a call before the 12th that is already RATE_LIMITED is one inconclusive line, no reason, and no further calls", async () => {
  const first = harness({ rejoin: () => okResult({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 60000, sv: CONTRACT_V }) });
  const out = await smoke({ project: PROJECT, deps: first.deps });
  expect(out).toEqual({ ok: true, reasons: [] });
  expect(first.rec.rejoinBodies).toHaveLength(1);
  expect(first.rec.lines.filter((l) => l.includes("inconclusive"))).toHaveLength(1);

  // A partial bucket from a run that failed part-way (or shared-runner traffic) locks before call 12: that is a
  // residual count, not the front-end assumption failing.
  const residual = harness({
    rejoin: (index) => okResult({ ok: false, reason: index === 5 ? "RATE_LIMITED" : "NOT_FOUND", version: 0, retryAfterMs: 60000, sv: CONTRACT_V }),
  });
  const partial = await smoke({ project: PROJECT, deps: residual.deps });
  expect(partial).toEqual({ ok: true, reasons: [] });
  expect(residual.rec.rejoinBodies).toHaveLength(5);
  const lines = residual.rec.lines.filter((l) => l.includes("inconclusive"));
  expect(lines).toHaveLength(1);
  expect((lines[0] ?? "").toLowerCase()).toContain("residual");
});

test("S9 any of calls 1 to 11 not NOT_FOUND fails the run", async () => {
  const { deps, rec } = harness({
    rejoin: (index) => okResult({ ok: false, reason: index === 5 ? "INVALID_ARGUMENT" : "NOT_FOUND", version: 0, sv: CONTRACT_V }),
  });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("INVALID_ARGUMENT");
  expect(rec.rejoinBodies).toHaveLength(5);
});

test("S10 the probe is bounded: exactly 12 calls, no retry loop", async () => {
  const { deps, rec } = harness();
  await smoke({ project: PROJECT, deps });
  expect(rec.rejoinBodies).toHaveLength(12);
  expect(rec.calls.filter((c) => c.startsWith("rejoin:"))).toHaveLength(12);
});

// S11 to S15 (#44): the signer-gated identity probe. It mints a custom token with `signBlob` through the ambient
// credential, signs in, asserts `ep`, disables the user, refuses a fresh sign-in and deletes the user in a `finally`.

const identityEnv = { APPCHECK_DEBUG_TOKEN: TOKEN, SMOKE_IDENTITY_SIGNER: SIGNER };
const decodeSegment = (segment: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<string, unknown>;

test("S11 the identity probe mints, signs in, checks ep, disables, refuses a fresh sign-in and finds the user gone", async () => {
  const { deps, rec } = harness({ env: identityEnv });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });

  expect(rec.signed).toHaveLength(2);
  expect(rec.signed[0]?.signer).toBe(SIGNER);
  const [headerSeg, payloadSeg] = Buffer.from(rec.signed[0]?.message ?? new Uint8Array()).toString("utf8").split(".");
  if (!headerSeg || !payloadSeg) throw new Error("the signing input is not two JWT segments");
  expect(decodeSegment(headerSeg)).toEqual({ alg: "RS256", typ: "JWT" });
  const payload = decodeSegment(payloadSeg);
  expect(payload["iss"]).toBe(SIGNER);
  expect(payload["sub"]).toBe(SIGNER);
  expect(payload["aud"]).toBe("https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
  expect(payload["uid"]).toBe(UID);
  expect(payload["claims"]).toEqual({ ep: 0 });
  expect(typeof payload["iat"]).toBe("number");
  expect(Number(payload["exp"]) - Number(payload["iat"])).toBe(3600);

  expect(rec.signIns).toHaveLength(2);
  expect(rec.signIns[0]).not.toBe(rec.signIns[1]);
  expect(rec.disables).toEqual([UID]);
  expect(rec.deletes).toEqual([UID]);
  expect(rec.lookups).toEqual([UID]);

  const event = (name: string): number => rec.events.indexOf(name);
  expect(event("disable")).toBeGreaterThan(event("signin"));
  expect(event("delete")).toBeGreaterThan(rec.events.lastIndexOf("signin"));
  expect(event("lookup")).toBeGreaterThan(event("delete"));
  expect(rec.lines.some((l) => l.includes("identity probe: ok"))).toBe(true);
  expect(rec.lines.join("\n")).not.toContain(UID);
  expect(rec.lines.join("\n")).not.toContain(rec.signIns[0] ?? "");
});

test("S11 an ID token whose ep claim is not 0 fails the probe", async () => {
  const { deps, rec } = harness({
    env: identityEnv,
    identity: {
      signIn: async (_token, index) => {
        if (index === 1) return { idToken: idTokenFor({ uid: UID, ep: 1 }) };
        throw new Error("USER_DISABLED");
      },
    },
  });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("ep");
  expect(rec.deletes).toEqual([UID]);
});

test("S12 without SMOKE_IDENTITY_SIGNER nothing is minted or called: one skip line and no failure", async () => {
  const { deps, rec } = harness();
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.signed).toEqual([]);
  expect(rec.signIns).toEqual([]);
  expect(rec.disables).toEqual([]);
  expect(rec.deletes).toEqual([]);
  expect(rec.lines.filter((l) => l.includes("identity probe: skipped (SMOKE_IDENTITY_SIGNER unset)"))).toHaveLength(1);
});

test("S13 a failure mid-probe still deletes the user and the App Check debug token", async () => {
  const disabled = harness({ env: { SMOKE_IDENTITY_SIGNER: SIGNER }, identity: { disable: async () => Promise.reject(new Error("disable boom")) } });
  const out = await smoke({ project: PROJECT, deps: disabled.deps });
  expect(out.ok).toBe(false);
  expect(out.reasons.join(" ")).toContain("disable boom");
  expect(disabled.rec.deletes).toEqual([UID]);
  expect(disabled.rec.tokenDeletes).toBe(1);

  const refused = harness({
    env: { SMOKE_IDENTITY_SIGNER: SIGNER },
    identity: {
      signIn: async (_token, index) => {
        if (index === 1) return { idToken: idTokenFor({ uid: UID, ep: 0 }) };
        throw new Error("INTERNAL");
      },
    },
  });
  const second = await smoke({ project: PROJECT, deps: refused.deps });
  expect(second.ok).toBe(false);
  expect(second.reasons.join(" ")).toContain("INTERNAL");
  expect(refused.rec.deletes).toEqual([UID]);
  expect(refused.rec.tokenDeletes).toBe(1);
});

test("S13 a first sign-in that may have created the user still deletes it, even when the response is unusable", async () => {
  // The account exists server-side as soon as the sign-in is attempted: a 2xx without `idToken` and a dropped
  // connection both leave a user whose deletion the old `created` flag skipped.
  for (const boom of ["signInWithCustomToken returned no idToken", "fetch failed: connection reset"]) {
    const unusable = harness({
      env: { SMOKE_IDENTITY_SIGNER: SIGNER },
      identity: { signIn: async () => Promise.reject(new Error(boom)) },
    });
    const out = await smoke({ project: PROJECT, deps: unusable.deps });
    expect(out.ok).toBe(false);
    expect(out.reasons.join(" ")).toContain(boom.slice(0, 20));
    expect(unusable.rec.deletes).toEqual([UID]);
    expect(unusable.rec.lookups).toEqual([UID]);
    expect(unusable.rec.tokenDeletes).toBe(1);
  }
});

test("S14 a failed delete fails the run, with the uid redacted", async () => {
  const { deps } = harness({ env: { SMOKE_IDENTITY_SIGNER: SIGNER }, identity: { delete: async (uid) => Promise.reject(new Error(`batchDelete ${uid} failed`)) } });
  const out = await smoke({ project: PROJECT, deps });
  expect(out.ok).toBe(false);
  const text = out.reasons.join(" ");
  expect(text).toContain("delete");
  expect(text).toContain("<redacted>");
  expect(text).not.toContain(UID);
});

test("S15 JWT assembly is base64url and pure: no locally computed signature and no token in any message", async () => {
  const { deps, rec } = harness({ env: identityEnv });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });

  const signingInput = Buffer.from(rec.signed[0]?.message ?? new Uint8Array()).toString("utf8");
  const [headerSeg, payloadSeg] = signingInput.split(".");
  for (const segment of [headerSeg ?? "", payloadSeg ?? ""]) {
    expect(segment).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(segment).not.toContain("=");
  }
  expect(rec.keyIds).toEqual(["key-id-sentinel", "key-id-sentinel"]);
  const token = rec.signIns[0] ?? "";
  const parts = token.split(".");
  expect(parts).toHaveLength(3);
  // The signature is the injected signBlob bytes, not something computed locally.
  expect(parts[2]).toBe(Buffer.from([1, 2, 3]).toString("base64url"));

  const leak = harness({
    env: identityEnv,
    identity: {
      signIn: async (customToken) => Promise.reject(new Error(`accounts:signInWithCustomToken refused ${customToken}`)),
    },
  });
  const out = await smoke({ project: PROJECT, deps: leak.deps });
  expect(out.ok).toBe(false);
  const printed = [...leak.rec.lines, ...out.reasons].join("\n");
  expect(printed).not.toContain(leak.rec.signIns[0] ?? "");
  expect(printed).toContain("<redacted>");
});

test("S16 both identity sign-ins send the App Check token, because Identity Toolkit is App Check-enforced", async () => {
  const { deps, rec } = harness({ env: identityEnv });
  expect(await smoke({ project: PROJECT, deps })).toEqual({ ok: true, reasons: [] });
  expect(rec.signIns).toHaveLength(2);
  expect(rec.signInAppCheck).toEqual([APP_CHECK, APP_CHECK]);
  // The header the real sign-in sets; the debug token would be rejected, so it must be the exchanged JWT.
  expect(smokeModule.signInHeaders(APP_CHECK)).toEqual({ "X-Firebase-AppCheck": APP_CHECK });

  const failed = harness({ env: identityEnv, exchangeError: new Error("INVALID_DEBUG_TOKEN") });
  const out = await smoke({ project: PROJECT, deps: failed.deps });
  expect(out.ok).toBe(false);
  expect(failed.rec.signIns).toEqual([]);
  expect(failed.rec.lines.some((l) => l.includes("identity probe: skipped (no App Check token"))).toBe(true);
});

// The field differs per method: `accounts:lookup` takes `localId`, `accounts:batchDelete` takes `localIds`. With the wrong
// one the lookup sees no selector and answers 400 MISSING_ID_TOKEN (seen on the first live probe).
test("S15 the admin lookup selects the user by localId", async () => {
  const bodies: unknown[] = [];
  const lookup = lookupUser(PROJECT, {
    headers: async () => ({ Authorization: "Bearer test", "x-goog-user-project": PROJECT }),
    request: async (_url, init) => (bodies.push(init?.body), {}),
  });
  expect(await lookup("smoke-uid")).toBeNull();
  expect(bodies).toEqual([{ localId: ["smoke-uid"] }]);
});
