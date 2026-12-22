import { beforeEach, describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { act } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { resetUi } from "../lib/uiStore";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";
import { resetCommandNotice } from "./CommandNotice";

beforeEach(() => (resetSessions(), resetUi(), resetCommandNotice()));
const screen = (v: { container: HTMLElement }) => v.container.querySelector("[data-screen]")?.getAttribute("data-screen");

describe("CommandNotice (LLD 7 sections 5.3 and 9.4)", () => {
  const PLAY_COPY = "You've already played a card this round.";
  const playCard = async (v: Awaited<ReturnType<typeof renderGame>>) => {
    await act(async () => v.getAllByRole("radio")[0]!.click());
    await act(async () => v.getByRole("button", { name: /^Play "/ }).click());
  };

  test("the ALREADY_SUBMITTED info renders once and disappears with its round", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    await playCard(v);
    await v.reply(rejection("ALREADY_SUBMITTED"));
    expect(v.getAllByText(PLAY_COPY)).toHaveLength(1);

    const submittedDoc = parsed("submitting__player-submitted");
    await v.push({ ...submittedDoc, version: 10, view: { ...submittedDoc.view!, version: 10 } } as ViewDocLoose);
    expect(screen(v)).toBe("submitted");
    expect(v.getAllByText(PLAY_COPY)).toHaveLength(1);
    expect(v.container.querySelector("[data-command-notice]")).not.toBeNull();

    const next = parsed("submitting__player-unsubmitted");
    const nextView = next.view!;
    const round = nextView.kind === "live" ? nextView.round : null;
    await v.push({
      ...next,
      version: 11,
      view: { ...nextView, version: 11, ...(round && { round: { ...round, number: 3 } }) },
    } as ViewDocLoose);
    expect(v.queryByText(PLAY_COPY)).toBeNull();
  });

  test("the ALREADY_SUBMITTED info does not survive leaving the game", async () => {
    const v = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    await playCard(v);
    await v.reply(rejection("ALREADY_SUBMITTED"));
    expect(v.getByText(PLAY_COPY)).toBeDefined();
    v.unmount();
    const again = await renderGame(<GameBody gameId={G} />, "submitting__player-unsubmitted");
    expect(again.queryByText(PLAY_COPY)).toBeNull();
  });

});
