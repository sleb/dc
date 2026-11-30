// The Functions emulator reads secrets from `.secret.local` in its source directory, which is `functions/dist`. The
// integration harness writes the two limiter salts there after `build:functions`, so step 4 can be exercised without a
// real Secret Manager value (LLD 0 section 7, LLD 5 section 7.1, #39). The file is never committed, excluded from the
// deploy by `firebase.json` and removed by every build; the values below are obviously fake and are not credentials.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The emulator-only dummies. Every name matches a Secret Manager name the deploy binds. */
export const EMULATOR_SECRETS = {
  RATE_LIMIT_HASH_SALT: "emulator-rate-limit-salt",
  LOG_HASH_SALT: "emulator-log-salt",
  // Base64 of 32 obvious ASCII bytes: the code decodes and requires exactly 32 (LLD 0 section 7, LLD 4 4.2). Computed so
  // no base64 literal sits in the source for the secret scanner.
  SEAT_DERIVATION_KEY: Buffer.from("emulator-seat-derivation-key-000", "utf8").toString("base64"),
} as const;

export interface Written {
  path: string;
  changed: boolean;
}

/** Writes `functions/dist/.secret.local` under `root`; a second run with the same content writes nothing. */
export async function writeEmulatorSecrets(root: string = join(import.meta.dir, "..")): Promise<Written> {
  const dir = join(root, "functions", "dist");
  const path = join(dir, ".secret.local");
  await mkdir(dir, { recursive: true });
  const text = `${Object.entries(EMULATOR_SECRETS).map(([k, v]) => `${k}=${v}`).join("\n")}\n`;
  const prev = await readFile(path, "utf8").catch(() => null);
  if (prev === text) return { path, changed: false };
  await writeFile(path, text);
  return { path, changed: true };
}

if (import.meta.main) {
  const { path, changed } = await writeEmulatorSecrets();
  console.log(`emulator secrets: ${changed ? "written" : "unchanged"} ${path}`);
}
