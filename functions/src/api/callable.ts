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
import { log, logError } from "../log";
import type { LogFields } from "../log";
import { StoreError } from "../store/errors";
import type { StoreErrorKind } from "../store";
import { consume } from "./limits";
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
// `limits` and the seat guard are stubs in this step (#39 and #41/#42 replace them), and `principalOf` is deliberately
// thin; see each module's header.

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
// The `firebase-tools` deploy rejects a bare account name (`fn-runtime`) and resolves this project-relative form to
// `fn-runtime@<projectId>.iam.gserviceaccount.com` (proven by the first deploy, #15); the project id stays out of the
// code (P2).
export const FN_RUNTIME = "fn-runtime@";

/** Runtime shapes (LLD 5 section 3.2). `command` here is the shape under test (decision #6); the 512MiB/40 target is not this step. */
export const RT = {
  command: {
    memory: "256MiB",
    cpu: 1,
    timeoutSeconds: 10,
    minInstances: defineInt("COMMAND_MIN_INSTANCES", { default: 0 }),
    maxInstances: 3,
    concurrency: 80,
  },
  /** The emulator-only store harness (#33, never deployed): the command shape with room for the integration suites. */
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
  /** Secrets this function reads; bound by the deploy, never in code (LLD 0 section 7). Nothing binds one until #39. */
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

/** Marks an `HttpsError` whose `api.done` line is already written, so `fail` does not log the same call twice. */
const LOGGED = Symbol("api.done logged");
type MaybeLogged = HttpsError & { [LOGGED]?: true };
const marked = (e: HttpsError): HttpsError => {
  (e as MaybeLogged)[LOGGED] = true;
  return e;
};

// The wrapper's clock (the Engine's is injected; this is the end-to-end latency of a call).
const now = (): number => Date.now();

function safeLog(fields: LogFields): void {
  try {
    log(fields);
  } catch {
    // Logging must never change the result of a call.
  }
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
  if (reason === "RATE_LIMITED") {
    // A RATE_LIMITED body always owes a wait time (section 7.1 rounds the remaining lock up to whole seconds).
    body.retryAfterMs = e.retryAfterMs ?? 1000;
  }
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
      // An HttpsError from a handler (a bug) or from the gate. A log-only gate reason is its own message; every other code
      // is its own reason.
      const gate = GATE_REASONS.has(e.message);
      safeLog({ ...this.base, outcome: CLIENT_FAULTS.has(e.code) ? "rejected" : "error", reason: gate ? e.message : e.code });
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
    safeLog({ ...this.base, outcome: "ok" });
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
  const guard = s.seatGuard ?? defaultSeatGuard;
  const deps = s.deps ?? productionDeps;

  return onCall(options, async (req: CallableRequest) => {
    const line = new CallLog(s.name, s.passthroughErrors === true);
    try {
      // 2. Auth presence.
      if (!req.auth && !s.allow.includes("guest")) throw new HttpsError("unauthenticated", AUTH_MESSAGE);
      // 3a. Version gate: before anything reads the body.
      const gate = gateVersion(req.data);
      if (!gate.ok) {
        // `HttpsError`'s message is the literal log/gate reason (section 5.1: `CLIENT_OUTDATED`), details carry the rest.
        throw new HttpsError("failed-precondition", "CLIENT_OUTDATED", { reason: "CLIENT_OUTDATED", minV: MIN_V, sv: CONTRACT_V });
      }
      line.clientV = gate.clientV;
      // 3b. Parse: strips unknown fields (the skew tolerance of API9), never echoes a value.
      const parsed = s.input.safeParse(req.data);
      if (!parsed.success) throw line.invalid(parsed.error.issues.map((i) => i.path));
      const input = parsed.data as I;
      // 4. Rate limit (the allow-all stub until #39: no read, no hash, no secret).
      const firestore = db();
      const provider = (req.auth?.token.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider ?? "";
      // The plan (a builder can refuse: its `throw reject(...)` is a body), then the stub's consume (no read, no secret
      // until #39). A `limits(...)` bucket's `limit` is the bucket rule; the refuse decision is `consume`'s (#39).
      // `ipHash` is null until #39 derives it from `req.rawRequest` with `TRUSTED_HOPS`: no per-IP bucket can fire yet,
      // which is honest while the limiter is allow-all (the unit tests of `consume` cannot see it until #39).
      const handle = await consume(firestore, await s.limits({ db: firestore, uid: req.auth?.uid ?? null, provider, ipHash: null, input }));
      // 5. Principal, `allow`, then the seat guard for a seat on a game-scoped callable (LLD 4 2.2 takes the wrapper's clock).
      const principal = principalOf(req.auth);
      line.principalKind = principal.kind;
      if (!s.allow.includes(principal.kind)) throw new RejectionError("NOT_AUTHORIZED");
      if (principal.kind === "seat" && s.gameIdOf !== undefined) await guard.assertSeatLive(firestore, principal, s.gameIdOf(input), now());
      // 6. The handler.
      const out = await s.handler({ input, principal, deps, limits: handle, req });
      // 7. Strict output: a field the schema does not name never leaves; a body that does not parse is a failure.
      const strict = s.output.safeParse({ ...out, sv: CONTRACT_V });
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
