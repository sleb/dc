// The seat CLI for agent players at a mixed-table playtest (issue #111, M5). A human hosts and plays in the web UI; Claude
// Code subagents fill the other seats, one subagent per seat, each looping on this CLI. It is a client of the real
// callables (`joinGame`, `rejoin`, `command`) and of the seat's own projected view, exactly as the web client is.
//
//   bun scripts/playtest.ts join --game <gameId|ROOM> --name <name> [--seat <label>]
//   bun scripts/playtest.ts view [--brief] [--seat <label>]
//   bun scripts/playtest.ts command <type> [--payload <json>] [--expected-version <n>] [--key <k>] [--seat <label>]
//   bun scripts/playtest.ts round [--n <round>] [--seat <label>]
//   bun scripts/playtest.ts rejoin [--seat <label>]
//   bun scripts/playtest.ts leave [--seat <label> [--force] | --all [--force]]
//   bun scripts/playtest.ts cleanup [--seat <label> [--force] | --all [--force]]
//
// Each per-seat command (everything except `leave --all`, `cleanup --all` and bare `cleanup`) holds a per-seat lock
// `.playtest/<seat>.lock` (`v: 1` JSON with only `v`, `pid`, `host` and `startedAt`, mode 0600, created atomically via
// `StateIO.create`) for its duration: a concurrent command on the same seat exits 1 with `seat <seat> is in use by <pid>`
// (plus ` on <host>` when the holder is on another host) before any token call, callable or state write. A dead same-host
// pid, malformed lock or unknown version is taken over; a live or foreign-host lock is refused. Every takeover, release
// and stale sweep is ownership-checked through `StateIO.removeIf` (conditional remove of the exact record classified): a
// record that changed under the command is left untouched and re-read. A per-seat `leave`/`cleanup` removes state and
// lets its own release remove only the lock it holds; `leave --all --force` and `cleanup --all --force` remove a lock only
// through conditional removal of the record read, so a replacement added before teardown survives. `cleanup` sweeps
// stale orphan locks plus orphan `.claim`/`.tmp` files whose embedded pid is dead (or, when not provably same-host, aged)
// and leaves a live lock or live process temp with no state untouched. `leave --all` and `cleanup --all` refuse while any
// stored state exists (exit 1, one `playtest:` stderr line naming every stored seat and its game or pending state, no
// stdout, no token or callable call, states and locks untouched) unless `--force` is passed, which performs today's
// behavior and removes the locks; `--force` on `leave --seat`/`cleanup --seat` overrides a live lock, and bare
// `leave --force`/`cleanup --force` (without `--seat` or `--all`) is a usage error. State stays `v: 1` mode 0600; the
// lock carries no token or secret.
//
// Every subcommand takes `--project <id>` (default deepcuts-staging; a `demo-*` project means the local emulators),
// `--allow-project <id>` and `--state <path>`. Output is one JSON document on stdout, except `view --brief` (#131), which
// prints a few plain text lines (phase, turn, green card, judge, scores with the target, hand, departures, pause, progress
// and the rounds resolved since the seat's last brief look; at FINISHED/ENDED also the sorted standings, the winner or the
// host-ended note, and the final round); a typed server rejection is JSON on stdout with exit 1; anything else is one
// `playtest:` line on stderr. Exit codes: 0 ok, 1 failed or rejected, 2 usage or
// a refused project. No token, debug token or rejoin secret is ever printed: every value the run obtains is registered
// and redacted from everything it prints. The session (player id, refresh token, rejoin secret) lives in a gitignored
// state file written mode 0600 (`.playtest/<seat>.json` by default).
//
// App Check: `APPCHECK_DEBUG_TOKEN` when set; otherwise one `playtest-<timestamp>` debug token is registered for the
// invocation and deleted in a `finally`, with each register, exchange, delete and cleanup listing call bounded at 5 s
// (`tokenDeadlineMs` injectable for tests), including the async `gcloud` header spawn. Registration exposes the debug
// token's resource name, resource id, app id and project number through the injected seam so every value is redacted from
// output. For join, view, round, command, rejoin and leave (leave's pending-join removal is deferred until token
// acquisition succeeds), a pre-send token failure says the command was not sent and needs no `--key`; a failed
// post-result delete prints one redacted warning with `run cleanup to sweep it` and leaves the result and exit 0
// unchanged. `cleanup` sweeps tokens a crashed run left behind and bounds its listing and deletes at the same deadline,
// redacting their errors. The emulators accept any App Check header, so a `demo-*` project registers nothing. Real
// enforcement is proven on staging (#53).

import { randomUUID } from "node:crypto";
import { chmod, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { CONTRACT_V } from "../packages/contracts/src/version";
import { CommandEnvelopeSchema } from "../packages/contracts/src/commands";
import { CommandResponseLooseSchema, LOOSE_RESPONSES } from "../packages/contracts/src/callables";
import { GameIdSchema } from "../packages/contracts/src/ids";
import { RoundDocLooseSchema, RoundDocSchema, ViewDocLooseSchema, ViewDocSchema } from "../packages/contracts/src/view";
import type { RoundDocLoose } from "../packages/contracts/src/view";
import { messageOf, objectOf, parseFlags, stringOf } from "./cli";
import { emulatorHost } from "./emulator-ports";
import { formatBrief, isGameOver, waitTurnOf } from "./playtest-brief";
import type { WaitSighting } from "./playtest-brief";
import type { FlagSpec } from "./cli";
import { IDENTITY_API, TOKEN_CALL_DEADLINE_MS, callCallable, deleteDebugToken, exchangeDebugToken, listDebugTokens, registerDebugToken, tokenIdentifiersOf, webApiKey, withDeadline } from "./staging-client";
import type { CallResult, DebugTokenInfo, TokenIdentifiers } from "./staging-client";

const ROOT = join(import.meta.dir, "..");
const STAGING = "deepcuts-staging";
const REGION = "us-central1";
const TOKEN_PREFIX = "playtest";
/** A debug token younger than this may belong to a run in progress, so `cleanup` leaves it alone. */
const ORPHAN_AFTER_MS = 5 * 60 * 1000;
const SEAT_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SECRET_FRAGMENT = /#k=([A-Za-z0-9_-]{22})$/;
/** The most resolved rounds one `view --brief` reads; older new ones get a pointer line. */
const BRIEF_ROUNDS = 3;

// ---------------------------------------------------------------------------------------------------------------------
// The dependency seam
// ---------------------------------------------------------------------------------------------------------------------

export interface StateIO {
  read(path: string): Promise<string | null>;
  /** Writes the whole file, mode 0600 (the directory 0700 when it is created). */
  write(path: string, text: string): Promise<void>;
  /** Creates `path` atomically with the given text, mode 0600; true when created, false when the target already exists. */
  create(path: string, text: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  /** Removes `path` only when its content still equals `expected` (atomic ownership-checked removal); true when removed, false when missing or changed. */
  removeIf(path: string, expected: string): Promise<boolean>;
  /** File names (not paths) in `dir`; empty when it does not exist. */
  list(dir: string): Promise<string[]>;
  /** Modification time in ms, or null when missing; optional seam, used by cleanup's orphan age rule. */
  mtime?(path: string): Promise<number | null>;
}

/** Every outward-facing effect, injected so the decisions are tested without a network. */
export interface PlaytestDeps {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => number;
  uuid: () => string;
  mintToken: () => string;
  stateDir: string;
  state: StateIO;
  /** This process's pid and host, injected for lock ownership tests (defaults to the real process id and hostname). */
  pid?: number;
  host?: string;
  /** Whether a pid on this host is alive; defaults to `process.kill(pid, 0)` with EPERM counted as alive. */
  alive?: (pid: number) => boolean;
  /** Registers a newly minted debug token; resolves to the function that deletes it. The CLI bounds the call with `tokenDeadlineMs` and passes its abort signal. */
  registerDebugToken: (token: string, onRegistered?: (info: TokenIdentifiers) => void, signal?: AbortSignal) => Promise<(signal?: AbortSignal) => Promise<void>>;
  /** Exchanges a debug token for a real App Check token (the JWT the callables verify). */
  exchangeDebugToken: (debugToken: string, signal?: AbortSignal) => Promise<string>;
  listDebugTokens: (signal?: AbortSignal) => Promise<DebugTokenInfo[]>;
  deleteDebugToken: (name: string, signal?: AbortSignal) => Promise<void>;
  /** Per-token-call deadline in ms; defaults to TOKEN_CALL_DEADLINE_MS (5 s). */
  tokenDeadlineMs?: number | undefined;
  /** One callable call; `idToken` becomes the `Authorization` header. */
  call: (name: string, data: unknown, appCheckToken?: string, idToken?: string) => Promise<CallResult>;
  signInWithCustomToken: (customToken: string, appCheckToken: string) => Promise<{ idToken: string; refreshToken: string }>;
  refreshIdToken: (refreshToken: string, appCheckToken: string) => Promise<{ idToken: string; refreshToken: string }>;
  /** The seat's own `games/{gameId}/views/seat:{gameId}:{playerId}` document, decoded; `doc` only on 200. */
  readViewDoc: (gameId: string, playerId: string, idToken: string, appCheckToken: string) => Promise<{ status: number; doc?: unknown }>;
  /** `games/{gameId}/rounds/{round}`, decoded; readable by any signed-in user under the rules. `doc` only on 200. */
  readRoundDoc: (gameId: string, round: number, idToken: string, appCheckToken: string) => Promise<{ status: number; doc?: unknown }>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Guard, flags
// ---------------------------------------------------------------------------------------------------------------------

/** The project guard: staging, an emulator `demo-*` project, or the one the operator names. Null when allowed. */
export function checkProject(project: string, allow?: string): string | null {
  if (project === STAGING || project.startsWith("demo-")) return null;
  if (allow === project) return null;
  return `refusing project ${project}: the seat CLI plays only on ${STAGING} or an emulator demo- project. If this is intended, pass --allow-project ${project}`;
}

const FLAGS: Record<string, FlagSpec> = {
  project: { kind: "string", default: STAGING },
  "allow-project": { kind: "string" },
  seat: { kind: "string", default: "seat1" },
  state: { kind: "string" },
  game: { kind: "string" },
  name: { kind: "string" },
  payload: { kind: "string" },
  "expected-version": { kind: "int", min: 0, unit: "non-negative whole number" },
  key: { kind: "string" },
  n: { kind: "int", min: 1, unit: "whole number of 1 or more" },
};

const USAGE = `usage: bun scripts/playtest.ts <join|view|round|command|rejoin|leave|cleanup> [options]
  join --game <gameId|ROOM> --name <name> [--seat <label>]
  view [--brief] [--seat <label>]     --brief prints plain text lines instead of JSON
  round [--n <round>] [--seat <label>]
  command <type> [--payload <json>] [--expected-version <n>] [--key <k>] [--seat <label>]
  rejoin [--seat <label>]
  leave [--seat <label> [--force] | --all [--force]]
  cleanup [--seat <label> [--force] | --all [--force]]
        --all on leave/cleanup refuses while any seat state exists; --force performs today's leave/cleanup and removes locks
        --force on leave/cleanup --seat overrides a live seat lock; --force needs --seat or --all on leave/cleanup
  common: --project <id> (default ${STAGING}) --allow-project <id> --state <path>`;

class UsageError extends Error {}
/** An expected failure with a message that is safe once redacted: exit 1. */
class Failure extends Error {}
/** The seat's session cannot be used any more (revoked, expired, refused). */
class SessionLost extends Failure {}

type Sub = "join" | "view" | "round" | "command" | "rejoin" | "leave" | "cleanup";
const SUBS: readonly Sub[] = ["join", "view", "round", "command", "rejoin", "leave", "cleanup"];

interface Parsed {
  sub: Sub;
  type?: string;
  all: boolean;
  brief: boolean;
  /** `--force` overrides a live lock on a per-seat leave/cleanup and the --all state guard. */
  force: boolean;
  /** `--seat` was given explicitly (cleanup then removes that seat's state). */
  seatGiven: boolean;
  project: string;
  allow: string | undefined;
  seat: string;
  statePath: string | undefined;
  game: string | undefined;
  name: string | undefined;
  payload: string | undefined;
  expectedVersion: number | undefined;
  key: string | undefined;
  n: number | undefined;
}

function parseArgv(argv: readonly string[]): Parsed {
  const [sub, ...rest] = argv;
  if (!SUBS.includes(sub as Sub)) throw new UsageError(sub === undefined ? "no subcommand" : `unknown subcommand ${sub}`);
  const all = rest.includes("--all");
  const brief = rest.includes("--brief");
  const force = rest.includes("--force");
  const args = rest.filter((a) => a !== "--all" && a !== "--brief" && a !== "--force");
  let type: string | undefined;
  if (sub === "command" && args[0] !== undefined && !args[0].startsWith("--")) type = args.shift();
  const flags = parseFlags(args, FLAGS);
  if (typeof flags === "string") throw new UsageError(flags);
  if (sub === "command" && type === undefined) throw new UsageError("command needs a type, for example `command saveDraft --payload '{\"red\":[],\"green\":[]}'`");
  if (flags["n"] !== undefined && sub !== "round") throw new UsageError("--n applies to round only");
  if (all && sub !== "leave" && sub !== "cleanup") throw new UsageError("--all applies to leave and cleanup only");
  if (brief && sub !== "view") throw new UsageError("--brief applies to view only");
  if (force && sub !== "leave" && sub !== "cleanup") throw new UsageError("--force applies to leave and cleanup only");
  const seatGiven = rest.includes("--seat");
  if (force && (sub === "leave" || sub === "cleanup") && !all && !seatGiven) throw new UsageError(`--force on ${sub} needs --seat <label> or --all`);
  const seat = String(flags["seat"]);
  if (!SEAT_RE.test(seat)) throw new UsageError("--seat must be 1 to 32 letters, digits, - or _");
  if (all && flags["state"] !== undefined) throw new UsageError("--all and --state cannot be combined");
  if (sub === "join" && (flags["game"] === undefined || flags["name"] === undefined)) throw new UsageError("join needs --game <gameId|ROOM> and --name <name>");
  return {
    sub: sub as Sub,
    ...(type === undefined ? {} : { type }),
    all,
    brief,
    force,
    seatGiven,
    project: String(flags["project"]),
    allow: flags["allow-project"] === undefined ? undefined : String(flags["allow-project"]),
    seat,
    statePath: flags["state"] === undefined ? undefined : String(flags["state"]),
    game: flags["game"] === undefined ? undefined : String(flags["game"]),
    name: flags["name"] === undefined ? undefined : String(flags["name"]),
    payload: flags["payload"] === undefined ? undefined : String(flags["payload"]),
    expectedVersion: flags["expected-version"] === undefined ? undefined : Number(flags["expected-version"]),
    key: flags["key"] === undefined ? undefined : String(flags["key"]),
    n: flags["n"] === undefined ? undefined : Number(flags["n"]),
  };
}

/** The commands whose envelope needs `expectedVersion`, derived from the contract so it cannot drift from it. */
export const REQUIRES_EXPECTED: ReadonlySet<string> = new Set(
  CommandEnvelopeSchema.options.filter((o) => !o.shape.expectedVersion.safeParse(undefined).success).map((o) => o.shape.type.value),
);

// ---------------------------------------------------------------------------------------------------------------------
// The state file
// ---------------------------------------------------------------------------------------------------------------------

interface SeatState {
  v: 1;
  project: string;
  gameId?: string;
  playerId?: string;
  refreshToken?: string;
  rejoinSecret?: string;
  /** Set only between sending `joinGame` and persisting its answer: a credential until the first sign-in (LLD 4 4.1). */
  joinKey?: string;
  joinTarget?: string;
  joinName?: string;
  /** The last resolved round `view --brief` reported (#131); only the brief view writes it. */
  seenResolved?: number;
  /** The local first sighting of the current wait (#174); optional, only `view --brief` writes it. */
  waitSeen?: WaitSighting;
}

interface Ctx {
  d: PlaytestDeps;
  p: Parsed;
  secrets: Set<string>;
}

const track = (ctx: Ctx, ...values: (string | undefined)[]): void => {
  for (const v of values) if (v) ctx.secrets.add(v);
};

/** Everything printed passes through here: every value this run obtained or read is replaced. */
const safe = (ctx: Ctx, text: string): string => [...ctx.secrets].sort((a, b) => b.length - a.length).reduce((t, s) => t.replaceAll(s, "<redacted>"), text);
const say = (ctx: Ctx, value: unknown): void => ctx.d.out(safe(ctx, JSON.stringify(value)));
const warn = (ctx: Ctx, line: string): void => ctx.d.err(`playtest: ${safe(ctx, line)}`);
/** Plain text lines (`view --brief` only), through the same redaction. */
const sayText = (ctx: Ctx, lines: readonly string[]): void => ctx.d.out(safe(ctx, lines.join("\n")));

const pathFor = (ctx: Ctx, seat: string): string => (ctx.p.statePath !== undefined && seat === ctx.p.seat ? ctx.p.statePath : join(ctx.d.stateDir, `${seat}.json`));

async function load(ctx: Ctx, seat: string): Promise<SeatState | null> {
  const text = await ctx.d.state.read(pathFor(ctx, seat));
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Failure(`the state file for seat ${seat} is unreadable; run \`cleanup --seat ${seat}\` and join again`);
  }
  const s = objectOf(parsed);
  if (s["v"] !== 1) throw new Failure(`the state file for seat ${seat} has an unknown version; run \`cleanup --seat ${seat}\` and join again`);
  const state = s as unknown as SeatState;
  if (state.project !== ctx.p.project) throw new Failure(`seat ${seat} was joined on project ${state.project}, not ${ctx.p.project}`);
  track(ctx, state.refreshToken, state.rejoinSecret, state.joinKey);
  return state;
}

const save = (ctx: Ctx, seat: string, state: SeatState): Promise<void> => ctx.d.state.write(pathFor(ctx, seat), JSON.stringify(state));

// ---------------------------------------------------------------------------------------------------------------------
// The per-seat advisory lock: .playtest/<seat>.lock, v1, only v/pid/host/startedAt (#189)
// ---------------------------------------------------------------------------------------------------------------------

interface LockRecord {
  v: 1;
  pid: number;
  host: string;
  startedAt: number;
}

const LOCK_KEYS = ["host", "pid", "startedAt", "v"];
const lockPathFor = (ctx: Ctx, seat: string): string => join(ctx.d.stateDir, `${seat}.lock`);
const currentPid = (ctx: Ctx): number => ctx.d.pid ?? process.pid;
const currentHost = (ctx: Ctx): string => ctx.d.host ?? hostname();
const isAlive = (ctx: Ctx, pid: number): boolean => (ctx.d.alive ?? processAlive)(pid);

function parseLock(text: string): LockRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const o = objectOf(parsed);
  const keys = Object.keys(o).sort();
  if (keys.length !== LOCK_KEYS.length || keys.some((k, i) => k !== LOCK_KEYS[i])) return null;
  const pid = o["pid"];
  const host = o["host"];
  const startedAt = o["startedAt"];
  if (o["v"] !== 1) return null;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof host !== "string" || host.length === 0) return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  return { v: 1, pid, host, startedAt };
}

/** A same-host lock is held while its pid is alive; a foreign-host lock is conservatively held. Malformed locks are stale. */
function lockIsHeld(ctx: Ctx, lock: LockRecord): boolean {
  return lock.host !== currentHost(ctx) || isAlive(ctx, lock.pid);
}

function refusalFor(ctx: Ctx, seat: string, lock: LockRecord): Failure {
  const where = lock.host === currentHost(ctx) ? "" : ` on ${lock.host}`;
  return new Failure(`seat ${seat} is in use by ${lock.pid}${where}`);
}

/**
 * Creates this command's lock atomically; takes over a stale lock; refuses a live or foreign-host lock unless --force.
 * Every takeover is an ownership-checked conditional removal of the exact record read: if the record changed under the
 * command (another contender claimed it), the removal does nothing, the command re-reads, and a fresh live lock is
 * refused even when --force was given. --force therefore overrides at most the one held lock classified on its attempt.
 */
async function acquireLock(ctx: Ctx, seat: string): Promise<LockRecord> {
  const path = lockPathFor(ctx, seat);
  const mine: LockRecord = { v: 1, pid: currentPid(ctx), host: currentHost(ctx), startedAt: ctx.d.now() };
  const text = JSON.stringify(mine);
  let forceAvailable = ctx.p.force;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (await ctx.d.state.create(path, text)) return mine;
    const stored = await ctx.d.state.read(path);
    if (stored === null) continue;
    const lock = parseLock(stored);
    if (lock !== null && lockIsHeld(ctx, lock)) {
      if (!forceAvailable) throw refusalFor(ctx, seat, lock);
    }
    // Force is spent on this one classified record; a failed claim re-reads and refuses a newly appeared live lock.
    forceAvailable = false;
    if (!(await ctx.d.state.removeIf(path, stored))) continue;
  }
  throw new Failure(`could not acquire the lock for seat ${seat}`);
}

/** Removes only this command's own lock; a lock replaced after the read is left untouched by the conditional removal. */
async function releaseLock(ctx: Ctx, seat: string, mine: LockRecord): Promise<void> {
  const path = lockPathFor(ctx, seat);
  const stored = await ctx.d.state.read(path);
  if (stored === null) return;
  const lock = parseLock(stored);
  if (lock === null) return;
  if (lock.v === mine.v && lock.pid === mine.pid && lock.host === mine.host && lock.startedAt === mine.startedAt) {
    await ctx.d.state.removeIf(path, stored);
  }
}

/** Tracks secrets already stored for this seat before a lock refusal prints anything: refusal lines still pass through redaction. */
async function trackStoredSecrets(ctx: Ctx, seat: string): Promise<void> {
  let text: string | null;
  try {
    text = await ctx.d.state.read(pathFor(ctx, seat));
  } catch {
    return;
  }
  if (text === null) return;
  try {
    const o = objectOf(JSON.parse(text));
    const value = (k: string): string | undefined => (typeof o[k] === "string" ? (o[k] as string) : undefined);
    track(ctx, value("refreshToken"), value("rejoinSecret"), value("joinKey"));
  } catch {
    // load reports the unreadable state in its own wording.
  }
}

function needSession(seat: string, state: SeatState | null): asserts state is SeatState & { gameId: string; playerId: string } {
  if (state === null || state.gameId === undefined || state.playerId === undefined) {
    throw new Failure(`no session for seat ${seat}: run \`join --game <gameId|ROOM> --name <name> --seat ${seat}\` first`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// App Check, calls
// ---------------------------------------------------------------------------------------------------------------------

const tokenDeadlineMs = (ctx: Ctx): number => ctx.d.tokenDeadlineMs ?? TOKEN_CALL_DEADLINE_MS;

/** Runs `fn` with an App Check token: the env debug token, or one registered for this invocation and deleted after. */
async function withAppCheck<T>(ctx: Ctx, fn: (appCheck: string) => Promise<T>): Promise<T> {
  const deadline = tokenDeadlineMs(ctx);
  let debugToken = (ctx.d.env["APPCHECK_DEBUG_TOKEN"] ?? "").trim();
  let release: ((signal?: AbortSignal) => Promise<void>) | undefined;
  track(ctx, debugToken);
  if (!debugToken) {
    const minted = ctx.d.mintToken();
    track(ctx, minted);
    try {
      release = await withDeadline(
        "registering an App Check debug token",
        (signal) =>
          ctx.d.registerDebugToken(
            minted,
            (info) => track(ctx, info.debugToken, info.appId, info.resourceName, info.resourceId, info.projectNumber),
            signal,
          ),
        deadline,
      );
    } catch (e) {
      // The token call failed before any command callable: the command was never sent, so no --key is involved.
      throw new Failure(`could not register an App Check debug token (${messageOf(e)}): the command was not sent and needs no --key. Set APPCHECK_DEBUG_TOKEN to a token registered in the console, or sign in with \`gcloud auth application-default login\``);
    }
    debugToken = minted;
  }
  try {
    let appCheck: string;
    try {
      appCheck = await withDeadline("exchanging the App Check debug token", (signal) => ctx.d.exchangeDebugToken(debugToken, signal), deadline);
    } catch (e) {
      throw new Failure(`could not exchange the App Check debug token for an App Check token (${messageOf(e)}): the command was not sent and needs no --key`);
    }
    track(ctx, appCheck);
    return await fn(appCheck);
  } finally {
    if (release) {
      try {
        await withDeadline("deleting the App Check debug token registered for this run", (signal) => release(signal), deadline);
      } catch (e) {
        warn(ctx, `could not delete the App Check debug token registered for this run (${messageOf(e)}); run cleanup to sweep it`);
      }
    }
  }
}

type Rejected = { ok: false; reason: string; version: number; detail?: string | undefined; retryAfterMs?: number | undefined; sv: number };

/** One callable, parsed with the loose contract schema; a transport failure throws, a typed `ok:false` is returned. */
async function callParsed<S extends { safeParse: (v: unknown) => { success: true; data: unknown } | { success: false } }>(
  ctx: Ctx, name: string, data: unknown, schema: S, appCheck: string, idToken?: string, hint = "",
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; rejection: Rejected }> {
  let res: CallResult;
  try {
    res = await ctx.d.call(name, data, appCheck, idToken);
  } catch (e) {
    throw new Failure(`${name} failed (${messageOf(e)})${hint}`);
  }
  // A definitive refusal is an answer, not a lost response: no retry hint.
  if (!res.ok) throw new Failure(`${name} was refused: ${res.code} (HTTP ${res.status})`);
  const parsed = schema.safeParse(res.result);
  if (!parsed.success) throw new Failure(`${name} answered a shape this CLI does not know; update the repo (git pull) and retry`);
  const body = objectOf(parsed.data);
  return body["ok"] === true ? { ok: true, body } : { ok: false, rejection: body as unknown as Rejected };
}

/** A typed rejection is the server's definitive answer: printed as JSON, exit 1. */
function rejected(ctx: Ctx, r: Rejected): number {
  say(ctx, r);
  return 1;
}

/** What the token endpoint answers when the refresh token itself is dead. */
const AUTH_REJECTED = /TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND/;

/**
 * A fresh ID token for the seat; the rotated refresh token is saved, and the state as saved is returned so a later write
 * cannot put the old refresh token back. A refused refresh means the seat is gone.
 */
async function idTokenFor<S extends SeatState>(ctx: Ctx, seat: string, state: S, appCheck: string): Promise<{ idToken: string; state: S }> {
  if (state.refreshToken === undefined) throw new SessionLost(`seat ${seat} has no signed-in session; run \`rejoin --seat ${seat}\``);
  let fresh: { idToken: string; refreshToken: string };
  try {
    fresh = await ctx.d.refreshIdToken(state.refreshToken, appCheck);
  } catch (e) {
    // Only an auth rejection means the seat is gone; a network drop, 5xx or 429 says nothing about the session.
    if (AUTH_REJECTED.test(messageOf(e))) throw new SessionLost(`seat ${seat}'s session is no longer valid (revoked or expired: ${messageOf(e)}); run \`rejoin --seat ${seat}\``);
    throw new Failure(`could not refresh seat ${seat}'s session (${messageOf(e)}); the session is kept, try again`);
  }
  track(ctx, fresh.idToken, fresh.refreshToken);
  if (fresh.refreshToken === state.refreshToken) return { idToken: fresh.idToken, state };
  const saved = { ...state, refreshToken: fresh.refreshToken };
  await save(ctx, seat, saved);
  return { idToken: fresh.idToken, state: saved };
}

// ---------------------------------------------------------------------------------------------------------------------
// view
// ---------------------------------------------------------------------------------------------------------------------

async function readView(ctx: Ctx, seat: string, state: SeatState & { gameId: string; playerId: string }, appCheck: string, idToken: string) {
  const res = await ctx.d.readViewDoc(state.gameId, state.playerId, idToken, appCheck);
  if (res.status === 404) throw new Failure(`no view document for seat ${seat} yet (the game or the seat does not exist)`);
  if (res.status === 401 || res.status === 403) {
    throw new SessionLost(`the view read for seat ${seat} was refused (HTTP ${res.status}): the seat was removed or reissued; run \`rejoin --seat ${seat}\``);
  }
  if (res.status !== 200) throw new Failure(`the view read answered HTTP ${res.status}`);
  const loose = ViewDocLooseSchema.safeParse(res.doc);
  if (!loose.success) throw new Failure("the view does not match this CLI's contract; update the repo (git pull) and retry");
  if (!ViewDocSchema.safeParse(res.doc).success) warn(ctx, "the view has values this CLI does not know; update the repo (git pull) for full fidelity");
  return loose.data;
}

async function cmdView(ctx: Ctx): Promise<number> {
  const seat = ctx.p.seat;
  const state = await load(ctx, seat);
  needSession(seat, state);
  return withAppCheck(ctx, async (appCheck) => {
    const fresh = await idTokenFor(ctx, seat, state, appCheck);
    const doc = await readView(ctx, seat, state, appCheck, fresh.idToken);
    if (doc.view === null) throw new Failure(`seat ${seat} has no view yet`);
    if (ctx.p.brief) return brief(ctx, seat, fresh.state, doc.view, appCheck, fresh.idToken);
    say(ctx, { ok: true, version: doc.version, view: doc.view, ...(doc.draft === undefined ? {} : { draft: doc.draft }), ...(doc.draftSeq === undefined ? {} : { draftSeq: doc.draftSeq }) });
    return 0;
  });
}

/**
 * `view --brief`: reads the rounds resolved since the seat's cursor (the newest BRIEF_ROUNDS of them; with no cursor, only
 * the last one), prints the brief, then saves the cursor. A round that cannot be read is a warning: the cursor stops
 * before it, so the next look tries it again, and the exit is still 0. At FINISHED/ENDED the last resolved round is also
 * printed as `Final round:` (#148): the loop above covers it when the cursor is behind, so it is read only when absent.
 */
async function brief(ctx: Ctx, seat: string, state: SeatState & { gameId: string }, view: NonNullable<Awaited<ReturnType<typeof readView>>["view"]>, appCheck: string, idToken: string): Promise<number> {
  const now = ctx.d.now();
  if (view.kind === "departed") {
    sayText(ctx, formatBrief(view, { rounds: [], seat, now }));
    if (state.waitSeen !== undefined) {
      const { waitSeen: _old, ...next } = state;
      await save(ctx, seat, next);
    }
    return 0;
  }
  const first = state.seenResolved === undefined;
  const after = first ? Math.max(view.resolved - 1, 0) : Math.min(state.seenResolved as number, view.resolved);
  const from = Math.max(after + 1, view.resolved - BRIEF_ROUNDS + 1);
  const rounds: RoundDocLoose[] = [];
  let seen = view.resolved;
  for (let n = from; n <= view.resolved; n += 1) {
    const r = await readBriefRound(ctx, state.gameId, n, seat, appCheck, idToken);
    if (r === null) {
      seen = n - 1;
      break;
    }
    rounds.push(r);
  }
  // The cursor never moves for this read: a failed final read only warns, and the next look tries it again. When the loop
  // above already read the last round it is taken from there (one read, one printed line, not a second copy in both blocks).
  let finalRound: RoundDocLoose | null = null;
  if (isGameOver(view.phase) && view.resolved >= 1) {
    const at = rounds.findIndex((r) => r.round === view.resolved);
    finalRound = at >= 0 ? (rounds.splice(at, 1)[0] ?? null) : await readBriefRound(ctx, state.gameId, view.resolved, seat, appCheck, idToken);
  }
  const wait = waitTurnOf(view);
  const stored = state.waitSeen;
  const matching = stored !== undefined && wait !== null && stored.version === wait.version && stored.turn === wait.turn && Number.isFinite(stored.at);
  const waitSeen: WaitSighting | undefined =
    wait === null ? undefined : matching ? { version: stored.version, turn: stored.turn, at: stored.at } : { version: wait.version, turn: wait.turn, at: now };
  sayText(ctx, formatBrief(view, { rounds, older: { from: after + 1, to: from - 1 }, first, finalRound, seat, now, waitSeen: waitSeen ?? null }));
  const changedSeen = state.seenResolved !== seen;
  const changedWait = !sameSighting(stored, waitSeen);
  if (changedSeen || changedWait) {
    const { waitSeen: _old, ...base } = state;
    const next: SeatState = { ...base, ...(changedSeen ? { seenResolved: seen } : {}), ...(waitSeen === undefined ? {} : { waitSeen }) };
    await save(ctx, seat, next);
  }
  return 0;
}

const sameSighting = (a: WaitSighting | undefined, b: WaitSighting | undefined): boolean =>
  a === undefined ? b === undefined : b !== undefined && a.version === b.version && a.turn === b.turn && a.at === b.at;

async function readBriefRound(ctx: Ctx, gameId: string, n: number, seat: string, appCheck: string, idToken: string): Promise<RoundDocLoose | null> {
  let res: { status: number; doc?: unknown };
  try {
    res = await ctx.d.readRoundDoc(gameId, n, idToken, appCheck);
  } catch (e) {
    warn(ctx, `could not read round ${n} (${messageOf(e)}); the next brief look tries again, or run \`round --n ${n} --seat ${seat}\``);
    return null;
  }
  const loose = res.status === 200 ? RoundDocLooseSchema.safeParse(res.doc) : null;
  if (loose === null || !loose.success) {
    warn(ctx, `could not read round ${n} (${res.status === 200 ? "a shape this CLI does not know; update the repo (git pull)" : `HTTP ${res.status}`}); the next brief look tries again, or run \`round --n ${n} --seat ${seat}\``);
    return null;
  }
  return loose.data;
}

// ---------------------------------------------------------------------------------------------------------------------
// round
// ---------------------------------------------------------------------------------------------------------------------

async function cmdRound(ctx: Ctx): Promise<number> {
  const seat = ctx.p.seat;
  const state = await load(ctx, seat);
  needSession(seat, state);
  return withAppCheck(ctx, async (appCheck) => {
    const { idToken } = await idTokenFor(ctx, seat, state, appCheck);
    let n = ctx.p.n;
    let view: Awaited<ReturnType<typeof readView>>["view"] | null = null;
    let viewError: string | null = null;
    if (n === undefined) {
      ({ view } = await readView(ctx, seat, state, appCheck, idToken));
      if (view === null || view.kind === "departed") throw new Failure(`seat ${seat} has no current view to take the last round from; pass --n <round>`);
      if (view.resolved === 0) throw new Failure("no round has resolved yet");
      n = view.resolved;
    } else {
      try {
        ({ view } = await readView(ctx, seat, state, appCheck, idToken));
      } catch (e) {
        viewError = messageOf(e);
      }
    }
    const res = await ctx.d.readRoundDoc(state.gameId, n, idToken, appCheck);
    if (res.status === 404) throw new Failure(`round ${n} of this game has not resolved (or does not exist)`);
    if (res.status === 401 || res.status === 403) {
      throw new SessionLost(`the round read for seat ${seat} was refused (HTTP ${res.status}): the seat was removed or reissued; run \`rejoin --seat ${seat}\``);
    }
    if (res.status !== 200) throw new Failure(`the round read answered HTTP ${res.status}`);
    const loose = RoundDocLooseSchema.safeParse(res.doc);
    if (!loose.success) throw new Failure("the round does not match this CLI's contract; update the repo (git pull) and retry");
    if (!RoundDocSchema.safeParse(res.doc).success) warn(ctx, "the round has values this CLI does not know; update the repo (git pull) for full fidelity");
    const r = loose.data;
    const names = view !== null && view.kind === "live" ? new Map(view.players.map((p) => [p.id, p.name])) : null;
    if (viewError !== null) warn(ctx, `could not read the seat's view for play names (${viewError}); plays print without names`);
    else if (names === null) warn(ctx, "could not read play names from the seat's view; plays print without names");
    const plays = r.plays.map((p) => ({ playerId: p.playerId, name: names?.get(p.playerId) ?? null, cardId: p.cardId, text: p.text, pitch: p.pitch }));
    const won = plays.find((p) => p.playerId === r.winnerId && p.cardId === r.winnerCardId);
    say(ctx, {
      ok: true, round: r.round, judgeId: r.judgeId,
      winner: { playerId: r.winnerId, cardId: r.winnerCardId, text: won?.text ?? null, pitch: won?.pitch ?? null },
      green: r.green, plays, absent: r.absent, redacted: r.redacted, resolvedAt: r.resolvedAt,
    });
    return 0;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// join, rejoin
// ---------------------------------------------------------------------------------------------------------------------

const targetOf = (game: string): { gameId: string } | { code: string } => (GameIdSchema.safeParse(game).success ? { gameId: game } : { code: game.toUpperCase() });

async function cmdJoin(ctx: Ctx): Promise<number> {
  const { seat, game, name, project } = ctx.p as Parsed & { game: string; name: string };
  const existing = await load(ctx, seat);
  if (existing?.playerId !== undefined) throw new Failure(`seat ${seat} already holds a seat in ${existing.gameId}; run \`leave --seat ${seat}\` first or choose another --seat`);
  const key = existing?.joinKey !== undefined && existing.joinTarget === game && existing.joinName === name ? existing.joinKey : ctx.d.uuid();
  track(ctx, key);
  return withAppCheck(ctx, async (appCheck) => {
    await save(ctx, seat, { v: 1, project, joinKey: key, joinTarget: game, joinName: name });
    const res = await callParsed(ctx, "joinGame", { v: CONTRACT_V, target: targetOf(game), displayName: name, idempotencyKey: key }, LOOSE_RESPONSES.joinGame, appCheck, undefined, `; the outcome is unknown, run the same join again to retry safely`);
    if (!res.ok) {
      await ctx.d.state.remove(pathFor(ctx, seat));
      return rejected(ctx, res.rejection);
    }
    const { gameId, playerId, customToken, rejoinUrl, version } = res.body as { gameId: string; playerId: string; customToken: string; rejoinUrl: string; version: number };
    track(ctx, customToken, rejoinUrl);
    const secret = SECRET_FRAGMENT.exec(rejoinUrl)?.[1];
    if (secret === undefined) throw new Failure("joinGame answered a rejoin link this CLI cannot read; update the repo (git pull) and retry");
    track(ctx, secret);
    // The response is persisted before the sign-in, so a failed sign-in is recoverable with `rejoin`; the key is dropped.
    const session: SeatState = { v: 1, project, gameId, playerId, rejoinSecret: secret };
    await save(ctx, seat, session);
    await signInAndSave(ctx, seat, session, customToken, appCheck);
    say(ctx, { ok: true, seat, gameId, playerId, version });
    return 0;
  });
}

async function signInAndSave(ctx: Ctx, seat: string, session: SeatState, customToken: string, appCheck: string): Promise<void> {
  let signed: { idToken: string; refreshToken: string };
  try {
    signed = await ctx.d.signInWithCustomToken(customToken, appCheck);
  } catch (e) {
    throw new Failure(`the seat is held but the sign-in failed (${messageOf(e)}); run \`rejoin --seat ${seat}\``);
  }
  track(ctx, signed.idToken, signed.refreshToken);
  await save(ctx, seat, { ...session, refreshToken: signed.refreshToken });
}

async function cmdRejoin(ctx: Ctx): Promise<number> {
  const seat = ctx.p.seat;
  const state = await load(ctx, seat);
  needSession(seat, state);
  if (state.rejoinSecret === undefined) throw new Failure(`seat ${seat} has no stored rejoin secret; join again`);
  const secret = state.rejoinSecret;
  return withAppCheck(ctx, async (appCheck) => {
    const res = await callParsed(ctx, "rejoin", { v: CONTRACT_V, gameId: state.gameId, secret }, LOOSE_RESPONSES.rejoin, appCheck);
    if (!res.ok) return rejected(ctx, res.rejection);
    const { playerId, customToken } = res.body as { playerId: string; customToken: string };
    track(ctx, customToken);
    await signInAndSave(ctx, seat, { ...state, playerId }, customToken, appCheck);
    say(ctx, { ok: true, seat, gameId: state.gameId, playerId });
    return 0;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// command
// ---------------------------------------------------------------------------------------------------------------------

function buildEnvelope(ctx: Ctx, gameId: string, key: string, expectedVersion: number | undefined): Record<string, unknown> {
  const { type, payload, expectedVersion: flagVersion } = ctx.p;
  let body: unknown = {};
  if (payload !== undefined) {
    try {
      body = JSON.parse(payload);
    } catch {
      throw new UsageError("--payload is not valid JSON");
    }
  }
  const envelope = { v: CONTRACT_V, gameId, idempotencyKey: key, type, payload: body, ...(expectedVersion === undefined ? {} : { expectedVersion }) };
  const checked = CommandEnvelopeSchema.safeParse({ ...envelope, ...(REQUIRES_EXPECTED.has(type ?? "") && expectedVersion === undefined ? { expectedVersion: flagVersion ?? 0 } : {}) });
  if (!checked.success) {
    const issues = checked.error.issues.map((i) => `${i.path.join(".") || "(envelope)"}: ${i.message}`).join("; ");
    throw new UsageError(`${type} is not a valid command or payload: ${issues}`);
  }
  // The schema strips unknown keys, which would hide a typo; refuse them instead.
  const known = new Set(Object.keys(objectOf(checked.data.payload)));
  const extra = Object.keys(objectOf(body)).filter((k) => !known.has(k));
  if (extra.length > 0) throw new UsageError(`${type} takes no payload field ${extra.join(", ")}`);
  return envelope;
}

async function cmdCommand(ctx: Ctx): Promise<number> {
  const seat = ctx.p.seat;
  const state = await load(ctx, seat);
  needSession(seat, state);
  const key = ctx.p.key ?? ctx.d.uuid();
  // Shape and payload are checked before any network call: a usage error costs no debug token.
  buildEnvelope(ctx, state.gameId, key, undefined);
  return withAppCheck(ctx, async (appCheck) => {
    const { idToken } = await idTokenFor(ctx, seat, state, appCheck);
    let expected = ctx.p.expectedVersion;
    if (expected === undefined && REQUIRES_EXPECTED.has(ctx.p.type ?? "")) {
      // A fresh view each time (LLD 5 6.2): never a stale cached version, and a STALE answer is never resent.
      expected = (await readView(ctx, seat, state, appCheck, idToken)).version;
    }
    const envelope = buildEnvelope(ctx, state.gameId, key, expected);
    const res = await callParsed(ctx, "command", envelope, CommandResponseLooseSchema, appCheck, idToken, `; the outcome is unknown, re-run the same command with --key ${key} to retry safely`);
    if (!res.ok) return rejected(ctx, res.rejection);
    const { version, replay, view, draftSeq } = res.body;
    say(ctx, { ok: true, version, replay, ...(draftSeq === undefined ? {} : { draftSeq }), view });
    return 0;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// leave, cleanup
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Removes only a lock whose content is still the record read here. Used by the lockless `--all --force` paths; per-seat
 * commands leave their own lock to `releaseLock`, so a replacement lock is never deleted.
 */
const removeLockChecked = async (ctx: Ctx, seat: string): Promise<void> => {
  const path = lockPathFor(ctx, seat);
  const stored = await ctx.d.state.read(path);
  if (stored === null) return;
  await ctx.d.state.removeIf(path, stored);
};

/** Removes a seat's state; per-seat commands release their own lock; lockless --all paths remove the classified lock. */
const removeSeatState = async (ctx: Ctx, seat: string): Promise<void> => {
  await ctx.d.state.remove(pathFor(ctx, seat));
  if (ctx.p.all) await removeLockChecked(ctx, seat);
};

/** One refusal line naming every stored seat and its game or pending state, with secrets tracked for redaction. */
async function refusalForAll(ctx: Ctx, seats: readonly string[]): Promise<Failure> {
  const parts: string[] = [];
  for (const seat of seats) {
    const text = await ctx.d.state.read(join(ctx.d.stateDir, `${seat}.json`));
    if (text === null) continue;
    let description = "unreadable state";
    try {
      const o = objectOf(JSON.parse(text));
      const value = (k: string): string | undefined => (typeof o[k] === "string" ? (o[k] as string) : undefined);
      track(ctx, value("refreshToken"), value("rejoinSecret"), value("joinKey"));
      if (o["v"] !== 1) description = "unknown-version state";
      else if (typeof o["gameId"] === "string" && typeof o["playerId"] === "string") description = `game ${o["gameId"]}`;
      else if (o["joinKey"] !== undefined || o["gameId"] !== undefined || o["playerId"] !== undefined) description = "pending join";
      else description = "state";
    } catch {
      // keep "unreadable state"
    }
    parts.push(`${seat} (${description})`);
  }
  return new Failure(`refusing --all while stored seats exist: ${parts.join(", ")}; run leave --seat <seat> for each seat, or pass --force`);
}

/**
 * Removes stale/orphan locks in the state directory; a live same-host or any foreign-host lock is left untouched. Each
 * removal is conditional on the exact classified content, so a lock replaced by a fresh live one during the sweep is
 * re-read and kept.
 */
async function sweepStaleLocks(ctx: Ctx): Promise<void> {
  for (const name of await ctx.d.state.list(ctx.d.stateDir)) {
    if (!name.endsWith(".lock")) continue;
    const seat = name.slice(0, -".lock".length);
    if (!SEAT_RE.test(seat)) continue;
    const path = join(ctx.d.stateDir, name);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const text = await ctx.d.state.read(path);
      if (text === null) break;
      const lock = parseLock(text);
      if (lock !== null && lockIsHeld(ctx, lock)) break;
      if (await ctx.d.state.removeIf(path, text)) break;
    }
  }
}

/** `<seat>.<lock|json>.<pid>[.<uuid>].tmp|claim`: StateIO temp files and removeIf quarantine files. */
const ORPHAN_FILE_RE = /^([A-Za-z0-9_-]{1,32})\.(?:lock|json)\.(\d+)(?:\.[A-Za-z0-9-]+)?\.(?:tmp|claim)$/;

/**
 * Removes crashed StateIO temp and removeIf quarantine files: a live same-host owning pid is never deleted, and a record
 * proved to belong to another host is kept until it is aged; removal is conditional on the content read.
 */
async function sweepStaleOrphans(ctx: Ctx): Promise<void> {
  for (const name of await ctx.d.state.list(ctx.d.stateDir)) {
    const match = ORPHAN_FILE_RE.exec(name);
    if (match === null) continue;
    const pid = Number(match[2]);
    if (isAlive(ctx, pid)) continue;
    const path = join(ctx.d.stateDir, name);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const text = await ctx.d.state.read(path);
      if (text === null) break;
      const lock = parseLock(text);
      if (lock !== null && lock.host !== currentHost(ctx)) {
        const mtime = (await ctx.d.state.mtime?.(path)) ?? null;
        if (mtime === null || ctx.d.now() - mtime < ORPHAN_AFTER_MS) break;
      }
      if (await ctx.d.state.removeIf(path, text)) break;
    }
  }
}

async function seatsToHandle(ctx: Ctx): Promise<string[]> {
  if (!ctx.p.all) return [ctx.p.seat];
  return (await ctx.d.state.list(ctx.d.stateDir)).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json")).filter((s) => SEAT_RE.test(s)).sort();
}

/** Answers that mean the seat is already gone. A bare NOT_AUTHORIZED is a guard rejection for a live seat, not a revocation. */
const isGone = (r: Rejected): boolean => r.reason === "NOT_FOUND" || (r.reason === "NOT_AUTHORIZED" && r.detail === "seat_revoked");

/** `leave` after the game finished: the engine's `leave` is allowed in LOBBY, WRITING and PLAYING only, so WRONG_PHASE means over. */
const isOverRejection = (r: Rejected): boolean => r.reason === "WRONG_PHASE";

async function cmdLeave(ctx: Ctx): Promise<number> {
  const seats = await seatsToHandle(ctx);
  if (ctx.p.all && !ctx.p.force && seats.length > 0) throw await refusalForAll(ctx, seats);
  const held: [string, SeatState & { gameId: string; playerId: string }][] = [];
  const pending: string[] = [];
  let failed = false;
  for (const seat of seats) {
    let state: SeatState | null;
    try {
      state = await load(ctx, seat);
    } catch (e) {
      warn(ctx, `leave ${seat}: ${messageOf(e)}`);
      failed = true;
      if (ctx.p.all && ctx.p.force) await removeLockChecked(ctx, seat);
      continue;
    }
    if (state === null) {
      say(ctx, { ok: true, seat, left: false, note: "no session" });
    } else if (state.gameId === undefined || state.playerId === undefined) {
      pending.push(seat);
    } else {
      held.push([seat, state as SeatState & { gameId: string; playerId: string }]);
    }
  }
  if (held.length === 0 && pending.length === 0) return failed ? 1 : 0;
  return withAppCheck(ctx, async (appCheck) => {
    let code = failed ? 1 : 0;
    // Pending-join removal waits until token acquisition succeeded (#189): a pre-send failure leaves the state untouched.
    for (const seat of pending) {
      await removeSeatState(ctx, seat);
      say(ctx, { ok: true, seat, left: false, note: "no seat was held; removed the pending join" });
    }
    for (const [seat, state] of held) {
      try {
        const { idToken } = await idTokenFor(ctx, seat, state, appCheck);
        const envelope = { v: CONTRACT_V, gameId: state.gameId, idempotencyKey: ctx.d.uuid(), type: "leave", payload: {} };
        const res = await callParsed(ctx, "command", envelope, CommandResponseLooseSchema, appCheck, idToken);
        if (!res.ok && isOverRejection(res.rejection)) {
          await removeSeatState(ctx, seat);
          say(ctx, { ok: true, seat, left: false, note: "game over" });
        } else if (res.ok || isGone(res.rejection)) {
          await removeSeatState(ctx, seat);
          say(ctx, { ok: true, seat, left: res.ok });
        } else {
          say(ctx, res.rejection);
          code = 1;
          if (ctx.p.all && ctx.p.force) await removeLockChecked(ctx, seat);
        }
      } catch (e) {
        if (e instanceof SessionLost) {
          await removeSeatState(ctx, seat);
          say(ctx, { ok: true, seat, left: false, note: "the session was already gone" });
        } else {
          warn(ctx, `leave ${seat}: ${messageOf(e)}`);
          code = 1;
          if (ctx.p.all && ctx.p.force) await removeLockChecked(ctx, seat);
        }
      }
    }
    return code;
  });
}

async function cmdCleanup(ctx: Ctx): Promise<number> {
  const seats = await seatsToHandle(ctx);
  if (ctx.p.all && !ctx.p.force && seats.length > 0) throw await refusalForAll(ctx, seats);
  const removed: string[] = [];
  if (ctx.p.all || ctx.p.seatGiven || ctx.p.statePath !== undefined) {
    for (const seat of seats) {
      await removeSeatState(ctx, seat);
      removed.push(seat);
    }
  }
  await sweepStaleLocks(ctx);
  await sweepStaleOrphans(ctx);
  const listing = await withDeadline("listing the App Check debug tokens", (signal) => ctx.d.listDebugTokens(signal), tokenDeadlineMs(ctx));
  for (const t of listing) track(ctx, ...tokenIdentifiersOf(t.name));
  const deleted: string[] = [];
  for (const t of listing) {
    if (!t.displayName.startsWith(`${TOKEN_PREFIX}-`)) continue;
    const at = Date.parse(t.displayName.slice(TOKEN_PREFIX.length + 1));
    if (Number.isNaN(at) || ctx.d.now() - at < ORPHAN_AFTER_MS) continue;
    await withDeadline("deleting an App Check debug token", (signal) => ctx.d.deleteDebugToken(t.name, signal), tokenDeadlineMs(ctx));
    deleted.push(t.name);
  }
  say(ctx, { ok: true, removedSeats: removed, deletedDebugTokens: deleted.length });
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------------------------------

const RUN: Record<Sub, (ctx: Ctx) => Promise<number>> = { join: cmdJoin, view: cmdView, round: cmdRound, command: cmdCommand, rejoin: cmdRejoin, leave: cmdLeave, cleanup: cmdCleanup };

export async function main(argv: readonly string[], deps?: PlaytestDeps): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parseArgv(argv);
  } catch (e) {
    (deps?.err ?? ((line: string) => console.error(line)))(`playtest: ${messageOf(e)}\n${USAGE}`);
    return 2;
  }
  const d = deps ?? realDeps(parsed.project);
  const ctx: Ctx = { d, p: parsed, secrets: new Set() };
  const refused = checkProject(parsed.project, parsed.allow);
  if (refused !== null) {
    d.err(`playtest: ${refused}`);
    return 2;
  }
  try {
    let lock: LockRecord | undefined;
    try {
      if (needsSeatLock(parsed)) {
        await trackStoredSecrets(ctx, parsed.seat);
        lock = await acquireLock(ctx, parsed.seat);
      }
      return await RUN[parsed.sub](ctx);
    } finally {
      if (lock !== undefined) {
        try {
          await releaseLock(ctx, parsed.seat, lock);
        } catch (e) {
          warn(ctx, `could not release the lock for seat ${parsed.seat} (${messageOf(e)})`);
        }
      }
    }
  } catch (e) {
    d.err(`playtest: ${safe(ctx, messageOf(e))}${e instanceof UsageError ? `\n${USAGE}` : ""}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

/** Cleanup with no seat target and --all never hold a seat lock; leave --all is guarded instead of locked. */
function needsSeatLock(p: Parsed): boolean {
  if (p.sub === "leave" && p.all) return false;
  if (p.sub === "cleanup" && (p.all || (!p.seatGiven && p.statePath === undefined))) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The real effects
// ---------------------------------------------------------------------------------------------------------------------

/** A Firestore REST document as plain JSON. */
export function decodeFirestoreDoc(doc: unknown): Record<string, unknown> {
  const fields = objectOf(objectOf(doc)["fields"]);
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeValue(v)]));
}

function decodeValue(v: unknown): unknown {
  const o = objectOf(v);
  if ("stringValue" in o) return o["stringValue"];
  if ("integerValue" in o) return Number(o["integerValue"]);
  if ("doubleValue" in o) return Number(o["doubleValue"]);
  if ("booleanValue" in o) return o["booleanValue"];
  if ("nullValue" in o) return null;
  if ("timestampValue" in o) return o["timestampValue"];
  if ("arrayValue" in o) return (Array.isArray(objectOf(o["arrayValue"])["values"]) ? (objectOf(o["arrayValue"])["values"] as unknown[]) : []).map(decodeValue);
  if ("mapValue" in o) return decodeFirestoreDoc(o["mapValue"]);
  return undefined;
}

const isMissing = (e: unknown): boolean => (e as { code?: string }).code === "ENOENT";

/** Whether `pid` is alive on this host: `process.kill(pid, 0)` succeeds, or throws EPERM (exists, not ours). */
export function processAlive(pid: number, kill: (pid: number, signal?: number) => unknown = (p, s) => process.kill(p, s)): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

interface StateFs {
  mkdir: typeof mkdir;
  readFile: typeof readFile;
  writeFile: typeof writeFile;
  chmod: typeof chmod;
  link: typeof link;
  rename: typeof rename;
  rm: typeof rm;
  readdir: typeof readdir;
  stat: typeof stat;
}

export function fsStateIO(over: Partial<StateFs> = {}): StateIO {
  const fs: StateFs = { mkdir, readFile, writeFile, chmod, link, rename, rm, readdir, stat, ...over };
  return {
    read: async (path) => {
      try {
        return await fs.readFile(path, "utf8");
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
    write: async (path, text) => {
      await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      await fs.writeFile(tmp, text, { mode: 0o600 });
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, path);
    },
    create: async (path, text) => {
      await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, text, { mode: 0o600 });
        await fs.chmod(tmp, 0o600);
        try {
          await fs.link(tmp, path);
          return true;
        } catch (e) {
          if ((e as { code?: string }).code === "EEXIST") return false;
          throw e;
        }
      } finally {
        await fs.rm(tmp, { force: true });
      }
    },
    remove: (path) => fs.rm(path, { force: true }),
    removeIf: async (path, expected) => {
      // Take the entry at `path` out of the way by atomic rename, verify it is still the record classified, discard it
      // when it matches, and restore it without overwriting a newer lock when it changed under the caller.
      const quarantine = `${path}.${process.pid}.${randomUUID()}.claim`;
      try {
        await fs.rename(path, quarantine);
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
      let matches = false;
      try {
        matches = (await fs.readFile(quarantine, "utf8")) === expected;
      } catch {
        matches = false;
      }
      if (matches) {
        await fs.rm(quarantine, { force: true });
        return true;
      }
      try {
        await fs.link(quarantine, path);
      } catch (e) {
        if ((e as { code?: string }).code !== "EEXIST") {
          await fs.rm(quarantine, { force: true });
          throw e;
        }
      }
      await fs.rm(quarantine, { force: true });
      return false;
    },
    list: async (dir) => {
      try {
        return await fs.readdir(dir);
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
    },
    mtime: async (path) => {
      try {
        return (await fs.stat(path)).mtimeMs;
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
  };
}

/** A well-formed unsigned App Check token: the emulators check presence, not the signature. */
const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const EMULATOR_APP_CHECK = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;

async function postJson(url: string, headers: Record<string, string>, body: string, contentType: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": contentType, ...headers }, body });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = objectOf(JSON.parse(text));
  } catch {
    parsed = {};
  }
  if (!res.ok) {
    const apiError = objectOf(parsed["error"]);
    throw new Error(`${new URL(url).pathname} answered ${res.status} ${stringOf(apiError["message"]) || stringOf(apiError["status"])}`.trim());
  }
  return parsed;
}

/** The real dependencies. Constructing them touches nothing; only the calls do. A `demo-*` project means the emulators. */
export function realDeps(project: string): PlaytestDeps {
  const emulator = project.startsWith("demo-");
  const authHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"] ?? emulatorHost("auth");
  const firestoreHost = process.env["FIRESTORE_EMULATOR_HOST"] ?? emulatorHost("firestore");
  const functionsHost = process.env["FUNCTIONS_EMULATOR_HOST"] ?? emulatorHost("functions");
  const identity = emulator ? `http://${authHost}/identitytoolkit.googleapis.com/v1` : IDENTITY_API;
  const secureToken = emulator ? `http://${authHost}/securetoken.googleapis.com/v1/token` : "https://securetoken.googleapis.com/v1/token";
  const firestore = emulator ? `http://${firestoreHost}/v1` : "https://firestore.googleapis.com/v1";
  const apiKey = (): Promise<string> => (emulator ? Promise.resolve("demo") : webApiKey(project));
  const callable = callCallable(project, emulator ? (name) => `http://${functionsHost}/${project}/${REGION}/${name}` : undefined);
  const registerToken = registerDebugToken(project, TOKEN_PREFIX);
  const exchangeToken = exchangeDebugToken(project);
  const removeToken = deleteDebugToken(project);
  const listTokens = listDebugTokens(project);

  const readDoc = async (path: string, idToken: string, appCheckToken: string): Promise<{ status: number; doc?: unknown }> => {
    const res = await fetch(`${firestore}/projects/${project}/databases/(default)/documents/${path}`, {
      headers: { Authorization: `Bearer ${idToken}`, "X-Firebase-AppCheck": appCheckToken },
    });
    if (res.status !== 200) return { status: res.status };
    return { status: 200, doc: decodeFirestoreDoc(await res.json()) };
  };

  return {
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    now: () => Date.now(),
    uuid: () => randomUUID(),
    mintToken: () => randomUUID(),
    stateDir: join(ROOT, ".playtest"),
    state: fsStateIO(),
    registerDebugToken: emulator ? async () => async () => {} : (token, onRegistered, signal) => registerToken(token, onRegistered, signal),
    exchangeDebugToken: emulator ? async () => EMULATOR_APP_CHECK : (debugToken, signal) => exchangeToken(debugToken, signal),
    listDebugTokens: emulator ? async () => [] : listTokens,
    deleteDebugToken: emulator ? async () => {} : removeToken,
    call: (name, data, appCheckToken, idToken) => callable(name, data, appCheckToken, idToken === undefined ? undefined : { Authorization: `Bearer ${idToken}` }),
    signInWithCustomToken: async (customToken, appCheckToken) => {
      const body = await postJson(`${identity}/accounts:signInWithCustomToken?key=${encodeURIComponent(await apiKey())}`, { "X-Firebase-AppCheck": appCheckToken }, JSON.stringify({ token: customToken, returnSecureToken: true }), "application/json");
      const idToken = stringOf(body["idToken"]);
      const refreshToken = stringOf(body["refreshToken"]);
      if (!idToken || !refreshToken) throw new Error("signInWithCustomToken returned no idToken or refreshToken");
      return { idToken, refreshToken };
    },
    refreshIdToken: async (refreshToken, appCheckToken) => {
      const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString();
      const body = await postJson(`${secureToken}?key=${encodeURIComponent(await apiKey())}`, { "X-Firebase-AppCheck": appCheckToken }, form, "application/x-www-form-urlencoded");
      const idToken = stringOf(body["id_token"]);
      const rotated = stringOf(body["refresh_token"]);
      if (!idToken) throw new Error("the token refresh returned no id_token");
      return { idToken, refreshToken: rotated || refreshToken };
    },
    readViewDoc: (gameId, playerId, idToken, appCheckToken) => readDoc(`games/${gameId}/views/${encodeURIComponent(`seat:${gameId}:${playerId}`)}`, idToken, appCheckToken),
    readRoundDoc: (gameId, round, idToken, appCheckToken) => readDoc(`games/${gameId}/rounds/${round}`, idToken, appCheckToken),
  };
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
