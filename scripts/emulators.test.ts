import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { tmp } from "../functions/scripts/fixtures";
import { PORT, PROJECT, emulatorEnv, parseArgs } from "./emulators";

// The persistent emulator harness (gate ladder, #92): start the Auth/Firestore/Functions emulators once, run targeted
// integration files against them, and stop them at the end of the slice. These tests use a fake `emulators:start`
// process: they prove the lifecycle, the environment it hands to `exec`, and the state file, without binding ports.

const ROOT = join(import.meta.dir, "..");

const run = (args: string[], env: Record<string, string | undefined>) =>
  Bun.spawnSync(["bun", "scripts/emulators.ts", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function fakeEmulator(script: string): Promise<{ dir: string; command: string; pidFile: string; env: Record<string, string> }> {
  const dir = await tmp("emulators");
  const command = join(dir, "fake-emulators.sh");
  const pidFile = join(dir, "emulator.pid");
  await writeFile(command, script);
  await chmod(command, 0o755);
  return {
    dir,
    command,
    pidFile,
    env: {
      DC_EMULATORS_ROOT: dir,
      DC_EMULATORS_STATE: join(dir, "state.json"),
      DC_EMULATORS_LOG: join(dir, "emulators.log"),
      DC_EMULATORS_COMMAND: command,
      PID_FILE: pidFile,
    },
  };
}

const READY_AND_WAIT = `#!/bin/sh
echo "$$" > "$PID_FILE"
echo "All emulators ready! It is now safe to connect your app."
trap 'exit 0' INT TERM
while :; do sleep 0.2; done
`;

test("E1 parseArgs covers start, stop, status, rebuild, exec and the usage errors", () => {
  expect(parseArgs(["start"])).toEqual({ kind: "start", build: true, timeoutMs: 60_000 });
  expect(parseArgs(["start", "--no-build", "--timeout", "5"])).toEqual({ kind: "start", build: false, timeoutMs: 5_000 });
  expect(parseArgs(["stop"])).toEqual({ kind: "stop" });
  expect(parseArgs(["status"])).toEqual({ kind: "status" });
  expect(parseArgs(["rebuild"])).toEqual({ kind: "rebuild" });
  expect(parseArgs(["exec", "--", "bun", "test", "functions/test-integration"])).toEqual({
    kind: "exec",
    rebuild: false,
    command: ["bun", "test", "functions/test-integration"],
  });
  expect(parseArgs(["exec", "--rebuild", "--", "bun", "test", "x.test.ts"])).toEqual({
    kind: "exec",
    rebuild: true,
    command: ["bun", "test", "x.test.ts"],
  });
  for (const bad of [["start", "--timeout", "0"], ["start", "--timeout", "soon"], ["nope"], ["exec"], ["exec", "--"]]) {
    expect(typeof parseArgs(bad)).toBe("string");
  }
});

test("E2 the env points the Firebase clients at the emulator ports the repo configures", async () => {
  const firebase = JSON.parse(await readFile(join(ROOT, "firebase.json"), "utf8")) as {
    emulators: { auth: { port: number }; firestore: { port: number }; functions: { port: number } };
  };
  expect(PORT.auth).toBe(firebase.emulators.auth.port);
  expect(PORT.firestore).toBe(firebase.emulators.firestore.port);
  expect(PORT.functions).toBe(firebase.emulators.functions.port);
  expect(emulatorEnv({ HOME: "/tmp/home" }, PROJECT)).toMatchObject({
    HOME: "/tmp/home",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    GCLOUD_PROJECT: PROJECT,
    FIREBASE_CONFIG: JSON.stringify({ projectId: PROJECT }),
  });
});

test("E3 start is ready and idempotent; exec inherits the emulator environment; stop is idempotent", async () => {
  const f = await fakeEmulator(READY_AND_WAIT);
  try {
    const started = run(["start", "--no-build", "--timeout", "5"], f.env);
    expect(started.exitCode).toBe(0);
    expect(started.stdout.toString()).toContain("emulators: ready");
    const state = JSON.parse(await readFile(join(f.dir, "state.json"), "utf8")) as { pid: number };
    expect(alive(state.pid)).toBe(true);

    const again = run(["start", "--no-build", "--timeout", "5"], f.env);
    expect(again.exitCode).toBe(0);
    expect(again.stdout.toString()).toContain("already running");
    expect((JSON.parse(await readFile(join(f.dir, "state.json"), "utf8")) as { pid: number }).pid).toBe(state.pid);

    const status = run(["status"], f.env);
    expect(status.exitCode).toBe(0);
    expect(status.stdout.toString()).toContain("running");

    const exec = run(["exec", "--", "sh", "-c", 'printf %s "$FIRESTORE_EMULATOR_HOST"'], f.env);
    expect(exec.exitCode).toBe(0);
    expect(exec.stdout.toString()).toBe("127.0.0.1:8080");

    const stopped = run(["stop"], f.env);
    expect(stopped.exitCode).toBe(0);
    expect(stopped.stdout.toString()).toContain("stopped");
    await Bun.sleep(300);
    expect(alive(state.pid)).toBe(false);

    const againStopped = run(["stop"], f.env);
    expect(againStopped.exitCode).toBe(0);
    expect(againStopped.stdout.toString()).toContain("not running");
  } finally {
    run(["stop"], f.env);
  }
});

test("E4 exec refuses when no emulator is running", async () => {
  const f = await fakeEmulator(READY_AND_WAIT);
  const exec = run(["exec", "--", "sh", "-c", "exit 0"], f.env);
  expect(exec.exitCode).toBe(1);
  expect(exec.stderr.toString()).toContain("not running");
});

test("E5 a start that never becomes ready fails, leaves no state and kills the process", async () => {
  const f = await fakeEmulator(`#!/bin/sh
echo "$$" > "$PID_FILE"
sleep 10
`);
  const started = run(["start", "--no-build", "--timeout", "1"], f.env);
  expect(started.exitCode).toBe(1);
  expect(started.stderr.toString()).toContain("did not become ready");
  await expect(readFile(join(f.dir, "state.json"), "utf8")).rejects.toThrow();
  const pid = Number((await readFile(f.pidFile, "utf8")).trim());
  await Bun.sleep(300);
  expect(alive(pid)).toBe(false);
});
