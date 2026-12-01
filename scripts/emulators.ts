import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeEmulatorSecrets } from "./write-emulator-secrets";

// The persistent emulator harness for the gate ladder (`dc-ship-milestone`): the Firebase Auth, Firestore and
// Functions emulators start once per slice; a step's red/green integration check runs a named file against them
// instead of paying `emulators:exec` startup every time. The standard `bun run test:integration[:logs]` stays the
// clean, isolated slice gate and CI path.

export const PROJECT = "demo-deepcuts";

/** The ports in `firebase.json`; the test asserts they stay in step with that file. */
export const PORT: { auth: number; firestore: number; functions: number } = { auth: 9099, firestore: 8080, functions: 5001 };

export const READY = "All emulators ready!";
const RELOAD = "Loaded functions definitions";
const DEFAULT_TIMEOUT_MS = 60_000;
const POLL_MS = 250;

export interface EmulatorState {
  pid: number;
  project: string;
  log: string;
  startedAt: number;
}

/** The environment `emulators:exec` gives its child, reduced to what these suites read. */
export function emulatorEnv(base: Record<string, string | undefined> = process.env, project = PROJECT): Record<string, string | undefined> {
  return {
    ...base,
    FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORT.firestore}`,
    FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${PORT.auth}`,
    GCLOUD_PROJECT: project,
    FIREBASE_CONFIG: JSON.stringify({ projectId: project }),
  };
}

export type Parsed =
  | { kind: "start"; build: boolean; timeoutMs: number }
  | { kind: "stop" }
  | { kind: "status" }
  | { kind: "rebuild" }
  | { kind: "exec"; rebuild: boolean; command: string[] }
  | { kind: "help" };

export const USAGE = `usage:
  bun scripts/emulators.ts start [--no-build] [--timeout <seconds>]
  bun scripts/emulators.ts stop
  bun scripts/emulators.ts status
  bun scripts/emulators.ts rebuild
  bun scripts/emulators.ts exec [--rebuild] -- <command...>`;

/** Parses the CLI; a string is a usage error. */
export function parseArgs(argv: string[]): Parsed | string {
  const [head, ...rest] = argv;
  if (head === undefined || head === "--help" || head === "-h" || head === "help") return { kind: "help" };
  if (head === "stop") return rest.length === 0 ? { kind: "stop" } : `stop takes no arguments: ${rest.join(" ")}`;
  if (head === "status") return rest.length === 0 ? { kind: "status" } : `status takes no arguments: ${rest.join(" ")}`;
  if (head === "rebuild") return rest.length === 0 ? { kind: "rebuild" } : `rebuild takes no arguments: ${rest.join(" ")}`;
  if (head === "start") {
    let build = true;
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i];
      if (flag === "--no-build") build = false;
      else if (flag === "--timeout") {
        const value = rest[i + 1];
        const seconds = Number(value);
        if (value === undefined || !Number.isInteger(seconds) || seconds <= 0) return "--timeout needs a positive whole number of seconds";
        timeoutMs = seconds * 1000;
        i += 1;
      } else return `unknown start argument: ${flag}`;
    }
    return { kind: "start", build, timeoutMs };
  }
  if (head === "exec") {
    let rebuild = false;
    let i = 0;
    if (rest[i] === "--rebuild") {
      rebuild = true;
      i += 1;
    }
    if (rest[i] === "--") i += 1;
    const command = rest.slice(i);
    if (command.length === 0) return "exec needs a command after --";
    return { kind: "exec", rebuild, command };
  }
  return `unknown command: ${head}`;
}

export async function readState(path: string): Promise<EmulatorState | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<EmulatorState>;
    if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
    if (typeof parsed.project !== "string" || typeof parsed.log !== "string" || typeof parsed.startedAt !== "number") return null;
    return { pid: parsed.pid, project: parsed.project, log: parsed.log, startedAt: parsed.startedAt };
  } catch {
    return null;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

interface Deps {
  build: () => Promise<void>;
  writeSecrets: () => Promise<void>;
  spawn: (command: string[], opts: { cwd: string; env: Record<string, string | undefined>; logPath: string }) => { pid: number };
  kill: (pid: number, signal: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  read: (path: string) => Promise<string | null>;
  write: (path: string, text: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
  log: (line: string) => void;
}

const readText = (path: string) => readFile(path, "utf8").catch(() => null);
const writeText = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const removeFile = (path: string) => rm(path, { force: true });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Node 22 is the Functions runtime; `build:functions` refuses to pass its bundle check on anything else. */
function requireNode22(): void {
  const p = Bun.spawnSync(["node", "--version"], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const version = p.stdout.toString().trim();
  if (p.exitCode !== 0 || !version.startsWith("v22."))
    throw new Error(`Node 22 is required for the Functions runtime; put Node 22 first on PATH (found ${version || "no node"})`);
}

function makeDeps(root: string): Deps {
  return {
    build: async () => {
      const p = Bun.spawnSync([process.execPath, "run", "build:functions"], { cwd: root, env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      if (p.exitCode !== 0) throw new Error("build:functions failed; see its output above");
    },
    writeSecrets: async () => {
      await writeEmulatorSecrets(root);
    },
    spawn: (command, opts) => {
      const fd = openSync(opts.logPath, "w");
      try {
        const proc = Bun.spawn(command, { cwd: opts.cwd, env: opts.env, stdin: "ignore", stdout: fd, stderr: fd });
        proc.unref();
        return { pid: proc.pid };
      } finally {
        closeSync(fd);
      }
    },
    kill: (pid, signal) => process.kill(pid, signal),
    alive: isAlive,
    sleep,
    now: () => Date.now(),
    read: readText,
    write: writeText,
    remove: removeFile,
    log: (line) => console.log(line),
  };
}

/** `bun x firebase` (the repo's devDependency); `DC_EMULATORS_COMMAND` is the test seam. */
function startCommand(project: string): string[] {
  const override = process.env["DC_EMULATORS_COMMAND"];
  if (override) return [override];
  return [process.execPath, "x", "firebase", "emulators:start", "--only", "auth,firestore,functions", "--project", project];
}

export interface ReadyOptions {
  logPath: string;
  pid: number;
  timeoutMs: number;
  deps?: Partial<Pick<Deps, "read" | "alive" | "sleep" | "now">>;
}

export async function waitForReady(o: ReadyOptions): Promise<{ ok: true } | { ok: false; reason: string }> {
  const d = { read: readText, alive: isAlive, sleep, now: () => Date.now(), ...o.deps };
  const startedAt = d.now();
  for (;;) {
    if (!d.alive(o.pid)) return { ok: false, reason: `emulator process ${o.pid} exited before it was ready; see ${o.logPath}` };
    const text = await d.read(o.logPath);
    if (text?.includes(READY)) return { ok: true };
    if (d.now() - startedAt >= o.timeoutMs) return { ok: false, reason: `emulators did not become ready within ${Math.round(o.timeoutMs / 1000)} s; see ${o.logPath}` };
    await d.sleep(POLL_MS);
  }
}

export interface StartOptions {
  root: string;
  statePath: string;
  logPath: string;
  project?: string;
  build: boolean;
  timeoutMs: number;
  deps?: Partial<Deps>;
}

export async function start(o: StartOptions): Promise<{ started: boolean; state: EmulatorState }> {
  const d: Deps = { ...makeDeps(o.root), ...o.deps };
  const existing = await readState(o.statePath);
  if (existing && d.alive(existing.pid)) {
    d.log(`emulators: already running (pid ${existing.pid}); ${existing.log}`);
    return { started: false, state: existing };
  }
  if (existing) await d.remove(o.statePath);
  await d.remove(o.logPath);
  if (o.build) {
    requireNode22();
    await d.build();
    await d.writeSecrets();
  }
  const project = o.project ?? PROJECT;
  const { pid } = d.spawn(startCommand(project), { cwd: o.root, env: process.env, logPath: o.logPath });
  const ready = await waitForReady({ logPath: o.logPath, pid, timeoutMs: o.timeoutMs, deps: { read: d.read, alive: d.alive, sleep: d.sleep, now: d.now } });
  if (!ready.ok) {
    d.kill(pid, "SIGINT");
    await d.sleep(300);
    if (d.alive(pid)) d.kill(pid, "SIGKILL");
    throw new Error(ready.reason);
  }
  const state: EmulatorState = { pid, project, log: o.logPath, startedAt: d.now() };
  await d.write(o.statePath, `${JSON.stringify(state)}\n`);
  d.log(`emulators: ready (pid ${pid}) auth :${PORT.auth}, firestore :${PORT.firestore}, functions :${PORT.functions}`);
  return { started: true, state };
}

export interface StopOptions {
  statePath: string;
  deps?: Partial<Deps>;
}

export async function stop(o: StopOptions): Promise<{ stopped: boolean }> {
  const d: Deps = { ...makeDeps("."), ...o.deps };
  const state = await readState(o.statePath);
  if (!state) {
    d.log("emulators: not running");
    return { stopped: false };
  }
  if (d.alive(state.pid)) {
    d.kill(state.pid, "SIGINT");
    for (let i = 0; i < 40 && d.alive(state.pid); i += 1) await d.sleep(POLL_MS);
    if (d.alive(state.pid)) {
      d.kill(state.pid, "SIGTERM");
      for (let i = 0; i < 20 && d.alive(state.pid); i += 1) await d.sleep(POLL_MS);
    }
    if (d.alive(state.pid)) d.kill(state.pid, "SIGKILL");
  }
  await d.remove(o.statePath);
  d.log(`emulators: stopped (pid ${state.pid})`);
  return { stopped: true };
}

export interface RebuildOptions {
  root: string;
  statePath: string;
  logPath: string;
  timeoutMs?: number;
  deps?: Partial<Deps>;
}

/** Rebuilds `functions/dist` under a running emulator, restores the generated env files and waits for the reload. */
export async function rebuild(o: RebuildOptions): Promise<void> {
  const d: Deps = { ...makeDeps(o.root), ...o.deps };
  const state = await readState(o.statePath);
  if (!state || !d.alive(state.pid)) throw new Error("emulators are not running; run `bun run emulators:start` first");
  requireNode22();
  const envLocal = join(o.root, "functions/dist/.env.local");
  const snapshot = await d.read(envLocal);
  const before = (await d.read(o.logPath))?.length ?? 0;
  await d.build();
  if (snapshot !== null) await d.write(envLocal, snapshot);
  await d.writeSecrets();
  const timeoutMs = o.timeoutMs ?? 30_000;
  const startedAt = d.now();
  for (;;) {
    if (!d.alive(state.pid)) throw new Error(`emulator process ${state.pid} exited while reloading; see ${o.logPath}`);
    const text = (await d.read(o.logPath)) ?? "";
    if (text.slice(before).includes(RELOAD)) return;
    if (d.now() - startedAt >= timeoutMs) throw new Error(`functions did not reload within ${Math.round(timeoutMs / 1000)} s; see ${o.logPath}`);
    await d.sleep(POLL_MS);
  }
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));
  if (typeof parsed === "string") {
    console.error(`emulators: ${parsed}\n${USAGE}`);
    process.exit(2);
  }
  if (parsed.kind === "help") {
    console.log(USAGE);
    process.exit(0);
  }
  const root = process.env["DC_EMULATORS_ROOT"] ?? join(import.meta.dir, "..");
  const statePath = process.env["DC_EMULATORS_STATE"] ?? join(root, "functions/dist/.emulator-harness.json");
  const logPath = process.env["DC_EMULATORS_LOG"] ?? join(root, "functions/dist/.emulator-harness.log");
  try {
    if (parsed.kind === "start") {
      await start({ root, statePath, logPath, build: parsed.build, timeoutMs: parsed.timeoutMs });
    } else if (parsed.kind === "stop") {
      await stop({ statePath });
    } else if (parsed.kind === "rebuild") {
      await rebuild({ root, statePath, logPath });
    } else if (parsed.kind === "status") {
      const state = await readState(statePath);
      if (!state || !isAlive(state.pid)) {
        console.log("emulators: not running");
        process.exit(1);
      }
      console.log(`emulators: running (pid ${state.pid}) auth :${PORT.auth}, firestore :${PORT.firestore}, functions :${PORT.functions}; ${state.log}`);
    } else {
      const state = await readState(statePath);
      if (!state || !isAlive(state.pid)) throw new Error("emulators are not running; run `bun run emulators:start` first");
      if (parsed.rebuild) await rebuild({ root, statePath, logPath });
      const proc = Bun.spawn(parsed.command, { cwd: root, env: emulatorEnv(process.env, state.project), stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      process.exit(await proc.exited);
    }
  } catch (e) {
    console.error(`emulators: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
