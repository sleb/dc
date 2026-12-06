import { beforeEach, describe, expect, test } from "bun:test";
import type { CommandResponseLoose, ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { G } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import type { DraftRuntime } from "../drafts/draftStore";
import { keys } from "../lib/storage";
import { resetSessions } from "../session/sessionStore";
import { Write } from "./Write";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
type LivePlayer = Extract<NonNullable<ViewDocLoose["view"]>, { audience: "player" }>;

/** The draft store's clock and storage, so a test never waits 1.5 s of real time. */
function manualDraft() {
  let now = 0;
  const timers = new Set<{ at: number; cb: () => void }>();
  const online = new Set<() => void>();
  const runtime: DraftRuntime = {
    local: memoryStorage(),
    now: () => now,
    after: (ms, cb) => {
      const t = { at: now + ms, cb };
      timers.add(t);
      return () => void timers.delete(t);
    },
    online: (cb) => {
      online.add(cb);
      return () => void online.delete(cb);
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
  const emitOnline = () => online.forEach((cb) => cb());
  return { runtime, advance, emitOnline };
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
    expect(v.getByText("12 of 80 characters")).toBeDefined();
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).hasAttribute("maxLength")).toBe(false);
    expect(v.getByRole("status").textContent).toBe("Not saved");
  });

  test("W1 the counter counts code points and astral text is not truncated at half the limit", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const astral = "😀".repeat(80);
    await type(v, "Red card 1", astral);
    const input = v.getByLabelText("Red card 1") as HTMLInputElement;
    expect(input.value).toBe(astral);
    expect(input.hasAttribute("maxLength")).toBe(false);
    expect(v.getByText("80 of 80 characters")).toBeDefined();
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

  test("W1 a dirty mirror from a reload is resaved once the view is confirmed", async () => {
    const clock = manualDraft();
    clock.runtime.local.set(
      keys.draft(G),
      JSON.stringify({ red: ["old", "typed"], green: [], base: { red: ["old"], green: [] }, baseSeq: 0, dirty: true }),
    );
    const v = await write(clock.runtime);
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).value).toBe("old");
    await act(async () => clock.advance(1499));
    expect(v.sent()).toEqual([]); // debounced, not immediate
    await act(async () => clock.advance(1));
    expect(v.sent()).toEqual([["saveDraft", { red: ["old", "typed"], green: [] }]]);
  });

  test("W4 the tabs are a tablist, rows have accessible names and Finish is a real button", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.getAllByRole("tab")).toHaveLength(2);
    const red = v.getByRole("tab", { name: "Red cards (0 of 10 written)" });
    const green = v.getByRole("tab", { name: "Green cards (0 of 3 written)" });
    expect(v.getByRole("tabpanel").id).toBe("write-panel-red");
    expect(red.getAttribute("aria-controls")).toBe("write-panel-red");
    expect(green.getAttribute("aria-controls")).toBeNull(); // the inactive panel is not rendered
    await act(async () => void fireEvent.click(green));
    expect(v.getByLabelText("Green card 1")).toBeDefined();
    expect(v.getByRole("tabpanel").id).toBe("write-panel-green");
    expect(green.getAttribute("aria-controls")).toBe("write-panel-green");
    expect(red.getAttribute("aria-controls")).toBeNull();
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
    const row = v.getByLabelText("Red card 1").closest("li")!;
    const alerts = v.getAllByRole("alert");
    expect(alerts).toHaveLength(1); // the row alert, not a duplicate top-level one
    expect(within(row).getByRole("alert").textContent).toBe("This word isn't allowed in this game.");
    expect((v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("W5 a rejection on the inactive colour still shows the profanity copy", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const select = (name: string) => act(async () => void fireEvent.click(v.getByRole("tab", { name })));
    await select("Green cards (0 of 3 written)");
    await type(v, "Green card 1", "bad");
    await act(async () => clock.advance(1500));
    await v.reply(rejection("CONTENT_REJECTED", "PROFANITY"));
    await select("Red cards (0 of 10 written)");
    const top = v.getAllByRole("alert");
    expect(top).toHaveLength(1); // no row is visible on red, so the top-level copy must stand in
    expect(top[0]?.textContent).toBe("This word isn't allowed in this game.");
    await select("Green cards (1 of 3 written)");
    const row = v.getByLabelText("Green card 1").closest("li")!;
    const alerts = v.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(within(row).getByRole("alert")).toBeDefined();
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

  // O1 (5.8, #52; LLD 7 section 6.4): `online` flushes a dirty, idle draft at once, one in flight stays one, and a failed
  // flush keeps the local mirror.
  test("O1 reconnect flushes the dirty draft, never overlaps a save, and a failure keeps the mirror", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "Offline words");
    await act(async () => clock.advance(300)); // the 300 ms mirror throttle
    expect(v.sent()).toEqual([]);
    await act(async () => clock.emitOnline());
    await act(async () => clock.emitOnline());
    expect(v.sent()).toEqual([["saveDraft", { red: ["Offline words"], green: [] }]]);
    await v.f.calls.at(-1)!.fail(Object.assign(new Error("offline"), { code: "unavailable" }));
    // Still trying: the retry loop owns the status; the mirror and the editor keep the words.
    expect(v.getByRole("status").textContent).not.toBe("Saved");
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).value).toBe("Offline words");
    expect(JSON.parse(clock.runtime.local.get(keys.draft(G)) ?? "null").red).toEqual(["Offline words"]);
  });
});
