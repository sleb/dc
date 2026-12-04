import { expect, test } from "bun:test";
import { httpsCallable } from "firebase/functions";
import { callableClient } from "./support/emulator";

// P19 harness input (LLD 0, issue #16). Sentinel strings go into every user-supplied field of one accepted call and
// one rejected call. This test only sends them; the harness (`bun run test:integration:logs`, scripts/run-integration-sentinels.ts)
// captures what the emulators print and fails the run if a sentinel reached a log line. The full-game version, with
// real fields, arrives with #40 and #44.
// `v` since #38: `ping` carries the wire version its wrapper gates on.
const SENTINEL_FIELDS = { v: 1, displayName: "NAME-SENTINEL-ping", card: "CARD-SENTINEL-ping", email: "sentinel@example.test" };

const client = (name: string, withAppCheck: boolean) => callableClient(name, { withAppCheck });

test("L1 an accepted call carrying sentinels succeeds", async () => {
  const res = await httpsCallable<unknown, { ok: boolean }>(client("sentinel-ok", true), "ping")(SENTINEL_FIELDS);
  expect(res.data.ok).toBe(true);
});

test("L1 a rejected call (no App Check token) carrying sentinels is refused", async () => {
  const call = httpsCallable(client("sentinel-rejected", false), "ping");
  await expect(call({ ...SENTINEL_FIELDS, displayName: "NAME-SENTINEL-rejected" })).rejects.toMatchObject({ code: "functions/unauthenticated" });
});
