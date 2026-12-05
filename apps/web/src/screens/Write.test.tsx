import { beforeEach, describe, expect, test } from "bun:test";
import type { CommandResponseLoose, ViewDocLoose } from "@dc/contracts";
import { act, fireEvent } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { parsed } from "../../test/fixtures";
import type { DraftRuntime } from "../drafts/draftStore";
import { resetSessions } from "../session/sessionStore";
import { Write } from "./Write";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
type LivePlayer = Extract<NonNullable<ViewDocLoose["view"]>, { audience: "player" }>;

/** The draft store's clock and storage, so a test never waits 1.5 s of real time. */
function manualDraft() {
  let now = 0;
  const timers = new Set<{ at: number; cb: () => void }>();
  const runtime: DraftRuntime = {
    local: memoryStorage(),
    now: () => now,
    after: (ms, cb) => {
      const t = { at: now + ms, cb };
      timers.add(t);
      return () => void timers.delete(t);
    },
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await new Promise<void>((r) => setTimeout(r, 0));
      const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      now = due.at;
      due.cb();
    }
    now = end;
    await new Promise<void>((r) => setTimeout(r, 0));
  };
  return { runtime, advance };
}

const ok = (name: string, draftSeq?: number): CommandResponseLoose => ({
  ok: true, version: 1, view: parsed(name).view!, replay: false, sv: 1, ...(draftSeq === undefined ? {} : { draftSeq }),
});
const write = (draft: DraftRuntime, fixture = "writing__player-writer") => renderGame(<Write draft={draft} />, fixture);
const type = (v: View, name: string, text: string) =>
  act(async () => void fireEvent.change(v.getByLabelText(name), { target: { value: text } }));
const click = (v: View, name: string | RegExp) => act(async () => void fireEvent.click(v.getByRole("button", { name })));

// W1 (LLD 7 sections 7.2, 9.1, 9.3).
describe("Write", () => {
  test("W1 renders the writer's counts from writeTarget and the header pill from you.cardsLeft", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.container.querySelector('[data-screen="write"]')).not.toBeNull();
    expect(v.getByRole("heading", { name: "Write your cards" })).toBeDefined();
    expect(v.getByRole("tablist")).toBeDefined();
    expect(v.getByRole("tab", { name: "Red cards (0 of 10 written)" })).toBeDefined();
    expect(v.getByRole("tab", { name: "Green cards (0 of 3 written)" })).toBeDefined();
    expect(v.container.textContent).toContain("Still to go: 10 red, 3 green");
    expect(v.getByLabelText("Red card 1")).toBeDefined();
    expect(v.getByRole("button", { name: "Add a card" })).toBeDefined();
    expect(v.getByRole("link", { name: "My seat" }).getAttribute("href")).toBe("/g/AbCdEfGhIjKlMnOpQrSt/me");
  });

  test("W1 typing updates the local count against writeTarget and the 80-code-point limit", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "My first car");
    expect(v.getByRole("tab", { name: "Red cards (1 of 10 written)" })).toBeDefined();
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).maxLength).toBe(80);
    expect(v.getByRole("status").textContent).toBe("Not saved");
  });

  test("W1 the late-joiner banner appears only in PLAYING", async () => {
    const clock = manualDraft();
    const writer = await write(clock.runtime);
    expect(writer.queryByText(/You joined a game in progress/)).toBeNull();
    writer.unmount();
    const late = await write(clock.runtime, "submitting__player-late-joiner-writing");
    expect(late.getByText("You joined a game in progress. Write your cards, then you'll be dealt in next round")).toBeDefined();
  });

  test("W1 empty lists offer examples, loaded lazily", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await click(v, "Need ideas? Show examples");
    expect(await v.findByRole("list", { name: "Examples" })).toBeDefined();
    expect(v.getAllByRole("button", { name: /^Use example:/ }).length).toBe(3);
  });

  test("W1 the save state reads Not saved, Saving..., then Saved", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "My first car");
    expect(v.getByRole("status").textContent).toBe("Not saved");
    await act(async () => clock.advance(1500));
    expect(v.getByRole("status").textContent).toBe("Saving...");
    expect(v.sent()).toEqual([["saveDraft", { red: ["My first car"], green: [] }]]);
    await v.reply(ok("writing__player-writer", 1));
    expect(v.getByRole("status").textContent).toBe("Saved");
  });

  test("W4 the tabs are a tablist, rows have accessible names and Finish is a real button", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.getAllByRole("tab")).toHaveLength(2);
    expect(v.getByRole("tabpanel")).toBeDefined();
    await act(async () => void fireEvent.click(v.getByRole("tab", { name: "Green cards (0 of 3 written)" })));
    expect(v.getByLabelText("Green card 1")).toBeDefined();
    const finish = v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement;
    expect(finish.tagName).toBe("BUTTON");
    expect(finish.disabled).toBe(true);
  });

  test("W5 a rejected save keeps the text, flags the row and leaves Finish disabled", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "bad");
    await act(async () => clock.advance(1500));
    await v.reply(rejection("CONTENT_REJECTED", "PROFANITY"));
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).value).toBe("bad");
    expect(v.getAllByRole("alert").some((a) => a.textContent === "This word isn't allowed in this game.")).toBe(true);
    expect((v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("W1 Finish is enabled only on a clean 0/0 draft and sends finishWriting", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const finish = () => v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement;
    expect(finish().disabled).toBe(true);

    const doc = parsed("writing__player-writer");
    const view = { ...(doc.view as LivePlayer), version: doc.view!.version + 1 };
    const draft = { red: Array.from({ length: 10 }, (_, i) => `Red ${i + 1}`), green: ["Green 1", "Green 2", "Green 3"] };
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft, view: { ...view, you: { ...view.you, cardsLeft: { red: 0, green: 0 } } } });
    expect(finish().disabled).toBe(false);
    await click(v, "Finish writing");
    expect(v.sent()).toEqual([["finishWriting", {}]]);
  });
});
