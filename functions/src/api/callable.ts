import { CONTRACT_V, DETAIL_BY_CODE, ERROR_CODES, MIN_V } from "@dc/contracts";
import type { GameId, Rejection } from "@dc/contracts";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import type { CallableFunction, CallableRequest } from "firebase-functions/v2/https";
import type { Param, SecretParam } from "firebase-functions/params";
import { defineInt } from "firebase-functions/params";
import type { z } from "zod";
import type { Deps } from "../store";
import { productionDeps } from "../deps";
import { db } from "../firebase";
import { logError, safeLog } from "../log";
import type { LogFields } from "../log";
import { SEAT_DERIVATION_KEY } from "../identity/seat";
import { StoreError } from "../store/errors";
import type { StoreErrorKind } from "../store";
import { clientIp, TRUSTED_HOPS } from "./ip";
import { consume, hashIp, isIpBucket, LOG_HASH_SALT, productionLimiter, RATE_LIMIT_HASH_SALT } from "./limits";
import type { LimitCtx, LimitFn, LimitHandle, LimitSpec } from "./limits";
import { principalOf } from "./principal";
import type { Principal, PrincipalKind } from "./principal";
import { RejectionError } from "./reject";
import { defaultSeatGuard } from "./seatGuard";
import type { SeatGuard } from "./seatGuard";

// `defineCallable` (LLD 5 sections 4 and 5, issue #38): the whole request pipeline, and the only module that imports
// `onCall`. The steps, in order (section 4.1): step 1 App Check is the framework's; auth presence (2); version gate,
// then parse (3); `limits` (4); principal, `allow`, the seat guard (5); the handler (6); strict output, `detail` and
// `sv` (7). A rejection is a body and never an HttpsError; a failure is a mapped HttpsError and never a body (API11).
//
// Step 4 is real since #39 (section 7). Since #40 the seat guard is the real `defaultSeatGuard` (the refusal half of LLD
// 4 section 2.2), a handler may raise `invalidRequest()` for the key-reuse refusal, and an `api.done` line carries
// `replay` when the returned body does. `principalOf` is still deliberately thin; see its module header.

export { principalOf } from "./principal";
export type { Principal, PrincipalKind } from "./principal";
export type { SeatGuard } from "./seatGuard";
export type { LimitCtx, LimitFn, LimitHandle, LimitSpec } from "./limits";
export { reject, RejectionError } from "./reject";

export type Body = { ok: boolean } | Rejection;

/**
 * The body a handler returns: the output type minus `sv` (the wrapper adds it), distributed over a union output so the
 * success arm and `Rejection` each lose only their own `sv`. #40's `command` returns a success arm here, and a handler
 * that names a field the output schema does not is a compile error.
 */
export type HandlerBody<O> = O extends unknown ? Omit<O, "sv"> : never;

export const REGION = "us-central1";
// The runtime identity, spelled as a project-id parameter so the id stays out of the source (P2) and the CLI resolves it
// to the full email at deploy time (`build.js` resolves `{{ params.PROJECT_ID }}` in `serviceAccount`). Two deploys taught
// this: a bare `fn-runtime` makes the CLI drop the function silently (#15), and the shorthand `fn-runtime@` reaches the
// function API fine but is passed verbatim to Secret Manager's `setIamPolicy` when a function binds a secret, which
// rejects it with 400 "Invalid service account (fn-runtime@)" (#87).
export const FN_RUNTIME = "fn-runtime@{{ params.PROJECT_ID }}.iam.gserviceaccount.com";

/** The two salts `command` (and through the shared shape, `ping`) reads at step 4 (LLD 5 sections 3.2 and 7.1). */
const LIMIT_SECRETS: SecretParam[] = [RATE_LIMIT_HASH_SALT, LOG_HASH_SALT];

/** Runtime shapes (LLD 5 section 3.2). `command` carries the deploy shape; `ping` and the emulator `gate` probe share the
 * small probe shape and bind no secret. `harness` is the emulator-only store harness (#33), never deployed. */
export const RT = {
  command: {
    memory: "512MiB",
    cpu: 1,
    timeoutSeconds: 30,
    minInstances: defineInt("COMMAND_MIN_INSTANCES", { default: 0 }),
    maxInstances: 20,
    concurrency: 40,
    secrets: LIMIT_SECRETS,
  },
  /** The probe shape: one cheap instance, no secret, for `ping` and the emulator `gate`. */
  probe: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 10,
    minInstances: 0,
    maxInstances: 3,
    concurrency: 20,
  },
  /** The host shape (LLD 5 section 3.2): `hostProfile`, `listGamesByHost`, `signOutEverywhere` and `createGame`; both
   * salts for their uid/IP buckets. */
  host: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 10,
    minInstances: 0,
    maxInstances: 3,
    concurrency: 20,
    secrets: LIMIT_SECRETS,
  },
  /** The join shape (LLD 5 section 3.2): `joinGame`; the derivation key plus both salts. */
  join: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 20,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 40,
    secrets: [SEAT_DERIVATION_KEY, ...LIMIT_SECRETS],
  },
  /** The lobby shape (LLD 5 section 3.2): `lobbyInfo`; both salts, no derivation key. */
  lobby: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 10,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 80,
    secrets: [...LIMIT_SECRETS],
  },
  /** The rejoin shape (LLD 5 section 3.2): 15 s, 40 concurrency, both salts; no derivation key (it verifies a hash). */
  rejoin: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 15,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 40,
    secrets: [...LIMIT_SECRETS],
  },
  /** The spectator shape: the lobby row of LLD 5 section 3.2. */
  spectate: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 10,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 80,
    secrets: [...LIMIT_SECRETS],
  },
  /** The reissue shape (LLD 5 section 3.2): 20 s, the host shape's instance caps. */
  reissue: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 20,
    minInstances: 0,
    maxInstances: 3,
    concurrency: 20,
    secrets: [...LIMIT_SECRETS],
  },
  /** The deleteGame shape (LLD 5 section 3.2): 30 s; phase 0 is one command transaction, not the cascade. */
  delete: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 30,
    minInstances: 0,
    maxInstances: 5,
    concurrency: 20,
    secrets: [...LIMIT_SECRETS],
  },
  /** The emulator-only store harness (#33, never deployed): room for the integration suites. */
  harness: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 300,
    minInstances: 0,
    maxInstances: 3,
    concurrency: 80,
  },
} as const satisfies Record<string, RuntimeShape>;

export interface RuntimeShape {
  memory: "256MiB" | "512MiB";
  cpu: 1;
  timeoutSeconds: number;
  minInstances?: number | Param<number>;
  maxInstances: number;
  concurrency: number;
  /** Secrets this function reads; bound by the deploy, never in code (LLD 0 section 7). Both salts since #39. */
  secrets?: SecretParam[];
}

export interface CallableSpec<I extends { v: number }, O extends Body> {
  name: string;
  input: z.ZodType<I, any>;
  /** Strict: every arm is a strictObject, so a field it does not name never leaves (API8). */
  output: z.ZodType<O, any>;
  /** Explicit, no default (API1); `guest` only for the pre-membership callables. */
  allow: readonly PrincipalKind[];
  /** Present means seats are checked against this game (LLD 4 section 2.2); absent means the guard is never called. */
  gameIdOf?: (input: I) => GameId;
  limits: LimitFn<I>;
  seatGuard?: SeatGuard;
  deps?: Deps;
  runtime: RuntimeShape;
  /** Returns the body (the wrapper adds `sv`), or throws `RejectionError` / a failure. */
  handler: (c: { input: I; principal: Principal; deps: Deps; limits: LimitHandle; req: CallableRequest }) => Promise<HandlerBody<O>>;
  /**
   * Emulator-only: rethrow a handler-built `HttpsError` as it is instead of sanitising it (LLD 5 section 5.2). The store
   * harness's suites read its `details` (`kind`, `stage`, `point`); it never deploys (`exports.emulator.json` plus its
   * own gate). Never set on a deployed callable.
   */
  passthroughErrors?: boolean;
}

export interface RegistryEntry {
  allow: readonly PrincipalKind[];
  options: Readonly<Record<string, unknown>>;
  input: z.ZodType;
  output: z.ZodType;
  limits: LimitFn;
  runtime: RuntimeShape;
  seatGuard?: SeatGuard;
  gameIdOf?: (input: never) => GameId;
}

/** Every callable defined through `defineCallable`; the exports.json check and the API1 tests read this. */
export const REGISTRY = new Map<string, RegistryEntry>();

/** The version gate's answer: the client's `v`, or that the body carries none this server serves. */
export function gateVersion(data: unknown): { ok: true; clientV: number } | { ok: false; clientV: number } {
  const v = typeof data === "object" && data !== null ? (data as { v?: unknown }).v : undefined;
  // An absent, non-number, non-integer or below-1 `v` is the caller's wire version `0`: old enough to be outdated.
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return { ok: false, clientV: 0 };
  return v < MIN_V ? { ok: false, clientV: v } : { ok: true, clientV: v };
}

// LLD 5 section 5.1: StoreError kinds to HttpsError codes. CONTENTION and UNAVAILABLE are retryable and do not page;
// the caps say LIMIT_REACHED; every other failure is the fixed message.
const STORE_CODE: Record<StoreErrorKind, "aborted" | "unavailable" | "internal" | "resource-exhausted"> = {
  CONTENTION: "aborted",
  UNAVAILABLE: "unavailable",
  INVARIANT: "internal",
  AGGREGATE_TOO_LARGE: "resource-exhausted",
  TOO_MANY_WRITES: "resource-exhausted",
  ROOM_CODES_EXHAUSTED: "resource-exhausted",
};
const RETRYABLE = new Set<StoreErrorKind>(["CONTENTION", "UNAVAILABLE"]);
const CLIENT_FAULTS = new Set(["unauthenticated", "invalid-argument", "not-found", "permission-denied", "failed-precondition", "already-exists", "out-of-range"]);
const INTERNAL_MESSAGE = "Something went wrong.";
const LIMIT_MESSAGE = "LIMIT_REACHED";
const INVALID_MESSAGE = "INVALID_REQUEST";
const AUTH_MESSAGE = "Sign in required.";
const GATE_REASONS = new Set(["CLIENT_OUTDATED"]);

const DETAILS: Readonly<Record<string, readonly string[]>> = DETAIL_BY_CODE as Readonly<Record<string, readonly string[]>>;

/** The contracts' closed `ErrorCode` set: a reason outside it is a handler bug (the `internal` path), never a body. */
const CODES: ReadonlySet<string> = new Set(ERROR_CODES);

/**
 * LLD 5 section 5.2: `HttpsError` messages come from a fixed table. These are the wrapper's own messages (the four
 * fixed ones plus the wire reasons), so a handler-built message that is not one of them is replaced.
 */
const FIXED_MESSAGES: ReadonlySet<string> = new Set<string>([AUTH_MESSAGE, INVALID_MESSAGE, LIMIT_MESSAGE, INTERNAL_MESSAGE, ...ERROR_CODES, ...GATE_REASONS]);

/** The fixed message for an error code: the code itself, except the three the table words differently. */
function messageFor(code: string): string {
  return code === "resource-exhausted" ? LIMIT_MESSAGE : code === "internal" ? INTERNAL_MESSAGE : code;
}

/**
 * The key-reuse / malformed-handler refusal (LLD 5 section 5.1, API5): `HttpsError("invalid-argument", "INVALID_REQUEST")`
 * with no details. A handler raises it for a ledger replay whose fingerprint differs; the wrapper turns it into one
 * `api.done` line at `INVALID_REQUEST` and a fixed message, so no payload value or key can leak.
 */
export function invalidRequest(): HttpsError {
  return new HttpsError("invalid-argument", INVALID_MESSAGE);
}

/** Marks an `HttpsError` whose `api.done` line is already written, so `fail` does not log the same call twice. */
const LOGGED = Symbol("api.done logged");
type MaybeLogged = HttpsError & { [LOGGED]?: true };
const marked = (e: HttpsError): HttpsError => {
  (e as MaybeLogged)[LOGGED] = true;
  return e;
};

// The wrapper's clock (the Engine's is injected; this is the end-to-end latency of a call).
const now = (): number => Date.now();

/** A wait time on the wire: at least 1 s, rounded up to whole seconds; a non-finite value defaults to 1 s. */
const retryAfterOf = (ms: unknown): number => Math.max(1000, Math.ceil((typeof ms === "number" && Number.isFinite(ms) ? ms : 1000) / 1000) * 1000);

/** A *returned* rejection body gets the same treatment as a thrown one, before the strict output parse. */
function normaliseReturned(out: object): Record<string, unknown> {
  const body = out as Record<string, unknown>;
  if (body["ok"] !== false) return body;
  const normalised = { ...body };
  if (body["reason"] === "RATE_LIMITED") normalised["retryAfterMs"] = retryAfterOf(body["retryAfterMs"]);
  else delete normalised["retryAfterMs"];
  return normalised;
}

/** One body builder for every rejection: `detail` survives only when `DETAIL_BY_CODE` allows it for the reason (API3). */
function bodyOf(e: RejectionError, callable: string): Rejection {
  const reason = e.reason;
  const allowed = DETAILS[reason] ?? [];
  let detail = e.detail;
  if (detail !== undefined && !allowed.includes(detail)) {
    // A bug signal, not request data: the handler built a detail outside the closed set.
    safeLog({ event: "api.detail.stripped", callable, reason });
    detail = undefined;
  }
  const body: Rejection = { ok: false, reason, version: e.version, sv: CONTRACT_V };
  if (detail !== undefined) body.detail = detail;
  // `retryAfterMs` appears on RATE_LIMITED only (sections 2.3 and 5.1); every other rejection drops a handler's value.
  if (reason === "RATE_LIMITED") body.retryAfterMs = retryAfterOf(e.retryAfterMs);
  return body;
}

/** The outcome lines: one `api.done` per call, carrying how far it got (principalKind `none` and clientV `none` before the gate). */
class CallLog {
  readonly t0 = now();
  private kindNow: PrincipalKind | "none" = "none";
  private v: number | "none" = "none";
  constructor(private readonly callable: string, private readonly passthrough = false) {}

  set principalKind(k: PrincipalKind) {
    this.kindNow = k;
  }

  set clientV(v: number) {
    this.v = v;
  }

  private get base(): LogFields {
    // `clientV` is absent before the gate (the logger has no "unknown" value); `principalKind` is `none` until step 5.
    return { event: "api.done", callable: this.callable, principalKind: this.kindNow, clientV: this.v === "none" ? undefined : this.v, latencyMs: now() - this.t0 } as LogFields;
  }

  /** A rejection body: logged at WARNING, like every `outcome: "rejected"` line (LLD 5 section 9). */
  rejected(body: Rejection, reason: string): Rejection {
    safeLog({ ...this.base, outcome: "rejected", reason });
    return body;
  }

  /** A malformed body: the log reason carries the zod paths only, never an issue message or a value. Returns the error to throw. */
  invalid(paths: readonly (readonly PropertyKey[])[]): HttpsError {
    safeLog({ ...this.base, outcome: "rejected", reason: `${INVALID_MESSAGE}:${paths.map((p) => p.map(String).join(".")).join(",")}` });
    return marked(new HttpsError("invalid-argument", INVALID_MESSAGE));
  }

  error(reason: string, e?: unknown): never {
    safeLog({ ...this.base, outcome: "error", reason });
    if (e !== undefined) logError(e);
    throw marked(new HttpsError("internal", INTERNAL_MESSAGE));
  }

  /** The mapper of LLD 5 section 5.1. Returns a body, or throws the mapped HttpsError. */
  fail(e: unknown): Rejection {
    if (e instanceof RejectionError) {
      // A reason outside the closed set is a handler bug, not a client-facing refusal: the `internal` path, never a body.
      if (!CODES.has(e.reason)) return this.error("INTERNAL", new Error(`unknown rejection reason: ${String(e.reason)}`));
      return this.rejected(bodyOf(e, this.callable), e.reason);
    }
    if (e instanceof HttpsError) {
      // Already logged where it was raised (`invalid`, `error`): one `api.done` per call, rethrow as it is.
      if ((e as MaybeLogged)[LOGGED] === true) throw e;
      // An HttpsError from a handler (a bug) or from the gate. A log-only gate reason is its own message; the fixed
      // `INVALID_REQUEST` is its own log reason (LLD 5 section 5.1); every other code is its own reason.
      const gate = GATE_REASONS.has(e.message);
      const fixed = gate ? e.message : e.message === INVALID_MESSAGE ? INVALID_MESSAGE : e.code;
      safeLog({ ...this.base, outcome: CLIENT_FAULTS.has(e.code) ? "rejected" : "error", reason: fixed });
      // The store harness is emulator-only and its suites read its diagnostics; it never deploys.
      if (this.passthrough) throw e;
      // LLD 5 section 5.2: the code survives, the message comes from the fixed table, and `details` survive only for the
      // gate's `{reason, minV, sv}` (never a handler's own).
      throw new HttpsError(e.code, FIXED_MESSAGES.has(e.message) ? e.message : messageFor(e.code), gate ? { reason: e.message, minV: MIN_V, sv: CONTRACT_V } : undefined);
    }
    if (e instanceof StoreError) {
      const code = STORE_CODE[e.kind];
      safeLog({ ...this.base, outcome: "error", reason: e.kind });
      if (!RETRYABLE.has(e.kind)) logError(e);
      // The StoreError message may carry an id or a payload fragment: the client never sees it.
      throw new HttpsError(code, code === "resource-exhausted" ? LIMIT_MESSAGE : code === "internal" ? INTERNAL_MESSAGE : code);
    }
    return this.error("INTERNAL", e);
  }

  ok(body: Record<string, unknown>): Record<string, unknown> {
    // `replay` is emitted only when the body says so: the metric `dc_idem_replay_total` counts ledger hits (LLD 5 §9).
    safeLog({ ...this.base, outcome: "ok", ...(body["replay"] === true ? { replay: true } : {}) });
    return body;
  }

  /**
   * A parsed output body. A rejection body (`ok:false`) is logged as `rejected` with its `reason`: LLD 5 section 6.1's
   * `command` handler *returns* Engine rejections, so classifying it as `ok` would feed `dc_api_total{outcome=ok}`.
   */
  finish(body: Record<string, unknown>): Record<string, unknown> {
    const reason = body["reason"];
    if (body["ok"] === false && typeof reason === "string") {
      safeLog({ ...this.base, outcome: "rejected", reason });
      return body;
    }
    return this.ok(body);
  }
}

/**
 * The guard a spec runs with: its own, else the real default (LLD 4 section 2.2's refusal half). Exported so a unit test
 * pins the wrapper's actual resolution, not a copy of it; #42's callables do not pass one either.
 */
export const guardFor = (s: { seatGuard?: SeatGuard }): SeatGuard => s.seatGuard ?? defaultSeatGuard;

export function defineCallable<I extends { v: number }, O extends Body>(s: CallableSpec<I, O>): CallableFunction<unknown, Promise<O>> {
  if (REGISTRY.has(s.name)) throw new Error(`defineCallable: duplicate callable name ${s.name}`);
  const options = { region: REGION, serviceAccount: FN_RUNTIME, enforceAppCheck: true, consumeAppCheckToken: false, ...s.runtime } as const;
  REGISTRY.set(s.name, {
    allow: s.allow,
    options,
    input: s.input,
    output: s.output,
    limits: s.limits,
    runtime: s.runtime,
    ...(s.seatGuard === undefined ? {} : { seatGuard: s.seatGuard }),
    ...(s.gameIdOf === undefined ? {} : { gameIdOf: s.gameIdOf as (input: never) => GameId }),
  });
  const guard = guardFor(s);
  const deps = s.deps ?? productionDeps;

  return onCall(options, async (req: CallableRequest) => {
    const line = new CallLog(s.name, s.passthroughErrors === true);
    try {
      // 2. Auth presence.
      if (!req.auth && !s.allow.includes("guest")) throw new HttpsError("unauthenticated", AUTH_MESSAGE);
      // 3a. Version gate: before anything reads the body.
      const gate = gateVersion(req.data);
      // The gate's answer is on the line either way: `dc_client_outdated_total` labels on `clientV`, so a refusal must
      // carry the version that was refused (0 for an absent or malformed `v`).
      line.clientV = gate.clientV;
      if (!gate.ok) {
        // `HttpsError`'s message is the literal log/gate reason (section 5.1: `CLIENT_OUTDATED`), details carry the rest.
        throw new HttpsError("failed-precondition", "CLIENT_OUTDATED", { reason: "CLIENT_OUTDATED", minV: MIN_V, sv: CONTRACT_V });
      }
      // 3b. Parse: strips unknown fields (the skew tolerance of API9), never echoes a value.
      const parsed = s.input.safeParse(req.data);
      if (!parsed.success) throw line.invalid(parsed.error.issues.map((i) => i.path));
      const input = parsed.data as I;
      // 4. Rate limit (LLD 5 section 7): derive the IP, let the builder declare its buckets, then consume them atomically.
      const firestore = db();
      const provider = (req.auth?.token.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider ?? "";
      const uid = req.auth?.uid ?? null;
      // The header the front end appended last, adjusted by TRUSTED_HOPS; never `req.ip` or the socket (section 7.2).
      const ip = clientIp(req.rawRequest.headers, TRUSTED_HOPS.value());
      let hashed: string | null | undefined;
      const ipHash = (): string | null => {
        // The salt is read (and the address hashed) only if a builder asks for `ipHash`: `ping` must not need a secret.
        if (hashed === undefined) hashed = ip === null ? null : hashIp(ip);
        return hashed;
      };
      const ctx: LimitCtx<I> = { db: firestore, uid, provider, input, get ipHash() { return ipHash(); } };
      // A builder can refuse (`throw reject(...)`) or ask for as many buckets as it needs. The specs below are the only
      // place a bucket's limit lives (`api/limits.ts` section 7.3); the refuse decision is `consume`'s.
      const specs = await s.limits(ctx);
      // `ip.unresolved` means the derived header shape changed, not that this call had no IP bucket: only a declared
      // IP-keyed bucket makes a missing IP alert-worthy (section 7.2 and section 9).
      if (ip === null && specs.some((x) => isIpBucket(x.kind))) safeLog({ event: "ip.unresolved", callable: s.name });
      // A call with nothing to count (all raws null, or no specs) writes nothing and reads no secret.
      const counts = specs.some((x) => x.raw !== null);
      // The `later` factory keeps the raw IP in the wrapper: a handler's deferred `consumeMore` denial still logs `ipHash`
      // (LLD 5 section 7.1). It is only built when that handler asks.
      const handle = await consume(firestore, specs, counts ? productionLimiter({ callable: s.name, ip, uid }) : undefined, () => productionLimiter({ callable: s.name, ip, uid }));
      // 5. Principal, `allow`, then the seat guard for a seat on a game-scoped callable (LLD 4 2.2 takes the wrapper's clock).
      const principal = principalOf(req.auth);
      line.principalKind = principal.kind;
      if (!s.allow.includes(principal.kind)) throw new RejectionError("NOT_AUTHORIZED");
      if (principal.kind === "seat" && s.gameIdOf !== undefined) await guard.assertSeatLive(firestore, principal, s.gameIdOf(input), now());
      // 6. The handler.
      const out = await s.handler({ input, principal, deps, limits: handle, req });
      // 7. Strict output: a field the schema does not name never leaves; a body that does not parse is a failure. A
      // returned rejection is normalised first (same `retryAfterMs` rule as a thrown one, sections 5.1 and 7.1).
      const strict = s.output.safeParse({ ...normaliseReturned(out), sv: CONTRACT_V });
      if (!strict.success) line.error("INTERNAL", new Error("output schema failure"));
      // A returned rejection body is logged as `rejected` (never `ok`); the wrapper writes the one `api.done` line.
      return line.finish(strict.data as Record<string, unknown>) as O;
    } catch (e) {
      return line.fail(e) as O;
    }
  }) as CallableFunction<unknown, Promise<O>>;
}

/** @deprecated The wrapper is `defineCallable` (LLD 5 conflict 1). */
export const callable = defineCallable;
