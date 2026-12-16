import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as stagingClient from "./staging-client";

// SC1 to SC11 (#188): the shared App Check token helpers must redact every identifier a vendor error can echo, bound every
// token call (including cleanup listing and the async gcloud header spawn) with a deadline that aborts it, and leave no
// timer behind. A fake fetch observes the AbortSignal; a fake `gcloud` on PATH avoids spawning the real CLI.

const PROJECT = "deepcuts-staging";
const PROJECT_NUMBER = "123456789012";
const APP_ID = `1:${PROJECT_NUMBER}:web:app-sentinel-8`;
const APP_SUFFIX = "web:app-sentinel-8";
const RESOURCE_ID = "sentinel-resource-id-3";
const DEBUG_TOKEN = "sentinel-debug-token-1";
const APP_CHECK_TOKEN = "sentinel-appcheck-token-4";
const CREATED_NAME = `projects/${PROJECT_NUMBER}/apps/${APP_ID}/debugTokens/${RESOURCE_ID}`;
const ADMIN_HEADERS = { Authorization: "Bearer fake-admin-token", "x-goog-user-project": PROJECT };
const ALL_SENTINELS = [DEBUG_TOKEN, CREATED_NAME, RESOURCE_ID, APP_ID, APP_SUFFIX, PROJECT_NUMBER];

const fakeRoot = mkdtempSync(join(tmpdir(), "staging-client-"));
const fakeBin = join(fakeRoot, "bin");
const fakeState = join(fakeRoot, "state");
mkdirSync(fakeBin, { recursive: true });
mkdirSync(fakeState, { recursive: true });
copyFileSync(join(import.meta.dir, "fixtures/fake-gcloud.sh"), join(fakeBin, "gcloud"));
chmodSync(join(fakeBin, "gcloud"), 0o755);
const originalPath = process.env["PATH"] ?? "";
const originalFakeState = process.env["FAKE_GCLOUD_STATE"];
process.env["PATH"] = `${fakeBin}:${originalPath}`;
process.env["FAKE_GCLOUD_STATE"] = fakeState;
afterAll(() => {
  process.env["PATH"] = originalPath;
  if (originalFakeState === undefined) delete process.env["FAKE_GCLOUD_STATE"];
  else process.env["FAKE_GCLOUD_STATE"] = originalFakeState;
  rmSync(fakeRoot, { recursive: true, force: true });
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown; signal: AbortSignal | undefined };
type Handler = (sent: Sent) => Promise<Response> | Response;

async function withFetch<T>(handler: Handler, run: (sent: Sent[]) => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const raw = typeof init?.body === "string" ? init.body : undefined;
    let body: unknown;
    if (raw !== undefined) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const record: Sent = { url: String(input), method, headers: (init?.headers ?? {}) as Record<string, string>, body, signal: init?.signal ?? undefined };
    sent.push(record);
    return await handler(record);
  }) as typeof fetch;
  try {
    return await run(sent);
  } finally {
    globalThis.fetch = realFetch;
  }
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

async function beforeDeadline<T>(promise: Promise<T>, ms = 1000): Promise<{ settled: true; value: T } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms);
  });
  const outcome = await Promise.race([promise.then((value) => ({ settled: true as const, value })), timeout]);
  if (timer !== undefined) clearTimeout(timer);
  return outcome;
}

const hang = (signal: AbortSignal | undefined): Promise<Response> =>
  new Promise<Response>((_, reject) => {
    if (signal === undefined) return;
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });

function spyTimers(): { active: () => number; restore: () => void } {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const active = new Set<ReturnType<typeof setTimeout>>();
  const fakeSetTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const id = realSetTimeout(...args);
    active.add(id);
    return id;
  }) as typeof setTimeout;
  const fakeClearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    active.delete(id);
    realClearTimeout(id);
  }) as typeof clearTimeout;
  globalThis.setTimeout = fakeSetTimeout;
  globalThis.clearTimeout = fakeClearTimeout;
  return {
    active: () => active.size,
    restore: () => {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

const webApp = (): Response => json({ apps: [{ appId: APP_ID }] });

test("SC1 redact replaces every value longest-first so a full name goes before its parts and duplicates are harmless", () => {
  const error = new Error(
    `DELETE /v1/${CREATED_NAME} failed: token ${DEBUG_TOKEN}, app ${APP_ID}, resource ${RESOURCE_ID}, project ${PROJECT_NUMBER}`,
  );
  const out = stagingClient.redact(error, PROJECT_NUMBER, RESOURCE_ID, APP_ID, DEBUG_TOKEN, CREATED_NAME, "", DEBUG_TOKEN);
  expect(out).toBe("DELETE /v1/<redacted> failed: token <redacted>, app <redacted>, resource <redacted>, project <redacted>");
  for (const sentinel of ALL_SENTINELS) expect(out).not.toContain(sentinel);
});

test("SC2 a failed delete redacts the debug token, resource name, resource id, app id and project number", async () => {
  const handler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.endsWith("/debugTokens") && sent.method === "POST") return json({ name: CREATED_NAME });
    if (sent.method === "DELETE") {
      return json(
        { error: { status: "NOT_FOUND", message: `Debug token ${DEBUG_TOKEN} resource ${RESOURCE_ID} for app ${APP_ID} in project ${PROJECT_NUMBER} not found (${CREATED_NAME})` } },
        404,
      );
    }
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const failure = await withFetch(handler, async () => {
    const release = await stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 500, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN);
    return await settle(release());
  });
  expect(failure.ok).toBe(false);
  if (failure.ok) return;
  const text = errorMessage(failure.error);
  for (const sentinel of ALL_SENTINELS) expect(text).not.toContain(sentinel);
  expect(text).toContain("<redacted>");
});

test("SC3 failed register and exchange redact the debug token, app id and project number", async () => {
  const registerHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.endsWith("/debugTokens") && sent.method === "POST") {
      return json({ error: { status: "PERMISSION_DENIED", message: `debugTokens.create denied for token ${DEBUG_TOKEN} app ${APP_ID} project ${PROJECT_NUMBER}` } }, 403);
    }
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const registered = await withFetch(registerHandler, async () => await settle(stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 500, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN)));
  expect(registered.ok).toBe(false);
  if (!registered.ok) {
    const text = errorMessage(registered.error);
    for (const sentinel of [DEBUG_TOKEN, APP_ID, APP_SUFFIX, PROJECT_NUMBER]) expect(text).not.toContain(sentinel);
    expect(text).toContain("<redacted>");
  }

  const exchangeHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.includes(":exchangeDebugToken")) {
      return json({ error: { status: "UNAUTHENTICATED", message: `exchange denied for token ${DEBUG_TOKEN} app ${APP_ID} project ${PROJECT_NUMBER}` } }, 401);
    }
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const exchanged = await withFetch(exchangeHandler, async () => await settle(stagingClient.exchangeDebugToken(PROJECT, { deadlineMs: 500, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN)));
  expect(exchanged.ok).toBe(false);
  if (!exchanged.ok) {
    const text = errorMessage(exchanged.error);
    for (const sentinel of [DEBUG_TOKEN, APP_ID, APP_SUFFIX, PROJECT_NUMBER]) expect(text).not.toContain(sentinel);
    expect(text).toContain("<redacted>");
  }
});

test("SC4 request passes its signal to fetch", async () => {
  const controller = new AbortController();
  await withFetch(
    (sent) => {
      expect(sent.signal).toBe(controller.signal);
      return json({ ok: true });
    },
    async () => {
      expect(await stagingClient.request("https://example.test/x", { signal: controller.signal })).toEqual({ ok: true });
    },
  );
});

test("SC5 register, exchange and delete calls time out at the deadline and abort the fetch signal", async () => {
  const registerHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.endsWith("/debugTokens") && sent.method === "POST") return hang(sent.signal);
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const registered = await withFetch(registerHandler, async (sent) => {
    const call = settle(stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 25, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN));
    const outcome = await beforeDeadline(call);
    return { outcome, sent };
  });
  expect(registered.outcome.settled).toBe(true);
  if (!registered.outcome.settled) return;
  const registerResult = registered.outcome.value;
  expect(registerResult.ok).toBe(false);
  if (!registerResult.ok) expect(errorMessage(registerResult.error)).toMatch(/timed out after 25 ms/);
  const registerSignal = registered.sent.find((s) => s.url.endsWith("/debugTokens"))?.signal;
  expect(registerSignal).toBeDefined();
  expect(registerSignal?.aborted).toBe(true);

  const exchangeHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.includes(":exchangeDebugToken")) return hang(sent.signal);
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const exchanged = await withFetch(exchangeHandler, async (sent) => {
    const call = settle(stagingClient.exchangeDebugToken(PROJECT, { deadlineMs: 25, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN));
    const outcome = await beforeDeadline(call);
    return { outcome, sent };
  });
  expect(exchanged.outcome.settled).toBe(true);
  if (!exchanged.outcome.settled) return;
  const exchangeResult = exchanged.outcome.value;
  expect(exchangeResult.ok).toBe(false);
  if (!exchangeResult.ok) expect(errorMessage(exchangeResult.error)).toMatch(/timed out after 25 ms/);
  const exchangeSignal = exchanged.sent.find((s) => s.url.includes(":exchangeDebugToken"))?.signal;
  expect(exchangeSignal).toBeDefined();
  expect(exchangeSignal?.aborted).toBe(true);

  const deleteHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.endsWith("/debugTokens") && sent.method === "POST") return json({ name: CREATED_NAME });
    if (sent.method === "DELETE") return hang(sent.signal);
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const deleted = await withFetch(deleteHandler, async (sent) => {
    const release = await stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 25, headers: async () => ADMIN_HEADERS })(DEBUG_TOKEN);
    const call = settle(release());
    const outcome = await beforeDeadline(call);
    return { outcome, sent };
  });
  expect(deleted.outcome.settled).toBe(true);
  if (!deleted.outcome.settled) return;
  const deleteResult = deleted.outcome.value;
  expect(deleteResult.ok).toBe(false);
  if (!deleteResult.ok) expect(errorMessage(deleteResult.error)).toMatch(/timed out after 25 ms/);
  const deleteSignal = deleted.sent.find((s) => s.method === "DELETE")?.signal;
  expect(deleteSignal).toBeDefined();
  expect(deleteSignal?.aborted).toBe(true);
});

test("SC6 deleteDebugToken times out at the deadline and aborts its fetch signal", async () => {
  const remove = stagingClient.deleteDebugToken;
  expect(typeof remove).toBe("function");
  if (typeof remove !== "function") return;
  const outcome = await withFetch(
    (sent) => hang(sent.signal),
    async (sent) => {
      const call = settle(remove(PROJECT, { deadlineMs: 25, headers: async () => ADMIN_HEADERS })(CREATED_NAME));
      return { outcome: await beforeDeadline(call), sent };
    },
  );
  expect(outcome.outcome.settled).toBe(true);
  if (!outcome.outcome.settled) return;
  const result = outcome.outcome.value;
  expect(result.ok).toBe(false);
  if (!result.ok) expect(errorMessage(result.error)).toMatch(/timed out after 25 ms/);
  const signal = outcome.sent.find((s) => s.method === "DELETE")?.signal;
  expect(signal).toBeDefined();
  expect(signal?.aborted).toBe(true);
});

test("SC7 a fast success under a long deadline leaves no pending timer; the default deadline is 5 s", async () => {
  expect(stagingClient.TOKEN_CALL_DEADLINE_MS).toBe(5000);
  const withDeadline = stagingClient.withDeadline;
  expect(typeof withDeadline).toBe("function");
  if (typeof withDeadline !== "function") return;
  const timers = spyTimers();
  try {
    expect(await withDeadline("fast test call", async () => "ok", 300)).toBe("ok");
  } finally {
    timers.restore();
  }
  expect(timers.active()).toBe(0);
});

test("SC8 register, exchange and delete fast successes leave no pending timer", async () => {
  const handler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.url.endsWith("/debugTokens") && sent.method === "POST") return json({ name: CREATED_NAME });
    if (sent.url.includes(":exchangeDebugToken")) return json({ token: APP_CHECK_TOKEN });
    if (sent.method === "DELETE") return json({});
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const options = { deadlineMs: 300, headers: async () => ADMIN_HEADERS };
  const remove = stagingClient.deleteDebugToken;
  expect(typeof remove).toBe("function");
  if (typeof remove !== "function") return;
  const timers = spyTimers();
  try {
    await withFetch(handler, async () => {
      const release = await stagingClient.registerDebugToken(PROJECT, "playtest", options)(DEBUG_TOKEN);
      await release();
      expect(await stagingClient.exchangeDebugToken(PROJECT, options)(DEBUG_TOKEN)).toBe(APP_CHECK_TOKEN);
      await remove(PROJECT, options)(CREATED_NAME);
    });
  } finally {
    timers.restore();
  }
  expect(timers.active()).toBe(0);
});

test("SC9 failed deleteDebugToken redacts the full resource name, resource id, app id, app suffix and project number", async () => {
  const remove = stagingClient.deleteDebugToken;
  expect(typeof remove).toBe("function");
  if (typeof remove !== "function") return;
  const handler: Handler = (sent) => {
    if (sent.method === "DELETE") {
      return json(
        { error: { status: "NOT_FOUND", message: `Debug token delete failed for ${CREATED_NAME} resource ${RESOURCE_ID} for app ${APP_ID} in project ${PROJECT_NUMBER}` } },
        404,
      );
    }
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const result = await withFetch(handler, async () => await settle(remove(PROJECT, { deadlineMs: 500, headers: async () => ADMIN_HEADERS })(CREATED_NAME)));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const text = errorMessage(result.error);
  for (const sentinel of [CREATED_NAME, RESOURCE_ID, APP_ID, APP_SUFFIX, PROJECT_NUMBER]) expect(text).not.toContain(sentinel);
  expect(text).toContain("<redacted>");
});

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("SC10 admin headers use an async abortable gcloud spawn that is killed at the deadline", async () => {
  const success = await withFetch(
    (sent) => {
      if (sent.url.endsWith("/webApps")) return webApp();
      if (sent.url.endsWith("/debugTokens") && sent.method === "POST") return json({ name: CREATED_NAME });
      throw new Error(`unexpected ${sent.method} ${sent.url}`);
    },
    async (sent) => {
      const release = await stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 500 })(DEBUG_TOKEN);
      expect(sent.find((s) => s.url.endsWith("/webApps"))?.headers["Authorization"]).toBe("Bearer fake-access-token");
      return release;
    },
  );
  await success;

  const hangMarker = join(fakeState, "auth.hang");
  const pidFile = join(fakeState, "auth.pid");
  rmSync(pidFile, { force: true });
  writeFileSync(hangMarker, "1");
  let pid: number | undefined;
  try {
    const outcome = await withFetch(
      (sent) => hang(sent.signal),
      async () => await beforeDeadline(settle(stagingClient.registerDebugToken(PROJECT, "playtest", { deadlineMs: 300 })(DEBUG_TOKEN)), 2000),
    );
    expect(outcome.settled).toBe(true);
    if (!outcome.settled) return;
    expect(outcome.value.ok).toBe(false);
    if (!outcome.value.ok) expect(errorMessage(outcome.value.error)).toMatch(/timed out after 300 ms/);
    expect(existsSync(pidFile)).toBe(true);
    pid = Number(readFileSync(pidFile, "utf8").trim());
    const until = Date.now() + 1000;
    while (pidAlive(pid) && Date.now() < until) await Bun.sleep(10);
    expect(pidAlive(pid)).toBe(false);
  } finally {
    rmSync(hangMarker, { force: true });
    if (pid !== undefined && pidAlive(pid)) process.kill(pid, "SIGKILL");
    rmSync(pidFile, { force: true });
  }
});

test("SC11 listDebugTokens redacts the app id and project number on failure and aborts its fetch at the deadline", async () => {
  const list = stagingClient.listDebugTokens;
  expect(typeof list).toBe("function");
  if (typeof list !== "function") return;

  const failureHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.method === "GET") {
      return json({ error: { status: "PERMISSION_DENIED", message: `debugTokens.list denied for app ${APP_ID} in project ${PROJECT_NUMBER}` } }, 403);
    }
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const failed = await withFetch(failureHandler, async () => await settle(list(PROJECT, { deadlineMs: 500, headers: async () => ADMIN_HEADERS })()));
  expect(failed.ok).toBe(false);
  if (!failed.ok) {
    const text = errorMessage(failed.error);
    for (const sentinel of [APP_ID, APP_SUFFIX, PROJECT_NUMBER]) expect(text).not.toContain(sentinel);
    expect(text).toContain("<redacted>");
  }

  const timeoutHandler: Handler = (sent) => {
    if (sent.url.endsWith("/webApps")) return webApp();
    if (sent.method === "GET") return hang(sent.signal);
    throw new Error(`unexpected ${sent.method} ${sent.url}`);
  };
  const timedOut = await withFetch(timeoutHandler, async (sent) => {
    const outcome = await beforeDeadline(settle(list(PROJECT, { deadlineMs: 25, headers: async () => ADMIN_HEADERS })()));
    return { outcome, sent };
  });
  expect(timedOut.outcome.settled).toBe(true);
  if (!timedOut.outcome.settled) return;
  expect(timedOut.outcome.value.ok).toBe(false);
  if (!timedOut.outcome.value.ok) expect(errorMessage(timedOut.outcome.value.error)).toMatch(/timed out after 25 ms/);
  const signal = timedOut.sent.find((s) => s.method === "GET")?.signal;
  expect(signal).toBeDefined();
  expect(signal?.aborted).toBe(true);
});
