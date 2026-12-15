import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { RoundDocLooseSchema, RoundDocSchema, type ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { parsed, roundDoc } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { History } from "./History";

// #168 V8 (LLD 7 section 7.1a Privacy mask; LLD 2 sections 4.2 and 7.1; LLD 1 section 7.1): table talk is live public
// data only. No talk appears in a RoundDoc or in History, and the History reader/renderer never names `.talk`.
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
export const readsTalk = (text: string): boolean => /\.talk\b/.test(strip(text));

beforeEach(resetSessions);

describe("table talk privacy web guard (#168)", () => {
  test("source guard: History never reads .talk, with a planted negative control", () => {
    const source = readFileSync(new URL("./History.tsx", import.meta.url), "utf8");
    expect(readsTalk(source)).toBe(false);
    expect(readsTalk("view.players[0].talk")).toBe(true);
    expect(readsTalk("const t = doc.talk;")).toBe(true);
    expect(readsTalk("// never read .talk here")).toBe(false);
  });

  test("a RoundDoc carries no talk key and the strict schema rejects a planted one", () => {
    const doc = roundDoc(1);
    expect(Object.keys(doc)).not.toContain("talk");
    expect(JSON.stringify(doc)).not.toContain("talk");
    expect(RoundDocSchema.safeParse(doc).success).toBe(true);
    const planted = { ...doc, talk: "Nice" };
    expect(RoundDocSchema.safeParse(planted).success).toBe(false);
    // The loose client schema tolerates the additive key (forward compatibility); History still never renders it.
    expect(RoundDocLooseSchema.safeParse(planted).success).toBe(true);
  });

  test("History renders no talk from a live view or from a loosely parsed round doc with a planted talk key", async () => {
    const doc = parsed("judging__host");
    const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
    const talked = { ...view, players: view.players.map((p) => ({ ...p, talk: "Hurry up" })) };
    const v = await renderGame(createElement(History, { gameId: G }), null, { path: `/g/${G}/history` });
    await v.push({ ...doc, version: doc.version + 1, view: talked } as ViewDocLoose);
    await act(async () => {
      v.f.allRoundsListener().next({ docs: [snap(roundDoc(1)), snap({ ...roundDoc(2), talk: "Hurry up" })], fromCache: false });
      await flush();
    });
    expect(v.container.querySelector("[data-screen='history']")).not.toBeNull();
    expect(v.container.textContent).toContain("Round 1");
    expect(v.container.textContent).toContain("Winner: Name2");
    expect(v.container.textContent).not.toContain("Hurry up");
    expect(JSON.stringify(talked.players.map((p) => p.talk))).toContain("Hurry up");
  });
});
