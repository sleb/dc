import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ViewDocLooseSchema } from "@dc/contracts";
import { PROJECT, db, fakeAppCheck } from "./support/emulator";
import { clear } from "./store/support/harness";
import { FIXTURE_IDS } from "./store/support/fixture-names";
import { realDeps } from "../../scripts/playtest";

// P11 (issue #111): the seat CLI for agent players, driven as a real process against the Auth, Firestore and Functions
// emulators. It seeds `lobby3`, joins three seats through the CLI entry point, reads each seat's own view, sends one
// command per seat, shows a seat cannot read another seat's view, and shows a saved session survives a process restart
// (every invocation is a new process). The emulator accepts any App Check header, so real enforcement, the Identity
// Toolkit exchange and rules-gated reads on `deepcuts-staging` stay with the first staging table (#53).

const ROOT = join(import.meta.dir, "..", "..");
const GAME = FIXTURE_IDS.lobby3;
const SEATS = ["alpha", "bravo", "charlie"] as const;

let dir = "";
const stateOf = (seat: string): string => join(dir, `${seat}.json`);

type Ran = { code: number; out: string; err: string };
function cli(args: string[], seat?: string): Ran {
  const p = Bun.spawnSync({
    cmd: ["bun", join(ROOT, "scripts", "playtest.ts"), ...args, "--project", PROJECT, ...(seat === undefined ? [] : ["--seat", seat, "--state", stateOf(seat)])],
    cwd: ROOT,
    env: { ...process.env, APPCHECK_DEBUG_TOKEN: "" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return { code: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
}
const json = (r: Ran): Record<string, unknown> => JSON.parse(r.out) as Record<string, unknown>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "playtest-cli-"));
  await clear();
  const seed = Bun.spawnSync({ cmd: ["bun", join(ROOT, "scripts", "seed.ts"), "--fixture", "lobby3"], cwd: ROOT, stdout: "pipe", stderr: "pipe", timeout: 300_000 });
  if (seed.exitCode !== 0) throw new Error(`seed lobby3 failed: ${seed.stderr.toString()}`);
}, 300_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await clear();
});

test("three seats join the seeded lobby, each in its own process, and each state file is 0600", () => {
  const ids = new Set<string>();
  for (const seat of SEATS) {
    const r = cli(["join", "--game", GAME, "--name", `Bot ${seat}`], seat);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const out = json(r);
    expect(out).toMatchObject({ ok: true, seat, gameId: GAME });
    ids.add(out["playerId"] as string);
  }
  expect(ids.size).toBe(3);
});

test("the state files are 0600 and the output holds no token or rejoin secret", async () => {
  for (const seat of SEATS) {
    expect((await stat(stateOf(seat))).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(await readFile(stateOf(seat), "utf8")) as { refreshToken: string; rejoinSecret: string };
    const r = cli(["view"], seat);
    expect(r.out).not.toContain(saved.refreshToken);
    expect(r.out).not.toContain(saved.rejoinSecret);
    expect(r.err).not.toContain(saved.refreshToken);
  }
});

test("each seat reads its own view in a fresh process: the saved session survives a restart", () => {
  for (const seat of SEATS) {
    const r = cli(["view"], seat);
    expect(r.code).toBe(0);
    const out = json(r);
    const view = out["view"] as { audience: string; you: { playerId: string }; gameId: string };
    expect(view.audience).toBe("player");
    expect(view.gameId).toBe(GAME);
    expect(view.you.playerId).toMatch(/^p_[a-z2-7]{8}$/);
  }
});

test("a seat cannot read another seat's view", async () => {
  const [a, b] = SEATS.map((s) => JSON.parse(readFileSync(stateOf(s), "utf8")) as { playerId: string; refreshToken: string });
  if (a === undefined || b === undefined) throw new Error("no seat state");
  const deps = realDeps(PROJECT);
  const session = await deps.refreshIdToken(a.refreshToken, fakeAppCheck);
  const own = await deps.readViewDoc(GAME, a.playerId, session.idToken, fakeAppCheck);
  expect(own.status).toBe(200);
  expect(ViewDocLooseSchema.safeParse(own.doc).success).toBe(true);
  const other = await deps.readViewDoc(GAME, b.playerId, session.idToken, fakeAppCheck);
  expect(other.status).toBe(403);
});

test("each seat sends one command and gets the server's typed answer", () => {
  for (const seat of SEATS) {
    // A lobby takes no draft: the typed WRONG_PHASE proves the request reached the pipeline with a valid seat session.
    const r = cli(["command", "saveDraft", "--payload", JSON.stringify({ red: ["a"], green: [] })], seat);
    expect(r.code).toBe(1);
    expect(json(r)).toMatchObject({ ok: false, reason: "WRONG_PHASE" });
  }
});

test("round prints a seeded resolved round from a fresh process, and a round that has not resolved fails (#117)", async () => {
  // Seeds rounds/1 for the lobby game directly (the rules allow any signed-in read); no fixture finishes a game cheaply.
  const seat = SEATS[0];
  const saved = JSON.parse(await readFile(stateOf(seat), "utf8")) as { playerId: string };
  await db.doc(`games/${GAME}/rounds/1`).set({ schema: 1, round: 1, judgeId: saved.playerId, winnerId: saved.playerId, winnerCardId: "c_0000000001", green: { id: "c_0000000900", text: "g" }, plays: [{ playerId: saved.playerId, cardId: "c_0000000001", text: "t", pitch: null }], absent: [], resolvedAt: 1, redacted: false });
  const r = cli(["round", "--n", "1"], seat);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(json(r)).toMatchObject({ ok: true, round: 1, winner: { playerId: saved.playerId, text: "t" }, green: { text: "g" } });
  const missing = cli(["round", "--n", "7"], seat);
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("has not resolved");
});

test("leave leaves the game and removes the state; a second leave is a no-op", async () => {
  for (const seat of SEATS) {
    const r = cli(["leave"], seat);
    expect(r.code).toBe(0);
    expect(await Bun.file(stateOf(seat)).exists()).toBe(false);
    expect(cli(["leave"], seat).code).toBe(0);
  }
});
