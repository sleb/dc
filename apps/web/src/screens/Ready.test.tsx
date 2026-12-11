import { beforeEach, describe, expect, test } from "bun:test";
import { ViewDocLooseSchema, type ViewDocLoose } from "@dc/contracts";
import { renderGame } from "../../test/game";
import { parsed, raw } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { Ready } from "./Ready";

beforeEach(resetSessions);

const ready = (name = "writing__player-finished") => renderGame(<Ready />, name);

// W2 (LLD 7 section 7.2): counts only, who we wait on, and the WRITING/PLAYING copy difference.
describe("Ready", () => {
  test("W2 shows the WRITING copy, the waiting players and their red counts, and no draft text or green", async () => {
    const v = await ready();
    expect(v.container.querySelector('[data-screen="ready"]')).not.toBeNull();
    expect(v.getByRole("heading", { name: "You're ready" })).toBeDefined();
    expect(v.getByText("Waiting for others to finish")).toBeDefined();
    expect(v.getByRole("list", { name: "Still to write" })).toBeDefined();
    // #132: each writer's saved count against their own target, from players[].progress.
    expect(v.getByText("Name0: 4 of 10 red")).toBeDefined();
    expect(v.getByText("Name2: 0 of 10 red")).toBeDefined();
    expect(v.getByText("Name3: 10 of 10 red")).toBeDefined();
    expect(v.container.textContent).not.toMatch(/green/i);
    expect(v.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe("/g/AbCdEfGhIjKlMnOpQrSt/me");
    expect(v.container.querySelector("input")).toBeNull();
  });

  test("W2 a PLAYING late joiner reads You're in, not Waiting for others", async () => {
    const v = await ready();
    const doc = parsed("writing__player-finished");
    const playing = { ...doc, version: doc.version + 1, view: { ...(doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>), phase: "PLAYING", version: doc.view!.version + 1 } };
    await v.push(playing as ViewDocLoose);
    expect(v.getByText("You're in. You'll be dealt in at the next round")).toBeDefined();
    expect(v.queryByText("Waiting for others to finish")).toBeNull();
  });

  test("W2 a draft region is never rendered on Ready", async () => {
    const v = await ready();
    const doc = parsed("writing__player-finished");
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft: { red: ["Secret draft text"], green: [] } });
    expect(v.container.textContent).not.toContain("Secret draft text");
  });
});

// #129 W3: a WRITING pause is shown on Ready: the reason and what happens next, and nothing when not paused.
describe("Ready while paused (#129)", () => {
  test("W3 shows the reason line when pause is set and nothing when it is null", async () => {
    const v = await ready();
    expect(v.queryByText(/more player/)).toBeNull();
    const doc = parsed("writing__player-finished");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, paused: true, pause: { cause: "too_few_seated", needed: 2 } } } as ViewDocLoose);
    expect(v.getByText("Waiting for 2 more players")).toBeDefined();
    // Cross-step review 4868049119: Ready comes after finishWriting, so the player is not told they can keep writing.
    expect(v.getByText("Play starts once enough players have joined and everyone has finished writing. The host can also end it.")).toBeDefined();
    expect(v.container.textContent).not.toContain("keep writing");
  });
});

type Live = Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
type Seat = Live["players"][number];

// #132 W2, W3: Ready lists the seats still writing (non-null players[].progress), never a submitter or the judge from waitingOn.
describe("Ready writing progress (#132)", () => {
  const pushed = async (edit: (view: Live) => Live) => {
    const v = await ready();
    const doc = parsed("writing__player-finished");
    const view = doc.view as Live;
    await v.push({ ...doc, version: doc.version + 1, view: { ...edit(view), version: view.version + 1 } } as ViewDocLoose);
    return v;
  };
  test("W2 in PLAYING a seat in waitingOn that is not writing (a submitter) is not listed", async () => {
    const v = await pushed((view) => ({
      ...view, phase: "PLAYING",
      players: view.players.map((p): Seat => (p.name === "Name3" ? { ...p, status: "active", cardsLeft: null, progress: null } : p)),
    }));
    expect(v.getByText("Name0: 4 of 10 red")).toBeDefined();
    expect(v.getByText("Name2: 0 of 10 red")).toBeDefined();
    const still = v.getByRole("list", { name: "Still to write" });
    expect(still.textContent).not.toContain("Name3");
    expect(still.querySelectorAll("li").length).toBe(2);
  });
  test("W2 with no seat writing it says Everyone else is ready.", async () => {
    const v = await pushed((view) => ({ ...view, phase: "PLAYING", players: view.players.map((p): Seat => ({ ...p, cardsLeft: null, progress: null })) }));
    expect(v.getByText("Everyone else is ready.")).toBeDefined();
    expect(v.queryByRole("list", { name: "Still to write" })).toBeNull();
  });
  test("W3 a doc stored before rev 6 (no progress) lists the writers from cardsLeft as n red to go, not Everyone else is ready.", async () => {
    const v = await ready();
    const old = raw("writing__player-finished") as { version: number; view: { version: number; players: Record<string, unknown>[] } };
    const doc = ViewDocLooseSchema.parse({ ...old, version: old.version + 1, view: { ...old.view, version: old.view.version + 1, players: old.view.players.map(({ progress: _p, ...rest }) => rest) } });
    await v.push(doc);
    expect(v.container.querySelector('[data-screen="ready"]')).not.toBeNull();
    // Review 4867879739: the writers still come from cardsLeft, with the pre-#132 "n red to go" line, never "Everyone else is ready.".
    expect(v.queryByText(/ of \d+ red/)).toBeNull();
    expect([...v.getByRole("list", { name: "Still to write" }).querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Name0: 6 red to go", "Name2: 10 red to go", "Name3: 0 red to go"]);
    expect(v.queryByText("Everyone else is ready.")).toBeNull();
  });
});
