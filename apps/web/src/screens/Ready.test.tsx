import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { renderGame } from "../../test/game";
import { parsed } from "../../test/fixtures";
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
    expect(v.getByText("Name0: 6 red to go")).toBeDefined();
    expect(v.getByText("Name2: 10 red to go")).toBeDefined();
    expect(v.getByText("Name3: 0 red to go")).toBeDefined();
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
