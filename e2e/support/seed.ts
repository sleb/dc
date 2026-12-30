// The emulator seeding helper (LLD 7 section 11.2, TT7, TT12): keeps the host sign-in/create UI path and real guest
// `joinGame` calls (so every seat has a real `#k=` rejoin link), then advances players and phase through the emulator-only
// `storeHarness` (`run`/`load`, the production Store and projector in the Node bundle) with host/seat actors. Pages attach
// only by opening the host game route or a seat's rejoin link, never the join/write screens. No direct Firestore writes and
// no production code change; the harness takes the actor and never deploys (LLD 0 P9).
import type { Page } from "@playwright/test";
import { CONTRACT_V } from "@dc/contracts";
import type { Command, SettingsPatch } from "@dc/contracts";
import { HOST, PORT } from "../../scripts/emulator-ports";
import { createGame, signInAsHost } from "./game";

export type SeedPhase = "lobby" | "writing" | "hand" | "judging" | "finished" | "ended";

export type SeedPlayerState = {
  id: string;
  uid: string;
  name: string;
  joinOrder: number;
  status: string;
  hand: string[];
  scorePile: string[];
  writeTarget: { red: number; green: number } | null;
  writeProgress: { red: number; green: number };
};

export type SeedRoundState = {
  number: number;
  judgeId: string | null;
  phase: "SUBMITTING" | "JUDGING";
  roster: string[];
  submissions: { playerId: string; cardId: string; pitch?: string }[];
  revealOrder: string[] | null;
  changedAtVersion: number;
};

export type SeedGame = {
  id: string;
  roomCode: string;
  hostId: string;
  version: number;
  phase: string;
  paused: boolean;
  settings: SettingsPatch;
  target: number | null;
  players: SeedPlayerState[];
  round: SeedRoundState | null;
  history: unknown[];
  winnerId: string | null;
};

export type DraftSpec = { red?: string[]; green?: string[] };

export type SeedController = {
  state(): Promise<SeedGame>;
  join(name: string): Promise<{ playerId: string; rejoinUrl: string }>;
  updateSettings(patch: SettingsPatch): Promise<void>;
  start(): Promise<void>;
  saveDraft(name: string, draft?: DraftSpec): Promise<void>;
  finishWriting(name: string): Promise<void>;
  write(name: string, draft?: DraftSpec): Promise<void>;
  writeAll(): Promise<void>;
  play(name: string, options?: { pitch?: string; index?: number }): Promise<string>;
  playAll(options?: { pitch?: (i: number, name: string) => string | undefined }): Promise<void>;
  closeSubmissions(): Promise<void>;
  passJudging(): Promise<void>;
  pick(options?: { choose?: (state: SeedGame) => string | undefined; winner?: string }): Promise<string>;
  playRound(options?: { pitch?: (i: number, name: string) => string | undefined; winner?: string; choose?: (state: SeedGame) => string | undefined }): Promise<string>;
  finishGame(): Promise<void>;
  endGame(): Promise<void>;
  judgeName(): Promise<string | null>;
  nonJudgeNames(): Promise<string[]>;
  playerIdOf(name: string): Promise<string>;
};

export type SeededTable = {
  game: { gameId: string; code: string; invite: string };
  host: Page;
  hostName: string;
  names: string[];
  readonly pages: Page[];
  controller: SeedController;
  readonly byName: Record<string, Page>;
  open(name: string, page?: Page): Promise<Page>;
  join(name: string): Promise<void>;
  pageOf(name: string): Page;
};

export type SeedOptions = {
  /** False when the caller already signed the host in and scanned the host home screen. */
  signInHost?: boolean;
  seats?: number;
  names?: string[];
  hostName?: string;
  target?: number;
  settings?: SettingsPatch;
  phase?: SeedPhase;
  /** Names whose full drafts are saved without finishing (a pre-transition seeding). */
  drafts?: string[];
  /** Names that save a full draft and finish writing during seeding. */
  finish?: string[];
  cardText?: (i: number, name: string) => string;
  pitch?: (i: number, name: string) => string | undefined;
  open?: "all" | "none" | string[];
  pages?: Record<string, Page>;
  prepare?: (page: Page, name: string) => void | Promise<void>;
};

const PROJECT = "demo-deepcuts";
const NAMES = ["Maya", "Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"] as const;
const STALE_COMMANDS = new Set(["confirmSubmission", "closeSubmissions", "pickWinner", "passJudging"]);

const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString("base64url");
/** The well-formed unsigned App Check token the emulators accept (as in functions/test-integration/support/emulator.ts). */
const FAKE_APP_CHECK = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;

type CallableBody<T> = { result?: T; error?: { status?: string; message?: string } };

async function callable<T>(name: string, data: unknown): Promise<T> {
  const res = await fetch(`http://${HOST}:${PORT.functions}/${PROJECT}/us-central1/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Firebase-AppCheck": FAKE_APP_CHECK },
    body: JSON.stringify({ data }),
  });
  if (!res.ok) throw new Error(`seed: callable ${name} HTTP ${res.status}`);
  const body = (await res.json()) as CallableBody<T>;
  if (body.error !== undefined) throw new Error(`seed: callable ${name} failed: ${body.error.status ?? "error"} ${body.error.message ?? ""}`);
  if (body.result === undefined) throw new Error(`seed: callable ${name} returned no result`);
  return body.result;
}

async function harnessLoad(gameId: string): Promise<SeedGame> {
  const result = await callable<{ ok: boolean; loaded: { game: SeedGame } | null }>("storeHarness", { v: CONTRACT_V, op: "load", gameId });
  if (!result.loaded) throw new Error(`seed: game ${gameId} is missing from the emulator`);
  return result.loaded.game;
}

type Outcome =
  | { kind: "accepted"; version: number; replay: boolean }
  | { kind: "rejected"; rejection: { code: string; detail?: string }; version: number }
  | { kind: "deleting" };

async function harnessRun(gameId: string, actor: { kind: "user"; uid: string }, cmd: Command, phase: string): Promise<void> {
  const result = await callable<{ ok: boolean; outcome: Outcome }>("storeHarness", {
    v: CONTRACT_V,
    op: "run",
    gameId,
    cmd,
    actor,
    idemKey: crypto.randomUUID(),
  });
  if (result.outcome.kind !== "accepted") {
    const reason = result.outcome.kind === "rejected" ? `${result.outcome.rejection.code}${result.outcome.rejection.detail === undefined ? "" : `/${result.outcome.rejection.detail}`}` : result.outcome.kind;
    throw new Error(`seed: ${cmd.type} was rejected in ${phase}: ${reason}`);
  }
}

async function waitForScreenReady(page: Page): Promise<void> {
  await page.locator('[data-screen]:not([data-screen="loading"])').first().waitFor({ state: "visible", timeout: 40_000 });
}

const playerOf = (game: SeedGame, name: string): SeedPlayerState => {
  const p = game.players.find((x) => x.name === name);
  if (p === undefined) throw new Error(`seed: no player named ${name} (have ${game.players.map((x) => x.name).join(", ")})`);
  return p;
};

const expectedPlayerOf = (game: SeedGame, name: string): SeedPlayerState => {
  const p = playerOf(game, name);
  if (p.status === "left" || p.status === "removed") throw new Error(`seed: player ${name} has left`);
  return p;
};

class Controller implements SeedController {
  private readonly hostName: string;
  private readonly cardText: (i: number, name: string) => string;

  constructor(
    readonly game: { gameId: string; code: string; invite: string },
    hostName: string,
    cardText?: (i: number, name: string) => string,
  ) {
    this.hostName = hostName;
    this.cardText = cardText ?? ((i) => `Red card ${i}`);
  }

  state(): Promise<SeedGame> {
    return harnessLoad(this.game.gameId);
  }

  async join(name: string): Promise<{ playerId: string; rejoinUrl: string }> {
    const res = await callable<{ ok: true; playerId: string; rejoinUrl: string } | { ok: false; reason: string; detail?: string }>("joinGame", {
      v: CONTRACT_V,
      target: { gameId: this.game.gameId },
      displayName: name,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!res.ok) throw new Error(`seed: joinGame for ${name} was refused: ${res.reason}${res.detail === undefined ? "" : `/${res.detail}`}`);
    return { playerId: res.playerId, rejoinUrl: res.rejoinUrl };
  }

  private actorOf(game: SeedGame, name: string): { kind: "user"; uid: string } {
    const p = expectedPlayerOf(game, name);
    return { kind: "user", uid: p.uid };
  }

  private hostActor(game: SeedGame): { kind: "user"; uid: string } {
    return { kind: "user", uid: game.hostId };
  }

  private async run(game: SeedGame, actor: { kind: "user"; uid: string }, cmd: Command): Promise<void> {
    const command = STALE_COMMANDS.has(cmd.type) && cmd.expectedVersion === undefined
      ? ({ ...cmd, expectedVersion: game.round?.changedAtVersion ?? 0 } as Command)
      : cmd;
    await harnessRun(this.game.gameId, actor, command, game.phase);
  }

  private async runHost(cmd: Command): Promise<void> {
    const game = await this.state();
    await this.run(game, this.hostActor(game), cmd);
  }

  private async runPlayer(name: string, build: (game: SeedGame) => Command): Promise<void> {
    const game = await this.state();
    await this.run(game, this.actorOf(game, name), build(game));
  }

  async updateSettings(patch: SettingsPatch): Promise<void> {
    await this.runHost({ type: "updateSettings", patch } as Command);
  }

  async start(): Promise<void> {
    await this.runHost({ type: "startGame" } as unknown as Command);
  }

  private fullDraft(game: SeedGame, name: string): { red: string[]; green: string[] } {
    const p = playerOf(game, name);
    const target = p.writeTarget ?? { red: 0, green: 0 };
    return {
      red: Array.from({ length: target.red }, (_, i) => this.cardText(i + 1, name)),
      green: Array.from({ length: target.green }, (_, i) => `Green card ${i + 1}`),
    };
  }

  async saveDraft(name: string, draft?: DraftSpec): Promise<void> {
    const game = await this.state();
    const full = this.fullDraft(game, name);
    const red = draft?.red ?? full.red;
    const green = draft?.green ?? full.green;
    await this.run(game, this.actorOf(game, name), { type: "saveDraft", red, green } as Command);
  }

  async finishWriting(name: string): Promise<void> {
    await this.runPlayer(name, () => ({ type: "finishWriting" }) as Command);
  }

  async write(name: string, draft?: DraftSpec): Promise<void> {
    await this.saveDraft(name, draft);
    await this.finishWriting(name);
  }

  async writeAll(): Promise<void> {
    const game = await this.state();
    const writers = game.players
      .filter((p) => p.status === "writing" && p.writeTarget !== null)
      .sort((a, b) => a.joinOrder - b.joinOrder);
    for (const p of writers) await this.write(p.name);
  }

  async play(name: string, options: { pitch?: string; index?: number } = {}): Promise<string> {
    const game = await this.state();
    const round = game.round;
    if (game.phase !== "PLAYING" || round === null || round.phase !== "SUBMITTING") {
      throw new Error(`seed: cannot play for ${name} in ${game.phase}${round === null ? "" : `/${round.phase}`}`);
    }
    const p = expectedPlayerOf(game, name);
    if (round.judgeId === p.id) throw new Error(`seed: ${name} is the judge and cannot play`);
    if (!round.roster.includes(p.id)) throw new Error(`seed: ${name} is not on the round roster`);
    if (round.submissions.some((s) => s.playerId === p.id)) throw new Error(`seed: ${name} has already played this round`);
    const cardId = p.hand[options.index ?? 0];
    if (cardId === undefined) throw new Error(`seed: ${name} has no card at hand index ${options.index ?? 0}`);
    const cmd: Command = {
      type: "confirmSubmission",
      cardId,
      ...(options.pitch === undefined ? {} : { pitch: options.pitch }),
    } as Command;
    await this.run(game, this.actorOf(game, name), cmd);
    return cardId;
  }

  async playAll(options: { pitch?: (i: number, name: string) => string | undefined } = {}): Promise<void> {
    let i = 0;
    for (;;) {
      const game = await this.state();
      const round = game.round;
      if (game.phase !== "PLAYING" || round === null || round.phase !== "SUBMITTING") return;
      const eligible = game.players
        .filter((p) => p.status === "active" && round.roster.includes(p.id) && p.id !== round.judgeId && p.hand.length > 0 && !round.submissions.some((s) => s.playerId === p.id))
        .sort((a, b) => a.joinOrder - b.joinOrder);
      const next = eligible[0];
      if (next === undefined) return;
      const pitch = options.pitch?.(i, next.name);
      await this.play(next.name, pitch === undefined ? {} : { pitch });
      i += 1;
    }
  }

  async closeSubmissions(): Promise<void> {
    const game = await this.state();
    if (game.round?.phase !== "SUBMITTING") return;
    await this.run(game, this.hostActor(game), { type: "closeSubmissions" } as Command);
  }

  async passJudging(): Promise<void> {
    await this.runHost({ type: "passJudging" } as Command);
  }

  async pick(options: { choose?: (state: SeedGame) => string | undefined; winner?: string } = {}): Promise<string> {
    const game = await this.state();
    const round = game.round;
    if (round?.phase !== "JUDGING" || round.revealOrder === null) throw new Error(`seed: cannot pick in ${game.phase}/${round?.phase ?? "no round"}`);
    let submissionId: string | undefined;
    if (options.choose !== undefined) submissionId = options.choose(game);
    else if (options.winner !== undefined) submissionId = round.submissions.find((s) => s.playerId === playerOf(game, options.winner!).id)?.cardId;
    submissionId ??= round.revealOrder[0];
    if (submissionId === undefined || !round.revealOrder.includes(submissionId)) {
      throw new Error(`seed: pickWinner candidate ${String(submissionId)} is not in round ${round.number}'s reveal`);
    }
    const judge = game.players.find((p) => p.id === round.judgeId);
    if (judge === undefined) throw new Error("seed: the round has no judge record");
    await this.run(game, { kind: "user", uid: judge.uid }, { type: "pickWinner", submissionId } as Command);
    return submissionId;
  }

  async playRound(options: { pitch?: (i: number, name: string) => string | undefined; winner?: string; choose?: (state: SeedGame) => string | undefined } = {}): Promise<string> {
    const game = await this.state();
    if (game.round?.phase === "SUBMITTING") await this.playAll({ ...(options.pitch === undefined ? {} : { pitch: options.pitch }) });
    return this.pick({
      ...(options.winner === undefined ? {} : { winner: options.winner }),
      ...(options.choose === undefined ? {} : { choose: options.choose }),
    });
  }

  async finishGame(): Promise<void> {
    for (let step = 0; step < 100; step++) {
      const game = await this.state();
      if (game.phase === "FINISHED" || game.phase === "ENDED") return;
      if (game.phase !== "PLAYING") throw new Error(`seed: finishGame cannot run in ${game.phase}`);
      if (game.round?.phase === "SUBMITTING") await this.playAll();
      else if (game.round?.phase === "JUDGING") {
        await this.pick({
          choose: (state) => {
            const round = state.round;
            if (round === null || round.revealOrder === null) return undefined;
            const scoreOf = (playerId: string): number => state.players.find((p) => p.id === playerId)?.scorePile.length ?? -1;
            const orderOf = (playerId: string): number => state.players.find((p) => p.id === playerId)?.joinOrder ?? 0;
            const candidates = round.submissions
              .filter((s) => round.revealOrder!.includes(s.cardId))
              .sort((a, b) => scoreOf(b.playerId) - scoreOf(a.playerId) || orderOf(a.playerId) - orderOf(b.playerId));
            return candidates[0]?.cardId;
          },
        });
      } else return;
    }
    throw new Error("seed: finishGame did not reach FINISHED within 100 commands");
  }

  async endGame(): Promise<void> {
    await this.runHost({ type: "endGame" } as unknown as Command);
  }

  async judgeName(): Promise<string | null> {
    const game = await this.state();
    const id = game.round?.judgeId;
    if (id === null || id === undefined) return null;
    return game.players.find((p) => p.id === id)?.name ?? null;
  }

  async nonJudgeNames(): Promise<string[]> {
    const game = await this.state();
    const round = game.round;
    if (round === null) return [];
    return game.players
      .filter((p) => p.status === "active" && round.roster.includes(p.id) && p.id !== round.judgeId)
      .sort((a, b) => a.joinOrder - b.joinOrder)
      .map((p) => p.name);
  }

  async playerIdOf(name: string): Promise<string> {
    return playerOf(await this.state(), name).id;
  }
}

class Table implements SeededTable {
  readonly controller: Controller;
  readonly names: string[];
  readonly byName: Record<string, Page> = {};
  private readonly records = new Map<string, { playerId: string; rejoinUrl: string }>();
  private readonly prepared = new WeakSet<Page>();

  constructor(
    readonly game: { gameId: string; code: string; invite: string },
    readonly host: Page,
    readonly hostName: string,
    names: readonly string[],
    private readonly device: () => Promise<Page>,
    private readonly options: SeedOptions,
  ) {
    this.controller = new Controller(game, hostName, options.cardText);
    this.names = [...names];
  }

  get pages(): Page[] {
    return this.names.flatMap((name) => {
      const page = this.byName[name];
      return page === undefined ? [] : [page];
    });
  }

  pageOf(name: string): Page {
    const page = this.byName[name];
    if (page === undefined) throw new Error(`seed: page for ${name} is not open`);
    return page;
  }

  async join(name: string): Promise<void> {
    if (this.records.has(name)) return;
    const record = await this.controller.join(name);
    this.records.set(name, record);
    if (!this.names.includes(name)) this.names.push(name);
  }

  private async prepare(page: Page, name: string): Promise<void> {
    if (this.prepared.has(page)) return;
    this.prepared.add(page);
    if (this.options.prepare !== undefined) await this.options.prepare(page, name);
  }

  async open(name: string, provided?: Page): Promise<Page> {
    const existing = this.byName[name];
    if (existing !== undefined && provided === undefined) return existing;
    const isHost = name === this.hostName;
    if (!isHost && !this.records.has(name)) await this.join(name);
    const page = provided ?? (isHost ? this.host : await this.device());
    await this.prepare(page, name);
    if (isHost) await page.goto(`/g/${this.game.gameId}`);
    else await page.goto(this.records.get(name)!.rejoinUrl);
    await waitForScreenReady(page);
    this.byName[name] = page;
    return page;
  }
}

/**
 * Seed a table: host sign-in/create through the UI, joiners through real guest `joinGame` calls, then the requested phase
 * through `storeHarness` (`lobby`, `writing` with optional `drafts`/`finish`, `hand`, `judging`, `finished`, `ended`).
 * Pages open after seeding (or when `open: "none"` stays closed for the caller to open), so a seed to hand/judging never
 * renders the join or write screens.
 */
export async function seedTable(host: Page, device: () => Promise<Page>, options: SeedOptions = {}): Promise<SeededTable> {
  const hostName = options.hostName ?? options.names?.[0] ?? "Maya";
  const names = options.names !== undefined ? [...options.names] : NAMES.slice(0, options.seats ?? 3);
  if (names.length === 0 || names[0] !== hostName) throw new Error(`seed: names[0] must be the host name ${hostName}`);
  if (options.seats !== undefined && names.length !== options.seats && options.names === undefined) throw new Error("seed: names and seats disagree");

  if (options.signInHost !== false) await signInAsHost(host);
  const created = await createGame(host, hostName, options.target === undefined ? {} : { target: options.target });
  // Leave the lobby while the emulator advances: a page listening in the lobby would render the intermediate write screen.
  await host.goto("about:blank");

  const table = new Table(created, host, hostName, names, device, options);
  for (const name of names.slice(1)) await table.join(name);
  if (options.settings !== undefined) await table.controller.updateSettings(options.settings);

  const phase = options.phase ?? "lobby";
  if (phase !== "lobby") {
    await table.controller.start();
    if (phase === "writing") {
      for (const name of options.drafts ?? []) await table.controller.saveDraft(name);
      for (const name of options.finish ?? []) await table.controller.write(name);
    } else {
      await table.controller.writeAll();
      if (phase === "judging") await table.controller.playAll({ ...(options.pitch === undefined ? {} : { pitch: options.pitch }) });
      else if (phase === "finished" || phase === "ended") {
        await table.controller.finishGame();
        if (phase === "ended") await table.controller.endGame();
      }
    }
  }

  const open = options.open ?? "all";
  if (open !== "none") {
    const list = open === "all" ? table.names : open;
    for (const name of list) await table.open(name, options.pages?.[name]);
  }
  return table;
}

/** Wait until a page renders the named screen (useful after a live helper advance). */
export async function expectScreen(page: Page, screen: string, timeout = 30_000): Promise<void> {
  await page.locator(`[data-screen="${screen}"]`).first().waitFor({ state: "visible", timeout });
}
