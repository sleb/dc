// Post-deploy smoke for the staging (or prod) project: the only place that proves the seams the emulators cannot
// (LLD 0 section 11 step 15, P12): real App Check enforcement on a deployed callable and the Node runtime version.
//
//   APPCHECK_DEBUG_TOKEN=... bun scripts/smoke.ts --project deepcuts-staging
//
// The App Check debug token comes from APPCHECK_DEBUG_TOKEN when it is set (CI, the GitHub `staging` environment
// secret). Otherwise one is minted and registered for the run, then deleted in the same run; if that registration is
// refused, the message says which permission is missing and how to supply a token instead. No token value is ever
// printed or written. Exit codes: 0 pass, 1 fail, 2 usage.
//
// It also runs every declared Firestore query (`functions/src/store/queries.ts`, LLD 3 section 4) with `limit 1`
// against the deployed database through the REST `runQuery`, as the ambient credential (the deployer in CI). The
// emulator ignores composite indexes, so this is where a missing one is caught: `FAILED_PRECONDITION` fails the run
// naming the query, and `PERMISSION_DENIED` is reported separately, as a missing role on the caller, not an index.
//
// The probes (LLD 5 sections 7.2, 10.4 and 10.5):
//   - `ping` with an App Check token is `ok:true` on Node 22; without one it is rejected.
//   - `lobbyInfo` for an unused random room code is `ok:true, joinable:false` with a token, rejected without one.
//   - 12 `rejoin` calls on one random absent game id, each with a different forged leftmost `X-Forwarded-For` entry.
//     Calls 1-11 are `NOT_FOUND` and call 12 is `RATE_LIMITED`, which proves the limiter derives the address from the
//     LAST entry (the one Cloud Run appends), not the client-controlled first. The 11th failure locks the runner's IP
//     bucket for an hour; a call before the 12th that is already `RATE_LIMITED` is one `inconclusive` line naming a
//     residual count from an earlier run, not a failure.
//   - When SMOKE_IDENTITY_SIGNER names the signing service account, a custom token is minted through IAM `signBlob`
//     (the ambient keyless credential), signed in through the web API key with the App Check token's header (Identity
//     Toolkit is App Check-enforced too), its `ep` claim checked, the user disabled, a fresh sign-in refused and the
//     user deleted in a `finally` once a sign-in has been attempted. Unset means one skip line. The binding and its
//     variable are operator actions (scripts/README.md); code alone cannot apply them.
//
// Custom-token signing is not checked without SMOKE_IDENTITY_SIGNER: the signer-gated probe above is the only path.

import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { CONTRACT_V } from "../packages/contracts/src/version";
import { QUERIES } from "../functions/src/store/queries";
import type { DeclaredQuery } from "../functions/src/store/queries";
import { makeGcloud } from "./gcloud";
import { accessToken } from "./ops-apply";

const REGION = "us-central1";
const APPCHECK_API = "https://firebaseappcheck.googleapis.com/v1";
const FIREBASE_API = "https://firebase.googleapis.com/v1beta1";
const ROOT = join(import.meta.dir, "..");
/** The two codes a callable with `enforceAppCheck` can answer a tokenless request with (LLD 0 section 6). */
const TOKENLESS_CODES = new Set(["unauthenticated", "failed-precondition"]);

/** What a callable answered: its result, or the callable's error status (lowercased) and the HTTP status. */
export type CallResult = { ok: true; result: unknown } | { ok: false; status: number; code: string };

/** What one declared query answered: ok, or the Firestore API error status (`FAILED_PRECONDITION`) and message. */
export type QueryResult = { ok: true } | { ok: false; status: string; message: string };

/** Every outward-facing effect, injected so the decision logic is tested without a network. */
export interface SmokeDeps {
  env: Record<string, string | undefined>;
  /** One callable call with the request body it posts; every probe body carries `v: CONTRACT_V`, the wrapper's version gate. */
  call: (name: string, data: unknown, appCheckToken?: string, headers?: Record<string, string>) => Promise<CallResult>;
  mintToken: () => string;
  /** Registers a newly minted debug token; resolves to the function that deletes it. */
  registerDebugToken: (token: string) => Promise<() => Promise<void>>;
  /** Exchanges a debug token for a real App Check token (the JWT the callables verify). */
  exchangeDebugToken: (debugToken: string) => Promise<string>;
  /** Runs one declared query (limit 1) against the deployed database. */
  runQuery: (q: DeclaredQuery) => Promise<QueryResult>;
  /** IAM `signBlob` through the ambient keyless credential; returns the signing key id and the raw RS256 signature. */
  signBlob: (signer: string, message: Uint8Array) => Promise<{ keyId: string; signature: Uint8Array }>;
  /** `accounts:signInWithCustomToken` through the project's public web API key, with the App Check token's header. */
  signInWithCustomToken: (customToken: string, appCheckToken: string) => Promise<{ idToken: string }>;
  /** Admin `accounts:update` with `disableUser: true`. */
  disableUser: (uid: string) => Promise<void>;
  /** Admin `accounts:lookup`; null when no user has that uid. */
  lookupUser: (uid: string) => Promise<{ disabled: boolean } | null>;
  /** Admin `accounts:batchDelete`. */
  deleteUser: (uid: string) => Promise<void>;
  /** Wall clock in seconds, for the custom token's `iat`/`exp`. */
  now: () => number;
  /** A fresh uid for the probe user. */
  newUid: () => string;
  log: (line: string) => void;
}

export interface SmokeOptions {
  project: string;
  deps?: Partial<SmokeDeps>;
}

export type SmokeOutcome = { ok: boolean; reasons: string[] };

const objectOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const stringOf = (v: unknown): string => (typeof v === "string" ? v : "");
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** Messages can come back from Google with the value we sent; redact it before it is printed. */
const redact = (e: unknown, ...values: string[]): string => values.reduce((text, value) => (value ? text.replaceAll(value, "<redacted>") : text), message(e));

/** The exit code for an outcome: 0 pass, 1 fail (2 is a usage error, decided before a run starts). */
export function exitCodeFor(outcome: SmokeOutcome): number {
  return outcome.ok ? 0 : 1;
}

async function checkPing(d: SmokeDeps, appCheckToken: string, reasons: string[]): Promise<void> {
  // Every call carries the contract version: since #38 the wrapper refuses a body without `v` as CLIENT_OUTDATED, and
  // this probe is the first caller a deploy meets.
  const ping = await d.call("ping", { v: CONTRACT_V }, appCheckToken);
  if (!ping.ok) {
    reasons.push(`ping with an App Check token failed: ${ping.code} (HTTP ${ping.status}); a valid App Check token from the debug-token exchange must be accepted`);
  } else {
    const { ok, node } = objectOf(ping.result);
    if (ok !== true) reasons.push(`ping did not return ok: true (got ${JSON.stringify(ping.result)})`);
    else if (!stringOf(node).startsWith("v22")) reasons.push(`ping reports node ${JSON.stringify(node)}, want v22`);
    else d.log(`ping: ok (node ${stringOf(node)})`);
  }

  const noToken = await d.call("ping", { v: CONTRACT_V });
  if (noToken.ok) reasons.push("a call with no App Check token succeeded; App Check is not enforced on the callable");
  else if (!TOKENLESS_CODES.has(noToken.code)) reasons.push(`a call with no App Check token answered ${noToken.code} (HTTP ${noToken.status}), want unauthenticated or failed-precondition`);
  else d.log(`no App Check token: rejected (${noToken.code})`);
}

/** The reason a call answered with: an HTTP-level code, or a typed body rejection's `reason`. Empty when it succeeded. */
export function reasonOf(result: CallResult): string {
  if (!result.ok) return result.code;
  return stringOf(objectOf(result.result)["reason"]);
}

const ROOM_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"; // LLD 3 section 2.4, the RoomCode alphabet
const GAME_ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"; // GameId: 20 alphanumeric

function randomFrom(alphabet: string, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

/** A random valid room code with no game behind it: a real code cannot collide and `code_code` does not accumulate. */
const randomRoomCode = (): string => randomFrom(ROOM_CODE_ALPHABET, 4);
/** A random, absent GameId: uniform `NOT_FOUND` either way, so the probe never names a real game. */
const randomGameId = (): string => randomFrom(GAME_ID_ALPHABET, 20);
/** 22 base64url characters, so `rejoin` takes its hash path instead of the malformed-input path. */
const randomSecret = (): string => randomBytes(16).toString("base64url");

async function checkLobby(d: SmokeDeps, appCheckToken: string, reasons: string[]): Promise<void> {
  const body = { v: CONTRACT_V, target: { code: randomRoomCode() } };

  const withToken = await d.call("lobbyInfo", body, appCheckToken);
  if (!withToken.ok) {
    reasons.push(`lobbyInfo with an App Check token failed: ${withToken.code} (HTTP ${withToken.status}); the pre-join peek must be reachable from the web client`);
    return;
  }
  const result = objectOf(withToken.result);
  if (result["ok"] !== true) {
    reasons.push(`lobbyInfo with an App Check token was rejected: ${reasonOf(withToken) || "unknown reason"}; an unused valid room code must answer ok:true, joinable:false`);
    return;
  }
  if (result["joinable"] !== false) {
    reasons.push(`lobbyInfo for an unused room code answered joinable ${JSON.stringify(result["joinable"])}, want false`);
    return;
  }
  d.log("lobbyInfo: ok (joinable false)");

  const noToken = await d.call("lobbyInfo", body);
  if (noToken.ok) {
    reasons.push("a lobbyInfo call with no App Check token succeeded; App Check is not enforced on the callable");
  } else if (!TOKENLESS_CODES.has(noToken.code)) {
    reasons.push(`a lobbyInfo call with no App Check token answered ${noToken.code} (HTTP ${noToken.status}), want unauthenticated or failed-precondition`);
  } else {
    d.log(`lobbyInfo without App Check token: rejected (${noToken.code})`);
  }
}

/** Exactly 12 calls: the 11th failure sets the lock, the 12th is refused, and no retry loop can extend it. */
const XFF_CALLS = 12;

async function checkXff(d: SmokeDeps, appCheckToken: string, reasons: string[]): Promise<void> {
  const gameId = randomGameId();
  const secret = randomSecret();
  for (let index = 1; index <= XFF_CALLS; index += 1) {
    // TEST-NET-2, distinct per call. Each header carries only the forged value: it is the leftmost entry a client can
    // set, and Cloud Run appends the address it observed after it.
    const headers = { "X-Forwarded-For": `198.51.100.${index}` };
    const result = await d.call("rejoin", { v: CONTRACT_V, gameId, secret }, appCheckToken, headers);
    const code = reasonOf(result).toUpperCase();

    if (index < XFF_CALLS) {
      if (code === "RATE_LIMITED") {
        // The bucket still holds the count from an earlier run within the hour (its own 11 failures, or shared-runner
        // traffic). That is a residual count, not the front-end assumption: the boundary cannot be observed this run.
        d.log(
          `rejoin forged X-Forwarded-For probe: inconclusive (call ${index} of ${XFF_CALLS} already met RATE_LIMITED: a residual count from an earlier run within the hour, so the 12-call boundary cannot be observed; re-run after the hour)`,
        );
        return;
      }
      if (code !== "NOT_FOUND") {
        reasons.push(`rejoin call ${index} of ${XFF_CALLS} with a forged leftmost X-Forwarded-For answered ${code || "no reason"}${result.ok ? "" : ` (HTTP ${result.status})`}, want NOT_FOUND: only the 12th call should meet the IP bucket's lock`);
        return;
      }
      continue;
    }
    if (code === "RATE_LIMITED") {
      d.log("rejoin forged X-Forwarded-For probe: ok (12 calls, the 12th locked the IP bucket: the last entry is the real address)");
      return;
    }
    if (code === "NOT_FOUND") {
      reasons.push(
        `rejoin call ${XFF_CALLS} of ${XFF_CALLS} with a distinct forged leftmost X-Forwarded-For answered NOT_FOUND, not RATE_LIMITED: the limiter assumes Cloud Run appends the real address as the LAST X-Forwarded-For entry. If the front end did not append (or the limiter reads the first entry), every forged call looked like a different IP.`,
      );
      return;
    }
    reasons.push(`rejoin call ${XFF_CALLS} of ${XFF_CALLS} answered ${code || "no reason"}${result.ok ? "" : ` (HTTP ${result.status})`}, want RATE_LIMITED`);
    return;
  }
}

// ---------------------------------------------------------------------------
// The signer-gated identity probe (LLD 4 section 13, LLD 5 section 10.5)
// ---------------------------------------------------------------------------

const IDENTITY_TOOLKIT_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
const CUSTOM_TOKEN_TTL_SECONDS = 3600;
const IDENTITY_API = "https://identitytoolkit.googleapis.com/v1";

const encodeJsonSegment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const decodeSegment = (segment: string): Record<string, unknown> => {
  try {
    return objectOf(JSON.parse(Buffer.from(segment, "base64url").toString("utf8")));
  } catch {
    throw new Error("a JWT segment is not base64url JSON");
  }
};

/**
 * The unsigned custom token: base64url header and payload. The header carries no `kid`, matching firebase-admin's
 * `FirebaseTokenGenerator`: the header is signed before IAM returns the key id, so the key that signs cannot be named
 * inside the signed bytes without signing twice. The probe asserts `signBlob` returns a key id; it does not insert it.
 */
export function customTokenSegments(o: { signer: string; uid: string; now: number }): { header: Record<string, unknown>; payload: Record<string, unknown>; signingInput: string } {
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    aud: IDENTITY_TOOLKIT_AUDIENCE,
    iat: o.now,
    exp: o.now + CUSTOM_TOKEN_TTL_SECONDS,
    iss: o.signer,
    sub: o.signer,
    uid: o.uid,
    claims: { ep: 0 },
  };
  return { header, payload, signingInput: `${encodeJsonSegment(header)}.${encodeJsonSegment(payload)}` };
}

/** Append the IAM signature. The only signature is the injected one: nothing is computed locally. */
export function assembleCustomToken(signingInput: string, signature: Uint8Array): string {
  return `${signingInput}.${base64url(signature)}`;
}

function idTokenClaims(idToken: string): Record<string, unknown> {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) throw new Error("the signed-in ID token is not a three-segment JWT");
  return decodeSegment(parts[1]);
}

/**
 * Mint, sign in, check `ep`, disable, refuse a fresh sign-in, delete. Everything is injected, so the decision logic is
 * unit-tested without a network; the user (a real Auth user) is deleted once a sign-in has been attempted, so a 2xx
 * without an `idToken`, a dropped connection or a later failure all still delete it (an absent uid is a no-op).
 */
async function checkIdentity(d: SmokeDeps, appCheckToken: string, reasons: string[]): Promise<void> {
  const signer = (d.env["SMOKE_IDENTITY_SIGNER"] ?? "").trim();
  if (!signer) {
    d.log("identity probe: skipped (SMOKE_IDENTITY_SIGNER unset)");
    return;
  }
  if (!appCheckToken) {
    // Identity Toolkit sign-in is App Check-enforced on staging (LLD 0 V7), and the debug-token exchange already failed
    // with its own reason, so a tokenless sign-in would only replace that with a 403.
    d.log("identity probe: skipped (no App Check token: the debug-token exchange failed)");
    return;
  }

  const uid = d.newUid();
  let signInAttempted = false;
  let customToken = "";
  let idToken = "";
  let ok = true;
  const fail = (reason: string): void => {
    ok = false;
    reasons.push(`identity probe failed: ${reason}`);
  };

  try {
    const first = customTokenSegments({ signer, uid, now: d.now() });
    const signed = await d.signBlob(signer, Buffer.from(first.signingInput, "utf8"));
    if (!signed.keyId) throw new Error(`IAM signBlob for ${signer} returned no keyId`);
    customToken = assembleCustomToken(first.signingInput, signed.signature);

    // The account exists server-side as soon as this is attempted, whatever the response says.
    signInAttempted = true;
    const signedIn = await d.signInWithCustomToken(customToken, appCheckToken);
    idToken = signedIn.idToken;
    const claims = idTokenClaims(idToken);
    if (claims["ep"] !== 0) throw new Error(`the ID token's ep claim is ${JSON.stringify(claims["ep"])}, want 0`);
    d.log("identity probe: signed in (ep 0)");

    await d.disableUser(uid);
    d.log("identity probe: user disabled");

    // A fresh token and a fresh sign-in: a disabled user must be refused even with a freshly signed credential.
    const fresh = customTokenSegments({ signer, uid, now: d.now() });
    const freshSigned = await d.signBlob(signer, Buffer.from(fresh.signingInput, "utf8"));
    if (!freshSigned.keyId) throw new Error(`IAM signBlob for ${signer} returned no keyId`);
    const freshToken = assembleCustomToken(fresh.signingInput, freshSigned.signature);
    let refusal: unknown;
    try {
      await d.signInWithCustomToken(freshToken, appCheckToken);
    } catch (e) {
      refusal = e;
    }
    if (refusal === undefined) throw new Error("a fresh custom-token sign-in succeeded for a disabled user; the disabled-user refusal is not enforced");
    customToken = freshToken;
    const text = message(refusal);
    if (!text.includes("USER_DISABLED")) throw new Error(`a fresh sign-in for a disabled user was refused with ${text}, want USER_DISABLED`);
    d.log("identity probe: fresh sign-in refused (USER_DISABLED)");
  } catch (e) {
    fail(redact(e, uid, customToken, idToken));
  } finally {
    if (signInAttempted) {
      try {
        await d.deleteUser(uid);
        const gone = await d.lookupUser(uid);
        if (gone !== null) throw new Error(`the user is still present after deletion`);
        d.log("identity probe: user deleted");
      } catch (e) {
        fail(`could not delete the user it created: ${redact(e, uid)}`);
      }
    }
  }
  if (ok) d.log("identity probe: ok");
}

/** The likely missing permission when the caller may not query; granting it is the project owner's call. */
const QUERY_PERMISSION = "datastore.entities.list (for example roles/datastore.viewer)";

async function checkQueries(d: SmokeDeps, reasons: string[]): Promise<void> {
  for (const q of QUERIES) {
    let r: QueryResult;
    try {
      r = await d.runQuery(q);
    } catch (e) {
      reasons.push(`query ${q.id} could not run: ${message(e)}`);
      continue;
    }
    if (r.ok) d.log(`query ${q.id}: ok`);
    else if (r.status === "FAILED_PRECONDITION")
      reasons.push(`query ${q.id}: missing or building index (FAILED_PRECONDITION): ${r.message}. firestore.indexes.json must declare it and wait-indexes must see it READY`);
    else if (r.status === "PERMISSION_DENIED")
      reasons.push(`query ${q.id}: PERMISSION_DENIED for the smoke's credential, so the index was not checked; the caller likely lacks ${QUERY_PERMISSION} on the project: ${r.message}`);
    else reasons.push(`query ${q.id} failed: ${r.status} ${r.message}`.trim());
  }
}

export async function smoke(o: SmokeOptions): Promise<SmokeOutcome> {
  const d: SmokeDeps = { ...realDeps(o.project), ...o.deps };
  const reasons: string[] = [];

  let debugToken = (d.env["APPCHECK_DEBUG_TOKEN"] ?? "").trim();
  let release: (() => Promise<void>) | undefined;
  if (!debugToken) {
    const minted = d.mintToken();
    try {
      release = await d.registerDebugToken(minted);
      debugToken = minted;
      d.log("App Check debug token: registered for this run");
    } catch (e) {
      reasons.push(
        `could not register an App Check debug token (${redact(e, minted)}). Register one in the console (App Check, Manage debug tokens), export APPCHECK_DEBUG_TOKEN, and re-run.`,
      );
    }
  }

  // The callables verify a real App Check JWT (firebase-admin requires RS256 claims), so the debug token is exchanged
  // first; sending the debug token itself is rejected with `unauthenticated` (observed on staging, #15).
  let appCheckToken = "";
  if (reasons.length === 0) {
    try {
      appCheckToken = await d.exchangeDebugToken(debugToken);
    } catch (e) {
      reasons.push(`could not exchange the App Check debug token for an App Check token (${redact(e, debugToken)})`);
    }
  }

  try {
    if (reasons.length === 0) {
      await checkPing(d, appCheckToken, reasons);
      if (reasons.length === 0) await checkLobby(d, appCheckToken, reasons);
      if (reasons.length === 0) await checkXff(d, appCheckToken, reasons);
    }
    // The identity probe needs the App Check token too: Identity Toolkit is App Check-enforced on staging (LLD 0 V7).
    await checkIdentity(d, appCheckToken, reasons);
    // Independent of App Check (server credentials bypass it), so the queries run whatever the ping found.
    await checkQueries(d, reasons);
  } finally {
    if (release) {
      try {
        await release();
        d.log("App Check debug token: deleted");
      } catch (e) {
        // The DELETE carries the token's resource name, so this reason is redacted like every other path.
        reasons.push(`could not delete the App Check debug token registered for this run: ${redact(e, debugToken)}`);
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// The real effects: HTTP to the deployed callable and the App Check REST API, with the operator's Application Default
// Credentials for the App Check admin calls.
// ---------------------------------------------------------------------------

async function adcToken(): Promise<string> {
  const child = Bun.spawnSync(["gcloud", "auth", "print-access-token"], { stdin: "ignore" });
  if (child.exitCode !== 0) throw new Error("`gcloud auth print-access-token` failed; sign in with `gcloud auth application-default login`");
  return child.stdout.toString().trim();
}

async function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Record<string, unknown>> {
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

function callCallable(project: string): SmokeDeps["call"] {
  return async (name, data, appCheckToken, headers) => {
    const requestHeaders: Record<string, string> = { "Content-Type": "application/json" };
    if (appCheckToken !== undefined) requestHeaders["X-Firebase-AppCheck"] = appCheckToken;
    if (headers) Object.assign(requestHeaders, headers);
    const res = await fetch(`https://${REGION}-${project}.cloudfunctions.net/${name}`, {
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

async function adminHeaders(project: string): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await adcToken()}`, "x-goog-user-project": project };
}

/** The registered web app's App Check app id. The App Check API has no app list; the Firebase management API has one. */
function webAppId(project: string): Promise<string> {
  return adminHeaders(project)
    .then((headers) => request(`${FIREBASE_API}/projects/${project}/webApps`, { headers }))
    .then((web) => {
      const appId = stringOf(objectOf(Array.isArray(web["apps"]) ? web["apps"][0] : undefined)["appId"]);
      if (!appId) throw new Error(`project ${project} has no registered web app to attach an App Check debug token to`);
      return appId;
    });
}

function exchangeDebugToken(project: string): SmokeDeps["exchangeDebugToken"] {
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

function registerDebugToken(project: string): SmokeDeps["registerDebugToken"] {
  return async (debugToken) => {
    try {
      const headers = await adminHeaders(project);
      const appId = await webAppId(project);
      const created = await request(`${APPCHECK_API}/projects/${project}/apps/${appId}/debugTokens`, {
        method: "POST",
        headers,
        body: { displayName: `smoke-${new Date().toISOString()}`, token: debugToken },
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

const SIGN_BLOB_API = "https://iamcredentials.googleapis.com/v1";

/** IAM `signBlob`: the caller needs `roles/iam.serviceAccountTokenCreator` on the signing account. */
function signBlobWithIam(signer: string): SmokeDeps["signBlob"] {
  return async (account, message) => {
    const url = `${SIGN_BLOB_API}/projects/-/serviceAccounts/${encodeURIComponent(account)}:signBlob`;
    const body = await request(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${await adcToken()}` },
      body: { payload: Buffer.from(message).toString("base64") },
    });
    const keyId = stringOf(body["keyId"]);
    const signedBlob = stringOf(body["signedBlob"]);
    if (!keyId) throw new Error("IAM signBlob returned no keyId");
    if (!signedBlob) throw new Error("IAM signBlob returned no signedBlob");
    return { keyId, signature: new Uint8Array(Buffer.from(signedBlob, "base64")) };
  };
}

/**
 * The header an Identity Toolkit sign-in carries. Staging enforces App Check on `identitytoolkit.googleapis.com`
 * (LLD 0 V7), and only the exchanged JWT is accepted: the debug token itself is rejected (observed on staging, #15).
 */
export function signInHeaders(appCheckToken: string): Record<string, string> {
  return { "X-Firebase-AppCheck": appCheckToken };
}

function signInWithCustomToken(project: string): SmokeDeps["signInWithCustomToken"] {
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

function disableUser(project: string): SmokeDeps["disableUser"] {
  return async (uid) => {
    await request(`${IDENTITY_API}/projects/${project}/accounts:update`, {
      method: "POST",
      headers: await adminHeaders(project),
      body: { localId: uid, disableUser: true },
    });
  };
}

export function lookupUser(project: string, http = { request, headers: adminHeaders }): SmokeDeps["lookupUser"] {
  return async (uid) => {
    const body = await http.request(`${IDENTITY_API}/projects/${project}/accounts:lookup`, {
      method: "POST",
      headers: await http.headers(project),
      body: { localId: [uid] },
    });
    const users = Array.isArray(body["users"]) ? body["users"] : [];
    if (users.length === 0) return null;
    return { disabled: objectOf(users[0])["disabled"] === true };
  };
}

function deleteUser(project: string): SmokeDeps["deleteUser"] {
  return async (uid) => {
    await request(`${IDENTITY_API}/projects/${project}/accounts:batchDelete`, {
      method: "POST",
      headers: await adminHeaders(project),
      body: { localIds: [uid], force: true },
    });
  };
}

const FIRESTORE_API = "https://firestore.googleapis.com/v1";
const PROBE_ID = "smoke-probe";
const OPS: Record<DeclaredQuery["where"][number]["op"], string> = { "==": "EQUAL", "<": "LESS_THAN", "<=": "LESS_THAN_OR_EQUAL", ">": "GREATER_THAN", ">=": "GREATER_THAN_OR_EQUAL" };

const valueOf = (v: string | number): Record<string, string> =>
  typeof v === "string" ? { stringValue: v } : Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: String(v) };

/** A declared query as a Firestore REST `StructuredQuery` with `limit 1`. */
export function structuredQuery(q: DeclaredQuery): Record<string, unknown> {
  const filters = q.where.map((w) => {
    if (w.value === null) {
      // Only `== null` has a REST form (IS_NULL); anything else would run a different query from the one checked.
      if (w.op !== "==") throw new Error(`query ${q.id}: ${w.field} ${w.op} null has no Firestore filter; only == null is allowed`);
      return { unaryFilter: { field: { fieldPath: w.field }, op: "IS_NULL" } };
    }
    return { fieldFilter: { field: { fieldPath: w.field }, op: OPS[w.op], value: valueOf(w.value) } };
  });
  return {
    from: [{ collectionId: q.collectionGroup, allDescendants: q.scope === "COLLECTION_GROUP" }],
    ...(filters.length === 0 ? {} : { where: filters.length === 1 ? filters[0] : { compositeFilter: { op: "AND", filters } } }),
    ...(q.orderBy.length === 0 ? {} : { orderBy: q.orderBy.map((o) => ({ field: { fieldPath: o.field }, direction: o.direction })) }),
    limit: 1,
  };
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<Response>;

/**
 * The real `runQuery`: the Firestore REST `documents:runQuery` (under a probe parent document for a subcollection
 * query), as the ambient credential. The access token stays in memory; any error text is redacted of it.
 */
export function runQueryRest(project: string, io: { fetch: Fetch; token: () => Promise<string> }): SmokeDeps["runQuery"] {
  let cached: Promise<string> | undefined;
  return async (q) => {
    cached ??= io.token();
    const token = await cached;
    const parent = q.parent === "" ? "" : `/${q.parent.replaceAll("{}", PROBE_ID)}`;
    const url = `${FIRESTORE_API}/projects/${project}/databases/(default)/documents${parent}:runQuery`;
    const res = await io.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: structuredQuery(q) }),
    });
    if (res.ok) return { ok: true };
    const text = await res.text();
    let error: Record<string, unknown> = {};
    try {
      // runQuery answers an error as an object, or as a one-element array of { error } on a streamed failure.
      const parsed: unknown = JSON.parse(text);
      error = objectOf(objectOf(Array.isArray(parsed) ? parsed[0] : parsed)["error"]);
    } catch {
      error = {};
    }
    const status = stringOf(error["status"]) || `HTTP_${res.status}`;
    return { ok: false, status, message: redact(stringOf(error["message"]) || text.slice(0, 200), token) };
  };
}

/** The public web config for `project` (Firebase web API key), from the committed `apps/web/.env.<mode>` files. */
async function webApiKey(project: string): Promise<string> {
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

/** The real dependencies. Constructing them touches nothing; only the calls do. */
export function realDeps(project: string): SmokeDeps {
  return {
    env: process.env,
    call: callCallable(project),
    mintToken: () => randomUUID(),
    registerDebugToken: registerDebugToken(project),
    exchangeDebugToken: exchangeDebugToken(project),
    runQuery: runQueryRest(project, { fetch: (url, init) => fetch(url, init), token: () => accessToken(makeGcloud(process.env)) }),
    signBlob: signBlobWithIam(project),
    signInWithCustomToken: signInWithCustomToken(project),
    disableUser: disableUser(project),
    lookupUser: lookupUser(project),
    deleteUser: deleteUser(project),
    now: () => Math.floor(Date.now() / 1000),
    newUid: () => `smoke-${randomUUID()}`,
    log: (line) => console.log(line),
  };
}

const USAGE = "usage: bun scripts/smoke.ts --project <projectId>";

/** `--project` is required. Returns an error message on bad arguments. */
export function parseArgs(argv: string[]): { project: string } | string {
  let project = "";
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--project") {
      const value = argv[i + 1];
      if (!value) return "--project needs a value";
      project = value;
      i += 1;
    } else {
      return `unknown argument: ${flag}`;
    }
  }
  if (!project) return "--project is required";
  return { project };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === "string") {
    console.error(`smoke: ${args}\n${USAGE}`);
    process.exit(2);
  }
  const outcome = await smoke(args);
  if (!outcome.ok) {
    for (const reason of outcome.reasons) console.error(`smoke: FAIL ${reason}`);
  } else {
    console.log("smoke: ok");
  }
  process.exit(exitCodeFor(outcome));
}
