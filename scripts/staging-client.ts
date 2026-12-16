// The staging client helpers `smoke.ts` and the seat CLI (`playtest.ts`, #111) share: the App Check debug-token
// register/exchange pair, the bounded delete and cleanup-listing helpers, the callable POST, the Identity Toolkit
// custom-token sign-in, the REST request wrapper and the public web config lookup. Every App Check token call (register,
// exchange, delete, cleanup listing, including the async `gcloud` access-token header spawn) is bounded by
// TOKEN_CALL_DEADLINE_MS (5 s) and aborts its fetch and kills the header process on timeout; `redact` replaces values
// longest-first so the debug token's full resource name goes before its resource id, app id and project number (#188).
// The smoke tests (S1-S16) and staging-client.test.ts are the regression guard. No value passing through here is ever
// logged.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { messageOf as message, objectOf, stringOf } from "./cli";

export const REGION = "us-central1";
export const APPCHECK_API = "https://firebaseappcheck.googleapis.com/v1";
export const FIREBASE_API = "https://firebase.googleapis.com/v1beta1";
export const IDENTITY_API = "https://identitytoolkit.googleapis.com/v1";
const ROOT = join(import.meta.dir, "..");

/** The deadline one App Check token call (register, exchange, delete) gets unless a caller owns the abort signal. */
export const TOKEN_CALL_DEADLINE_MS = 5000;

/** What a callable answered: its result, or the callable's error status (lowercased) and the HTTP status. */
export type CallResult = { ok: true; result: unknown } | { ok: false; status: number; code: string };

/** One callable call with the request body it posts. */
export type CallFn = (name: string, data: unknown, appCheckToken?: string, headers?: Record<string, string>) => Promise<CallResult>;

/** The identifiers a debug-token registration received; a vendor error can echo any of them. */
export interface TokenIdentifiers {
  debugToken: string;
  appId: string;
  resourceName?: string | undefined;
  resourceId?: string | undefined;
  projectNumber?: string | undefined;
}

/** Per-call token options: the deadline and the admin-header seam for tests (so no real `gcloud` is spawned). */
export interface TokenCallOptions {
  /** Deadline in milliseconds; defaults to TOKEN_CALL_DEADLINE_MS. Ignored when the call receives a caller-owned signal. */
  deadlineMs?: number | undefined;
  /** Admin REST headers; defaults to `adminHeaders(project, signal)`. */
  headers?: ((signal?: AbortSignal) => Promise<Record<string, string>>) | undefined;
}

/** One debug token as the cleanup listing reports it. */
export interface DebugTokenInfo {
  name: string;
  displayName: string;
}

/** Messages can come back from Google with the values we sent; redact every value longest-first so a full resource name goes before its parts. */
export const redact = (e: unknown, ...values: string[]): string =>
  [...new Set(values.filter((value) => value.length > 0))]
    .sort((a, b) => b.length - a.length)
    .reduce((text, value) => text.replaceAll(value, "<redacted>"), message(e));

/** Runs `work` under a fresh AbortController; on timeout aborts it and rejects with a clear message, always clearing the timer. */
export async function withDeadline<T>(label: string, work: (signal: AbortSignal) => Promise<T>, deadlineMs = TOKEN_CALL_DEADLINE_MS): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first so the timeout message wins the race even if the abort makes the work reject immediately.
      reject(new Error(`${label} timed out after ${deadlineMs} ms and was aborted`));
      controller.abort();
    }, deadlineMs);
  });
  const started = Promise.resolve().then(() => work(controller.signal));
  started.catch(() => undefined);
  try {
    return await Promise.race([started, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** A caller-owned signal carries its own deadline; otherwise the call gets its own `withDeadline` timer. */
const boundedBy = <T>(label: string, options: TokenCallOptions, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> =>
  signal === undefined ? withDeadline(label, work, options.deadlineMs ?? TOKEN_CALL_DEADLINE_MS) : work(signal);

/** The project number in a resource name (`projects/<number>/...`) or an App Check app id (`1:<number>:web:...`). */
const projectNumberOf = (name: string): string => /(?:^|\/)projects\/([^/]+)/.exec(name)?.[1] ?? /^1:([^:]+):/.exec(name)?.[1] ?? "";

/** The last path segment of a resource name: the debug token's resource id. */
const resourceIdOf = (resourceName: string): string => resourceName.split("/").at(-1) ?? "";

/** The app id embedded in a debug-token resource name (`projects/<n>/apps/<appId>/debugTokens/<id>`). */
const appIdOf = (resourceName: string): string => /\/apps\/([^/]+)\//.exec(resourceName)?.[1] ?? "";

/** Every identifier a vendor error for `resourceName` can echo; `redact` sorts them longest-first. */
export const tokenIdentifiersOf = (resourceName: string): string[] => {
  const appId = appIdOf(resourceName);
  return [resourceName, resourceIdOf(resourceName), appId, projectNumberOf(resourceName) || projectNumberOf(appId)];
};

async function spawnAdcToken(signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new Error("`gcloud auth print-access-token` was aborted before it started");
  const child = Bun.spawn(["gcloud", "auth", "print-access-token"], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const kill = (): void => void child.kill("SIGKILL");
  signal.addEventListener("abort", kill, { once: true });
  try {
    const [stdout, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (signal.aborted) throw new Error("`gcloud auth print-access-token` was aborted");
    if (code !== 0) throw new Error("`gcloud auth print-access-token` failed; sign in with `gcloud auth application-default login`");
    return stdout.trim();
  } finally {
    signal.removeEventListener("abort", kill);
    if (signal.aborted) child.kill("SIGKILL");
  }
}

/** Runs the async, abortable `gcloud auth print-access-token`; without a caller signal it is bounded at the shared 5 s deadline. */
export async function adcToken(signal?: AbortSignal): Promise<string> {
  if (signal !== undefined) return spawnAdcToken(signal);
  return withDeadline("running `gcloud auth print-access-token`", spawnAdcToken, TOKEN_CALL_DEADLINE_MS);
}

export type RequestInitLite = { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal };

export async function request(url: string, init: RequestInitLite = {}): Promise<Record<string, unknown>> {
  const method = init.method ?? "GET";
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = objectOf(JSON.parse(text));
  } catch {
    parsed = {};
  }
  if (!res.ok) {
    const apiError = objectOf(parsed["error"]);
    throw new Error(`${method} ${new URL(url).pathname} answered ${res.status} ${stringOf(apiError["status"])} ${stringOf(apiError["message"])}`.trim());
  }
  return parsed;
}

/** `urlFor` is the callable URL; the default is the deployed Cloud Functions host, the seat CLI overrides it for the emulator. */
export function callCallable(project: string, urlFor: (name: string) => string = (name) => `https://${REGION}-${project}.cloudfunctions.net/${name}`): CallFn {
  return async (name, data, appCheckToken, headers) => {
    const requestHeaders: Record<string, string> = { "Content-Type": "application/json" };
    if (appCheckToken !== undefined) requestHeaders["X-Firebase-AppCheck"] = appCheckToken;
    if (headers) Object.assign(requestHeaders, headers);
    const res = await fetch(urlFor(name), {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify({ data }),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = objectOf(JSON.parse(text));
    } catch {
      return { ok: false, status: res.status, code: `http-${res.status}` };
    }
    const error = objectOf(body["error"]);
    if (body["error"] !== undefined) return { ok: false, status: res.status, code: (stringOf(error["status"]) || `http-${res.status}`).toLowerCase() };
    return { ok: true, result: body["result"] };
  };
}

export async function adminHeaders(project: string, signal?: AbortSignal): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await adcToken(signal)}`, "x-goog-user-project": project };
}

const headersFor = (project: string, options: TokenCallOptions): ((signal?: AbortSignal) => Promise<Record<string, string>>) =>
  options.headers ?? ((signal) => adminHeaders(project, signal));

/** The registered web app's App Check app id. The App Check API has no app list; the Firebase management API has one. */
export function webAppId(project: string, options: TokenCallOptions = {}, signal?: AbortSignal): Promise<string> {
  return headersFor(project, options)(signal)
    .then((h) => request(`${FIREBASE_API}/projects/${project}/webApps`, { headers: h, ...(signal === undefined ? {} : { signal }) }))
    .then((web) => {
      const appId = stringOf(objectOf(Array.isArray(web["apps"]) ? web["apps"][0] : undefined)["appId"]);
      if (!appId) throw new Error(`project ${project} has no registered web app to attach an App Check debug token to`);
      return appId;
    });
}

export function exchangeDebugToken(project: string, options: TokenCallOptions = {}): (debugToken: string, signal?: AbortSignal) => Promise<string> {
  return async (debugToken, signal) => {
    let appId = "";
    try {
      return await boundedBy("exchanging the App Check debug token", options, signal, async (callSignal) => {
        appId = await webAppId(project, options, callSignal);
        const key = await webApiKey(project);
        const body = await request(`${APPCHECK_API}/projects/${project}/apps/${appId}:exchangeDebugToken?key=${key}`, {
          method: "POST",
          body: { debugToken },
          signal: callSignal,
        });
        const token = stringOf(body["token"]);
        if (!token) throw new Error("App Check returned no token for the debug token");
        return token;
      });
    } catch (e) {
      // The path carries the app id (and with it the project number); the vendor message can echo the debug token too.
      throw new Error(redact(e, debugToken, appId, projectNumberOf(appId)));
    }
  };
}

/** Registers `debugToken` under `${displayPrefix}-<timestamp>`; resolves to the function that deletes it. */
export function registerDebugToken(
  project: string,
  displayPrefix = "smoke",
  options: TokenCallOptions = {},
): (debugToken: string, onRegistered?: (info: TokenIdentifiers) => void, signal?: AbortSignal) => Promise<(signal?: AbortSignal) => Promise<void>> {
  return async (debugToken, onRegistered, signal) => {
    let appId = "";
    try {
      return await boundedBy("registering an App Check debug token", options, signal, async (callSignal) => {
        const headers = await headersFor(project, options)(callSignal);
        appId = await webAppId(project, options, callSignal);
        const created = await request(`${APPCHECK_API}/projects/${project}/apps/${appId}/debugTokens`, {
          method: "POST",
          headers,
          body: { displayName: `${displayPrefix}-${new Date().toISOString()}`, token: debugToken },
          signal: callSignal,
        });
        const createdName = stringOf(created["name"]);
        if (!createdName) throw new Error("App Check did not return the new debug token's name");
        const resourceId = resourceIdOf(createdName);
        const projectNumber = projectNumberOf(createdName) || projectNumberOf(appId);
        onRegistered?.({ debugToken, appId, resourceName: createdName, resourceId, projectNumber });
        return async (deleteSignal?: AbortSignal) => {
          try {
            await boundedBy("deleting the App Check debug token", options, deleteSignal, async (deleteCallSignal) => {
              const deleteHeaders = await headersFor(project, options)(deleteCallSignal);
              await request(`${APPCHECK_API}/${createdName}`, { method: "DELETE", headers: deleteHeaders, signal: deleteCallSignal });
            });
          } catch (e) {
            // The path and vendor message carry the resource name, resource id, app id and project number.
            throw new Error(redact(e, debugToken, createdName, resourceId, appId, projectNumber));
          }
        };
      });
    } catch (e) {
      // The path carries the app id (and with it the project number); the vendor message can echo the debug token too.
      throw new Error(redact(e, debugToken, appId, projectNumberOf(appId)));
    }
  };
}

/** Deletes one App Check debug token by resource name, bounded and redacting its identifiers on failure. */
export function deleteDebugToken(project: string, options: TokenCallOptions = {}): (name: string, signal?: AbortSignal) => Promise<void> {
  return async (name, signal) => {
    try {
      await boundedBy("deleting an App Check debug token", options, signal, async (callSignal) => {
        const headers = await headersFor(project, options)(callSignal);
        await request(`${APPCHECK_API}/${name}`, { method: "DELETE", headers, signal: callSignal });
      });
    } catch (e) {
      throw new Error(redact(e, ...tokenIdentifiersOf(name)));
    }
  };
}

/** Lists an app's App Check debug tokens for cleanup, bounded and redacting the app id and project number on failure. */
export function listDebugTokens(project: string, options: TokenCallOptions = {}): (signal?: AbortSignal) => Promise<DebugTokenInfo[]> {
  return async (signal) => {
    let appId = "";
    try {
      return await boundedBy("listing the App Check debug tokens", options, signal, async (callSignal) => {
        appId = await webAppId(project, options, callSignal);
        const headers = await headersFor(project, options)(callSignal);
        const found: DebugTokenInfo[] = [];
        let page = "";
        do {
          const url = `${APPCHECK_API}/projects/${project}/apps/${appId}/debugTokens?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`;
          const body = await request(url, { headers, signal: callSignal });
          for (const t of Array.isArray(body["debugTokens"]) ? body["debugTokens"] : []) {
            const o = objectOf(t);
            found.push({ name: stringOf(o["name"]), displayName: stringOf(o["displayName"]) });
          }
          page = stringOf(body["nextPageToken"]);
        } while (page);
        return found;
      });
    } catch (e) {
      throw new Error(redact(e, appId, projectNumberOf(appId)));
    }
  };
}

/**
 * The header an Identity Toolkit sign-in carries. Staging enforces App Check on `identitytoolkit.googleapis.com`
 * (LLD 0 V7), and only the exchanged JWT is accepted: the debug token itself is rejected (observed on staging, #15).
 */
export function signInHeaders(appCheckToken: string): Record<string, string> {
  return { "X-Firebase-AppCheck": appCheckToken };
}

export function signInWithCustomToken(project: string): (customToken: string, appCheckToken: string) => Promise<{ idToken: string }> {
  return async (customToken, appCheckToken) => {
    const key = await webApiKey(project);
    const body = await request(`${IDENTITY_API}/accounts:signInWithCustomToken?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: signInHeaders(appCheckToken),
      body: { token: customToken, returnSecureToken: true },
    });
    const idToken = stringOf(body["idToken"]);
    if (!idToken) throw new Error("signInWithCustomToken returned no idToken");
    return { idToken };
  };
}

/** The public web config for `project` (Firebase web API key), from the committed `apps/web/.env.<mode>` files. */
export async function webApiKey(project: string): Promise<string> {
  const dir = join(ROOT, "apps/web");
  for (const file of (await readdir(dir)).filter((f) => /^\.env\.[a-z]+$/.test(f)).sort()) {
    const vars = new Map<string, string>();
    for (const line of (await Bun.file(join(dir, file)).text()).split("\n")) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m?.[1]) vars.set(m[1], (m[2] ?? "").replace(/^["']|["']$/g, ""));
    }
    const key = vars.get("VITE_FIREBASE_API_KEY");
    if (vars.get("VITE_FIREBASE_PROJECT_ID") === project && key) return key;
  }
  throw new Error(`no apps/web/.env.* names VITE_FIREBASE_PROJECT_ID=${project} with VITE_FIREBASE_API_KEY; the public web config is needed to exchange a debug token`);
}
