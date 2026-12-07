// The staging client helpers `smoke.ts` and the seat CLI (`playtest.ts`, #111) share: the App Check debug-token
// register/exchange pair, the callable POST, the Identity Toolkit custom-token sign-in, the REST request wrapper and the
// public web config lookup. Moved out of `smoke.ts` unchanged (apart from the shared types and the debug token's
// display-name prefix); the smoke tests (S1-S16) are the regression guard. No value passes through here is ever logged.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { messageOf as message, objectOf, stringOf } from "./cli";
import { makeGcloud } from "./gcloud";

export const REGION = "us-central1";
export const APPCHECK_API = "https://firebaseappcheck.googleapis.com/v1";
export const FIREBASE_API = "https://firebase.googleapis.com/v1beta1";
export const IDENTITY_API = "https://identitytoolkit.googleapis.com/v1";
const ROOT = join(import.meta.dir, "..");

/** What a callable answered: its result, or the callable's error status (lowercased) and the HTTP status. */
export type CallResult = { ok: true; result: unknown } | { ok: false; status: number; code: string };

/** One callable call with the request body it posts. */
export type CallFn = (name: string, data: unknown, appCheckToken?: string, headers?: Record<string, string>) => Promise<CallResult>;

/** Messages can come back from Google with the value we sent; redact it before it is printed. */
export const redact = (e: unknown, ...values: string[]): string => values.reduce((text, value) => (value ? text.replaceAll(value, "<redacted>") : text), message(e));

export async function adcToken(): Promise<string> {
  const child = Bun.spawnSync(["gcloud", "auth", "print-access-token"], { stdin: "ignore" });
  if (child.exitCode !== 0) throw new Error("`gcloud auth print-access-token` failed; sign in with `gcloud auth application-default login`");
  return child.stdout.toString().trim();
}

export async function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Record<string, unknown>> {
  const method = init.method ?? "GET";
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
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

export async function adminHeaders(project: string): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await adcToken()}`, "x-goog-user-project": project };
}

/** The registered web app's App Check app id. The App Check API has no app list; the Firebase management API has one. */
export function webAppId(project: string): Promise<string> {
  return adminHeaders(project)
    .then((headers) => request(`${FIREBASE_API}/projects/${project}/webApps`, { headers }))
    .then((web) => {
      const appId = stringOf(objectOf(Array.isArray(web["apps"]) ? web["apps"][0] : undefined)["appId"]);
      if (!appId) throw new Error(`project ${project} has no registered web app to attach an App Check debug token to`);
      return appId;
    });
}

export function exchangeDebugToken(project: string): (debugToken: string) => Promise<string> {
  return async (debugToken) => {
    try {
      const appId = await webAppId(project);
      const key = await webApiKey(project);
      const body = await request(`${APPCHECK_API}/projects/${project}/apps/${appId}:exchangeDebugToken?key=${key}`, {
        method: "POST",
        body: { debugToken },
      });
      const token = stringOf(body["token"]);
      if (!token) throw new Error("App Check returned no token for the debug token");
      return token;
    } catch (e) {
      throw new Error(redact(e, debugToken));
    }
  };
}

/** Registers `debugToken` under `${displayPrefix}-<timestamp>`; resolves to the function that deletes it. */
export function registerDebugToken(project: string, displayPrefix = "smoke"): (debugToken: string) => Promise<() => Promise<void>> {
  return async (debugToken) => {
    try {
      const headers = await adminHeaders(project);
      const appId = await webAppId(project);
      const created = await request(`${APPCHECK_API}/projects/${project}/apps/${appId}/debugTokens`, {
        method: "POST",
        headers,
        body: { displayName: `${displayPrefix}-${new Date().toISOString()}`, token: debugToken },
      });
      const createdName = stringOf(created["name"]);
      if (!createdName) throw new Error("App Check did not return the new debug token's name");
      return async () => {
        try {
          await request(`${APPCHECK_API}/${createdName}`, { method: "DELETE", headers: await adminHeaders(project) });
        } catch (e) {
          // The path carries the token's resource name; a failure here must not put it on stderr.
          throw new Error(redact(e, debugToken));
        }
      };
    } catch (e) {
      throw new Error(redact(e, debugToken));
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
