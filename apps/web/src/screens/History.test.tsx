import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, within } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { roundDoc } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { History } from "./History";
import { Over } from "./Over";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const history = (fixture = "judging__host") => renderGame(<History gameId={G} />, fixture, { path: `/g/${G}/history` });
const pushRounds = async (v: View, docs: unknown[]) => {
  await act(async () => {
    v.f.allRoundsListener().next({ docs: docs.map((d) => snap(d)), fromCache: false });
    await flush();
  });
};

// H9 (LLD 7 sections 4.1, 7.2, E3): one session-scoped all-rounds query, every documented round, no vote on your own card.
describe("History", () => {
  test("H9 a direct visit follows the all-rounds query once; no rounds says so", async () => {
    const v = await history();
    expect(v.container.querySelector("[data-screen]")?.getAttribute("data-screen")).toBe("history");
    expect(v.f.roundListens).toHaveLength(1);
    expect(v.f.openAllRounds()).toHaveLength(1);
    expect(v.container.textContent).toContain("No rounds yet");
    await pushRounds(v, []);
    expect(v.container.textContent).toContain("No rounds yet");
  });

  test("H9 every round doc: green, winner, plays with owners, absent and a redacted card", async () => {
    const v = await history();
    await pushRounds(v, [
      roundDoc(1),
      roundDoc(2, {
        green: { id: "c_0000000g02", text: null },
        plays: [{ playerId: "p_aaaaaaac", cardId: "c_0000000w02", text: null, pitch: null }],
        absent: ["p_aaaaaaad", "p_aaaaaaae"],
        redacted: true,
      }),
    ]);
    expect(v.container.textContent).toContain("Round 1");
    expect(v.container.textContent).toContain("Green 1");
    expect(v.container.textContent).toContain("Winner: Name2");
    expect(v.container.textContent).toContain("Name2: Winning 1");
    expect(v.container.textContent).toContain("Name0: Other 1");
    expect(v.container.textContent).toContain("Sat out: Name3");
    expect(v.container.textContent).toContain("Round 2");
    expect(v.container.textContent).toContain("[card removed]");
    expect(v.container.textContent).toContain("Sat out: Name3, Name4");
    expect(v.queryByRole("button", { name: /vote/i })).toBeNull();
    // A redacted play has no live card to remove: no dead control.
    expect(v.queryByRole("button", { name: 'Remove card "[card removed]"' })).toBeNull();
  });

  test("H9 a host may remove a resolved card from History only after confirming; a player may not", async () => {
    const host = await history("judging__host");
    await pushRounds(host, [roundDoc(1)]);
    await act(async () => void fireEvent.click(host.getByRole("button", { name: 'Remove card "Winning 1"' })));
    expect(host.sent()).toEqual([]);
    const dialog = host.getByRole("dialog", { name: 'Remove "Winning 1"?' });
    await act(async () => void fireEvent.click(within(dialog).getByRole("button", { name: "Remove card" })));
    expect(host.sent()).toEqual([["removeCard", { cardId: "c_0000000w01" }]]);
    host.unmount();
    const player = await history("submitting__player-submitted");
    await pushRounds(player, [roundDoc(1)]);
    expect(player.queryByRole("button", { name: /Remove card/ })).toBeNull();
  });

  test("#178 Over records the final phase on this device, once per phase", async () => {
    const fin = await renderGame(<Over />, "finished__player");
    expect(fin.fake.calls("markFinished")).toEqual([["markFinished", G, "FINISHED"]]);
    fin.unmount();
    const ended = await renderGame(<Over />, "ended__player");
    expect(ended.fake.calls("markFinished")).toEqual([["markFinished", G, "ENDED"]]);
  });

  test("H9 Over links to History", async () => {
    const v = await renderGame(<Over />, "finished__player");
    expect(v.getByRole("link", { name: "History" }).getAttribute("href")).toBe(`/g/${G}/history`);
  });
});
