// A screen inside a real `GameSession` on fake deps, with the fake services.
import type { CommandResponseLoose, ViewDocLoose } from "@dc/contracts";
import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ServicesContext } from "../src/app/services";
import { GameContext, GameSession } from "../src/game/GameSession";
import { sessionStore, type SessionState } from "../src/session/sessionStore";
import { fakeGameDeps, flush, snap } from "./fakes/fakeGameDeps";
import { fakeServices, G } from "./fakes/fakeServices";
import { parsed } from "./fixtures";

export type Options = { kind?: "seat" | "host" | "spectator"; fake?: ReturnType<typeof fakeServices>; path?: string; cached?: boolean };

export async function renderGame(ui: ReactNode, fixture: string | null, { kind = "seat", fake = fakeServices(), path = `/g/${G}`, cached = false }: Options = {}) {
  const f = fakeGameDeps();
  const appName = kind === "host" ? "[DEFAULT]" : `game-${G}`;
  const live: SessionState = { status: "live", kind, gameId: G, appName };
  sessionStore.set((r) => ({ ...r, sessions: { ...r.sessions, [G]: live } }));
  const game = new GameSession({ gameId: G, kind, appName }, f.deps);
  const loc = memoryLocation({ path, record: true });
  // The first view is applied before the screen renders, as `GameBody` only mounts a screen once there is one.
  await flush();
  if (fixture !== null) f.listener().next(snap(parsed(fixture), cached));
  const view = render(
    <ServicesContext value={fake.services}>
      <Router hook={loc.hook}>
        <GameContext value={game}>{ui}</GameContext>
      </Router>
    </ServicesContext>,
  );
  const settle = () => act(flush);
  const push = async (doc: ViewDocLoose, fromCache = false) => {
    await act(async () => (f.listener().next(snap(doc, fromCache)), flush()));
  };
  await settle();
  const reply = async (r: CommandResponseLoose) => {
    await act(async () => (f.calls.at(-1)!.reply(r), flush()));
  };
  const sent = () => f.calls.map((c) => [c.request.type, c.request.payload]);
  return { ...view, f, game, fake, loc, settle, push, reply, sent, at: () => loc.history.at(-1) };
}
export const rejection = (reason: string, detail?: string): CommandResponseLoose => ({ ok: false, reason, version: 4, sv: 1, ...(detail ? { detail } : {}) });
