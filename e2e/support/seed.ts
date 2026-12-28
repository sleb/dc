import type { Page } from "@playwright/test";
import type { SettingsPatch } from "@dc/contracts";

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

export type SeedController = {
  state(): Promise<SeedGame>;
  start(): Promise<void>;
  saveDraft(name: string): Promise<void>;
  finishWriting(name: string): Promise<void>;
  write(name: string): Promise<void>;
  writeAll(): Promise<void>;
  play(name: string, options?: { pitch?: string; index?: number }): Promise<string>;
  playAll(options?: { pitch?: (i: number, name: string) => string | undefined }): Promise<void>;
  pick(): Promise<void>;
  finishGame(): Promise<void>;
  endGame(): Promise<void>;
};

export type SeededTable = {
  game: { gameId: string; code: string; invite: string };
  host: Page;
  hostName: string;
  names: string[];
  pages: Page[];
  controller: SeedController;
  byName: Record<string, Page>;
  open(name: string, page?: Page): Promise<Page>;
  join(name: string): Promise<void>;
};

export type SeedOptions = {
  seats?: number;
  names?: string[];
  hostName?: string;
  target?: number;
  settings?: SettingsPatch;
  phase?: SeedPhase;
  drafts?: string[];
  finish?: string[];
  cardText?: (i: number, name: string) => string;
  pitch?: (i: number, name: string) => string | undefined;
  open?: "all" | "none" | string[];
  pages?: Record<string, Page>;
  prepare?: (page: Page, name: string) => void | Promise<void>;
};

/** Red stub: the green step implements the emulator seeding helper. */
export async function seedTable(_host: Page, _device: () => Promise<Page>, _options: SeedOptions = {}): Promise<SeededTable> {
  throw new Error("e2e seeding helper is not implemented yet");
}
