import { expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMULATOR_SECRETS, writeEmulatorSecrets } from "./write-emulator-secrets";

// V7 (LLD 0 section 7, P13; LLD 5 section 7.1): the Functions emulator reads secrets from `<functions source>/.secret.local`,
// which is `functions/dist`, so the integration harness writes dummies there after `build:functions`. The file is
// emulator-only: ignored by git, excluded from the deploy and removed by the build (functions/scripts/build.test.ts).

const ROOT = join(import.meta.dir, "..");

test("V7 the dummy secrets land in functions/dist/.secret.local, carry the two salts and the 32-byte derivation key", async () => {
  const root = await mkdtemp(join(tmpdir(), "dc-emulator-secrets-"));
  const first = await writeEmulatorSecrets(root);
  expect(first.path).toBe(join(root, "functions", "dist", ".secret.local"));
  expect(first.changed).toBe(true);
  const lines = (await readFile(first.path, "utf8")).split("\n").filter(Boolean);
  expect(lines.sort()).toEqual(Object.entries(EMULATOR_SECRETS).map(([k, v]) => `${k}=${v}`).sort());
  expect(Object.keys(EMULATOR_SECRETS).sort()).toEqual(["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT", "SEAT_DERIVATION_KEY"]);
  expect(EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT).toMatch(/^emulator-/);
  expect(EMULATOR_SECRETS.LOG_HASH_SALT).toMatch(/^emulator-/);
  // The code decodes and requires exactly 32 bytes (LLD 0 section 7, LLD 4 4.2); the dummy is computed from an obvious phrase.
  expect(Buffer.from(EMULATOR_SECRETS.SEAT_DERIVATION_KEY, "base64").length).toBe(32);
  expect(Buffer.from(EMULATOR_SECRETS.SEAT_DERIVATION_KEY, "base64").toString("utf8")).toMatch(/^emulator-/);
});

test("V7 writing the dummy again changes nothing (the harness runs on every integration run)", async () => {
  const root = await mkdtemp(join(tmpdir(), "dc-emulator-secrets-"));
  const first = await writeEmulatorSecrets(root);
  const mtime = (await stat(first.path)).mtime.getTime();
  const second = await writeEmulatorSecrets(root);
  expect(second).toEqual({ path: first.path, changed: false });
  expect((await stat(first.path)).mtime.getTime()).toBe(mtime);
});

test("V7 git ignores the emulator secret file, the deploy excludes it, and test:integration writes it after the build", async () => {
  const ignored = (await readFile(join(ROOT, ".gitignore"), "utf8")).split("\n").map((l) => l.trim());
  expect(ignored).toContain(".secret.local");
  const firebase = JSON.parse(await readFile(join(ROOT, "firebase.json"), "utf8")) as { functions: { ignore: string[] }[] };
  expect(firebase.functions[0]?.ignore).toContain(".secret.local");
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const script = pkg.scripts["test:integration"] ?? "";
  const build = script.indexOf("build:functions");
  const secrets = script.indexOf("write-emulator-secrets");
  const run = script.indexOf("emulators:exec");
  expect(build).toBeGreaterThanOrEqual(0);
  // The build removes dist/.secret.local, so the dummy must be written after it and before the emulators start.
  expect(secrets).toBeGreaterThan(build);
  expect(run).toBeGreaterThan(secrets);
});
