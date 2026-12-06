import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { parsed, roundDoc } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";

beforeEach(resetSessions);

function fakeWithSeen(lastSeenResolved = 0) {
  const fake = fakeServices();
  fake.remembered.push({ gameId: G, role: "seat", name: "Me", lastOpenedAt: 1, lastSeenResolved, lastWaitingOnMe: false, lastSeenAt: 1 });
  return fake;
}

const pushRound = async (v: Awaited<ReturnType<typeof renderGame>>, doc: unknown) => {
  await act(async () => {
    v.f.listener("rounds").next(snap(doc));
    await flush();
  });
};

// R11 (LLD 7 sections 4.1, 7.1): the resolved round panel, its skeleton and registry-backed dismissal.
describe("ResultPanel", () => {
  test("a skeleton until rounds/{resolved} arrives, then the winner, the other plays, the absent and [card removed]", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();

    expect(v.container.querySelector("[data-result-skeleton]")).not.toBeNull();
    expect(v.container.textContent).not.toContain("Winner:");
    expect(v.container.textContent).not.toContain("Winning 1");
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();

    await pushRound(v, roundDoc(1, {
      plays: [
        { playerId: "p_aaaaaaac", cardId: "c_0000000w01", text: null, pitch: null },
        { playerId: "p_aaaaaaaa", cardId: "c_0000000p01", text: "Other 1", pitch: null },
      ],
      absent: ["p_aaaaaaad"],
    }));
    expect(v.container.textContent).toContain("Round 1");
    expect(v.container.textContent).toContain('Winner: Name2 with "[card removed]"');
    expect(v.container.textContent).toContain("Also played");
    expect(v.container.textContent).toContain("Other 1");
    expect(v.container.textContent).toContain("Name0");
    expect(v.container.textContent).toContain("Sat out");
    expect(v.container.textContent).toContain("Name3");
  });

  test("Dismiss updates the registry's lastSeenResolved, writes no tab flag, and the panel stays gone", async () => {
    const fake = fakeWithSeen(0);
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await act(async () => v.getByRole("button", { name: "Dismiss" }).click());

    expect(fake.remembered[0]!.lastSeenResolved).toBe(1);
    expect(fake.calls("markSeenResolved")).toHaveLength(1);
    expect(fake.tab.dump()).toBe("[]");
    expect(fake.session.dump()).toBe("[]");
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();

    const doc = parsed("submitting__player-submitted");
    await v.push({ ...doc, version: 11, view: { ...doc.view!, version: 11 } } as ViewDocLoose);
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("a reload with the stored value does not show the panel again; the registry read gates it first", async () => {
    const fake = fakeWithSeen(0);
    let settleRead!: (v: Awaited<ReturnType<typeof fake.services.registry.getGame>>) => void;
    const gate = new Promise<Awaited<ReturnType<typeof fake.services.registry.getGame>>>((r) => (settleRead = r));
    const realGetGame = fake.services.registry.getGame;
    fake.services.registry.getGame = () => gate;

    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    expect(v.queryByRole("button", { name: "Dismiss" })).toBeNull(); // hidden until the async read settles
    await act(async () => {
      settleRead(fake.remembered[0]);
      await flush();
    });
    expect(v.getByRole("button", { name: "Dismiss" })).toBeDefined();
    v.unmount();

    fake.services.registry.getGame = realGetGame;
    fake.remembered[0]!.lastSeenResolved = 1;
    const reload = await renderGame(<GameBody gameId={G} />, "submitting__player-submitted", { fake });
    await reload.settle();
    await pushRound(reload, roundDoc(1));
    expect(reload.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  test("a spectator without a registry entry sees the panel; dismissal updates no record and creates none", async () => {
    const fake = fakeServices();
    const v = await renderGame(<GameBody gameId={G} />, "submitting__spectator", { fake });
    await v.settle();
    await pushRound(v, roundDoc(1));
    await act(async () => v.getByRole("button", { name: "Dismiss" }).click());
    expect(fake.remembered).toHaveLength(0);
  });
});
