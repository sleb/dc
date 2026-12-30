import { beforeEach, describe, expect, test } from "bun:test";
import { ViewDocLooseSchema, type CommandResponseLoose, type ViewDocLoose } from "@dc/contracts";
import { act, fireEvent, within } from "@testing-library/react";
import { rejection, renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { G } from "../../test/fakes/fakeServices";
import { parsed, raw } from "../../test/fixtures";
import type { DraftRuntime } from "../drafts/draftStore";
import { RED_PROMPTS } from "../i18n/prompts";
import { keys } from "../lib/storage";
import { CallError } from "../firebase/callable";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";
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
  ok: true, version: 1, view: packGame(name).view!, replay: false, sv: 1, ...(draftSeq === undefined ? {} : { draftSeq }),
});

/** The committed writing fixtures predate 5.11 and carry a green write target; a pack game composes green 0 (5.13). */
function packGame(name: string): ViewDocLoose {
  const doc = parsed(name);
  const view = doc.view as LivePlayer;
  const you = view.you;
  return {
    ...doc,
    view: {
      ...view,
      you: {
        ...you,
        writeTarget: you.writeTarget === null ? null : { ...you.writeTarget, green: 0 },
        cardsLeft: you.cardsLeft === null ? null : { ...you.cardsLeft, green: 0 },
      },
    },
  };
}

const write = async (draft: DraftRuntime, fixture = "writing__player-writer") => {
  const v = await renderGame(<Write draft={draft} />, null);
  await v.push(packGame(fixture));
  return v;
};
const type = (v: View, name: string, text: string) =>
  act(async () => void fireEvent.change(v.getByLabelText(name), { target: { value: text } }));
const click = (v: View, name: string | RegExp) => act(async () => void fireEvent.click(v.getByRole("button", { name })));
const focus = (v: View, name: string) => act(async () => void fireEvent.focus(v.getByLabelText(name)));
const blur = (v: View, name: string) => act(async () => void fireEvent.blur(v.getByLabelText(name)));

// W1 (LLD 7 sections 7.2, 9.1, 9.3).
describe("Write", () => {
  test("W1 renders the red-only writer, the header Saved chip and the sticky Finish bar with Still to go, with no red-count heading or Others writing", async () => {
    const clock = manualDraft();
    const view = packGame("writing__player-writer").view as LivePlayer;
    expect(view.players.some((p) => p.id !== view.you.playerId && p.cardsLeft !== null), "fixture has other writers").toBe(true);
    const v = await write(clock.runtime);
    expect(v.container.querySelector('[data-screen="write"]')).not.toBeNull();
    expect(v.getByRole("heading", { name: "Write your cards" })).toBeDefined();
    expect(v.queryByRole("tablist")).toBeNull();
    expect(v.queryByRole("tab")).toBeNull();
    expect(v.queryByRole("tabpanel")).toBeNull();
    // #235: no red-count heading and no Others writing list or heading on Write.
    expect(v.queryByText(/Red cards \(/)).toBeNull();
    expect(v.queryByRole("heading", { name: /Red cards/ })).toBeNull();
    expect(v.queryByRole("heading", { name: "Others writing" })).toBeNull();
    expect(v.queryByRole("list", { name: "Others writing" })).toBeNull();
    expect(v.queryByText("Others writing")).toBeNull();
    expect(v.container.textContent).not.toContain("4 of 10 red");
    // Saved is the header chip and the screen's only status in WRITING.
    const saved = v.getByRole("status");
    expect(saved.hasAttribute("data-save")).toBe(true);
    expect(saved.textContent).toBe("Saved");
    // Standalone (no scene), the chip shares a row with the heading (#228: in the scene it is in the header bar).
    expect(saved.parentElement!.contains(v.getByRole("heading", { name: "Write your cards" }))).toBe(true);
    expect(v.getAllByRole("status")).toHaveLength(1);
    // One Still to go line (#228): the header subtitle, not the sticky confirm region.
    const region = v.container.querySelector<HTMLElement>("[data-confirm-region]")!;
    const bar = region.querySelector<HTMLElement>("[data-confirm-bar]")!;
    expect(region.className).toContain("sticky");
    expect(region.className).toContain("bottom-0");
    expect(bar).not.toBeNull();
    expect(region.contains(bar)).toBe(true);
    const finish = v.getByRole("button", { name: "Finish writing" });
    expect(bar.contains(finish)).toBe(true);
    const still = v.getAllByText(/^Still to go:/);
    expect(still).toHaveLength(1);
    expect(still[0]!.textContent).toBe("Still to go: 10 red");
    expect(still[0]!.hasAttribute("data-scene-subtitle")).toBe(true);
    expect(region.contains(still[0]!)).toBe(false);
    expect(await v.findByText('Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV".')).toBeDefined();
    expect(await v.findByText('Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".')).toBeDefined();
    expect(v.getByLabelText("Red card 1")).toBeDefined();
    expect(v.queryByLabelText(/^Green/)).toBeNull();
    expect(v.getByRole("button", { name: "Add a card" })).toBeDefined();
    expect(v.queryByRole("link", { name: "My seat" })).toBeNull();
  });

  test("SH9 in the table scene the Saved chip is in the header bar and the screen holds no status of its own", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null);
    await v.push(packGame("writing__player-writer"));
    const bar = v.container.querySelector("[data-scene-bar]")!;
    const chip = bar.querySelector("[data-save]")!;
    expect(chip.getAttribute("role")).toBe("status");
    expect(chip.textContent).toBe("Saved");
    expect(bar.querySelector("h1")!.textContent).toBe("Write your cards");
    expect(v.container.querySelector('[data-screen="write"] [data-save], [data-screen="write"] [role="status"]')).toBeNull();
    expect(v.container.querySelector('[data-screen="write"]')!.textContent).not.toContain("Still to go");
  });

  test("W1 typing updates the draft and status chip, hides the short unfocused counter, and shows it on focus against the 80-code-point limit", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "My first car");
    expect(v.queryByText(/Red cards \(/)).toBeNull();
    expect(v.queryByText("12 of 80 characters")).toBeNull();
    const input = v.getByLabelText("Red card 1") as HTMLInputElement;
    expect(input.hasAttribute("maxLength")).toBe(false);
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    const chip = v.getByRole("status");
    expect(chip.textContent).toBe("Not saved");
    await focus(v, "Red card 1");
    const count = v.getByText("12 of 80 characters");
    expect(input.getAttribute("aria-describedby")).toBe(count.id);
  });

  test("W1 the counter counts code points and astral text is not truncated at half the limit", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const astral = "😀".repeat(80);
    await type(v, "Red card 1", astral);
    const input = v.getByLabelText("Red card 1") as HTMLInputElement;
    expect(input.value).toBe(astral);
    expect(input.hasAttribute("maxLength")).toBe(false);
    const count = v.getByText("80 of 80 characters");
    expect(input.getAttribute("aria-describedby")).toBe(count.id);
  });

  test("V5 the per-row counter renders only on focus or from 70 of 80 code points, as the input's description and never as a live region", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const input = v.getByLabelText("Red card 1") as HTMLInputElement;
    const row = input.closest("li")!;
    const counter = () => within(row).queryByText(/^\d+ of 80 characters$/);
    expect(counter()).toBeNull();
    expect(input.hasAttribute("aria-describedby")).toBe(false);

    await focus(v, "Red card 1");
    expect(counter()?.textContent).toBe("0 of 80 characters");
    expect(input.getAttribute("aria-describedby")).toBe(counter()!.id);
    expect(counter()!.closest('[role="status"], [aria-live]')).toBeNull();
    expect(counter()!.querySelector("[aria-live], [role='status']")).toBeNull();
    expect(v.getAllByRole("status").map((el) => [el.hasAttribute("data-save"), el.textContent])).toEqual([[true, "Saved"]]);

    await blur(v, "Red card 1");
    expect(counter()).toBeNull();
    expect(input.hasAttribute("aria-describedby")).toBe(false);

    await type(v, "Red card 1", "x".repeat(69));
    expect(counter()).toBeNull();
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    await type(v, "Red card 1", "x".repeat(70));
    expect(counter()?.textContent).toBe("70 of 80 characters");
    expect(input.getAttribute("aria-describedby")).toBe(counter()!.id);
    expect(v.getAllByRole("status").map((el) => [el.hasAttribute("data-save"), el.textContent])).toEqual([[true, "Not saved"]]);
  });

  test("V5 removing a row reconciles the focused row's counter and description", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await click(v, "Add a card");
    await click(v, "Add a card");
    await click(v, "Add a card");
    await type(v, "Red card 1", "A");
    await type(v, "Red card 2", "B");
    await type(v, "Red card 3", "C");
    await type(v, "Red card 4", "D");
    const described = (name: string) => (v.getByLabelText(name) as HTMLInputElement).getAttribute("aria-describedby");
    // Removing a later row keeps the focused row's counter and description.
    await focus(v, "Red card 1");
    expect(described("Red card 1")).not.toBeNull();
    await click(v, "Remove red card 4");
    expect(v.getAllByText("1 of 80 characters")).toHaveLength(1);
    expect(described("Red card 1")).not.toBeNull();
    // Removing an earlier row shifts focus to the surviving row without losing its counter.
    await focus(v, "Red card 2");
    expect(described("Red card 2")).not.toBeNull();
    await click(v, "Remove red card 1");
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).value).toBe("B");
    expect((v.getByLabelText("Red card 2") as HTMLInputElement).value).toBe("C");
    expect(v.getAllByText("1 of 80 characters")).toHaveLength(1);
    expect(described("Red card 1")).not.toBeNull();
    expect(described("Red card 2")).toBeNull();
    // Removing the focused row clears its counter and description.
    await focus(v, "Red card 2");
    expect(described("Red card 2")).not.toBeNull();
    await click(v, "Remove red card 2");
    expect(v.queryByText(/^\d+ of 80 characters$/)).toBeNull();
    expect(v.getByLabelText("Red card 1").hasAttribute("aria-describedby")).toBe(false);
  });

  test("W1 the late-joiner banner appears only in PLAYING", async () => {
    const clock = manualDraft();
    const writer = await write(clock.runtime);
    expect(writer.queryByText(/You joined a game in progress/)).toBeNull();
    writer.unmount();
    const late = await write(clock.runtime, "submitting__player-late-joiner-writing");
    expect(late.getByText("You joined a game in progress. Write your cards, then you'll be dealt in next round")).toBeDefined();
  });

  test("W1 empty lists offer red examples only, loaded lazily", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    // The button rides the lazy Sheets chunk (entry budget, #228), so it appears once that resolves.
    await v.findByRole("button", { name: "Need ideas? Show examples" });
    await click(v, "Need ideas? Show examples");
    expect(await v.findByRole("list", { name: "Examples" })).toBeDefined();
    const buttons = v.getAllByRole("button", { name: /^Use example:/ });
    expect(buttons.length).toBe(3);
    for (const button of buttons) {
      const text = button.getAttribute("aria-label")!.replace("Use example: ", "");
      expect((RED_PROMPTS as readonly string[]).includes(text)).toBe(true);
    }
  });

  test("W1 the save state reads Not saved, Saving..., then Saved in the header chip", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "My first car");
    const chip = () => v.container.querySelector<HTMLElement>("[data-save]")!;
    expect(chip().textContent).toBe("Not saved");
    expect(chip().parentElement!.contains(v.getByRole("heading", { name: "Write your cards" }))).toBe(true);
    await act(async () => clock.advance(1500));
    expect(chip().textContent).toBe("Saving...");
    expect(v.sent()).toEqual([["saveDraft", { red: ["My first car"], green: [] }]]);
    await v.reply(ok("writing__player-writer", 1));
    expect(chip().textContent).toBe("Saved");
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

  test("W4 one red list has accessible row names, no tab UI or green field, and Finish is a real button", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.queryByRole("tablist")).toBeNull();
    expect(v.getAllByRole("textbox").map((el) => el.getAttribute("aria-label"))).toEqual(["Red card 1"]);
    expect(v.queryByText(/Red cards \(/)).toBeNull();
    expect(v.getByLabelText("Remove red card 1")).toBeDefined();
    const finish = v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement;
    expect(finish.tagName).toBe("BUTTON");
    expect(finish.disabled).toBe(true);
  });

  test("V4 rows show visible aria-hidden numbers 1..N with unchanged Red card n labels", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await click(v, "Add a card");
    await click(v, "Add a card");
    const rows = [...v.container.querySelectorAll("li")].filter((li) => li.querySelector("input"));
    expect(rows).toHaveLength(3);
    rows.forEach((row, index) => {
      const number = row.querySelector<HTMLElement>('[aria-hidden="true"]');
      expect(number?.textContent).toBe(String(index + 1));
      expect(number!.className).not.toContain("sr-only");
      const input = within(row).getByRole("textbox");
      expect(input.getAttribute("aria-label")).toBe(`Red card ${index + 1}`);
      expect(within(row).getByRole("button", { name: `Remove red card ${index + 1}` })).toBeDefined();
    });
    expect(v.getAllByRole("textbox").map((el) => el.getAttribute("aria-label"))).toEqual(["Red card 1", "Red card 2", "Red card 3"]);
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

  test("W5 a non-row rejection shows the top-level alert inside the sticky bar with no row flag", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "x".repeat(81));
    await act(async () => clock.advance(1500));
    await v.reply(rejection("CONTENT_REJECTED", "TOO_LONG"));
    const alerts = v.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toBe("That's too long. Trim it down.");
    expect(alerts[0]!.closest("[data-confirm-region]")).not.toBeNull();
    expect(v.getByLabelText("Red card 1").closest("li")!.querySelector('[role="alert"]')).toBeNull();
    expect((v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("W5 a green draft in the region is never rendered: no green field, row or count", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const doc = packGame("writing__player-writer");
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft: { red: [], green: ["Hidden green"] }, view: { ...(doc.view as LivePlayer), version: doc.view!.version + 1 } });
    expect(v.queryByLabelText(/^Green/)).toBeNull();
    expect(v.queryByDisplayValue("Hidden green")).toBeNull();
    expect(v.queryByText("Hidden green")).toBeNull();
    expect(v.container.textContent).not.toContain("Hidden green");
  });

  test("W6 a pre-pack game (green target above 0) is unsupported, with no green field, no Finish and no sticky bar", async () => {
    const clock = manualDraft();
    const v = await renderGame(<Write draft={clock.runtime} />, "writing__player-writer");
    expect(await v.findByText(/This game predates the card pack/)).toBeDefined(); // lazy copy (entry budget, #228)
    expect(v.getByText(/The host must end it/)).toBeDefined();
    expect(v.queryByRole("textbox")).toBeNull();
    expect(v.queryByRole("button", { name: "Finish writing" })).toBeNull();
    expect(v.queryByLabelText(/^Green/)).toBeNull();
    expect(v.queryByText(/^Red cards are nouns you write/)).toBeNull();
    expect(v.queryByText(/^Green cards are adjectives or adjective phrases from the pack/)).toBeNull();
    expect(v.container.querySelector("[data-confirm-region], [data-confirm-bar], [data-save]")).toBeNull();
    expect(v.getByRole("heading", { name: "Write your cards" })).toBeDefined();
    expect(v.queryByRole("link", { name: "My seat" })).toBeNull();
  });

  test("W1 Finish is enabled only on a clean 0/0 draft and sends finishWriting", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const finish = () => v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement;
    expect(finish().disabled).toBe(true);
    // W7: with cards still to write, there is no full-draft prompt.
    expect(v.queryByText(/^All your cards are written/)).toBeNull();

    const doc = packGame("writing__player-writer");
    const view = { ...(doc.view as LivePlayer), version: doc.view!.version + 1 };
    const draft = { red: Array.from({ length: 10 }, (_, i) => `Red ${i + 1}`), green: ["Green 1", "Green 2", "Green 3"] };
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft, view: { ...view, you: { ...view.you, cardsLeft: { red: 0, green: 0 } } } });
    // W7: a full draft while status is still writing says so, says saving is not finishing, and names Finish writing.
    const prompt = v.getByText(/^All your cards are written\./);
    expect(prompt).toBeDefined();
    expect(v.getByText(/Saving doesn't finish writing/)).toBeDefined();
    expect(v.getByText(/tap Finish writing when you're ready/)).toBeDefined();
    // A plain paragraph outside every live region, above Finish inside the sticky confirm region.
    expect(prompt.tagName).toBe("P");
    expect(prompt.closest('[role="status"], [aria-live]')).toBeNull();
    const region = v.container.querySelector<HTMLElement>("[data-confirm-region]")!;
    const bar = region.querySelector<HTMLElement>("[data-confirm-bar]")!;
    expect(region.contains(prompt)).toBe(true);
    expect(region.contains(finish())).toBe(true);
    expect(prompt.compareDocumentPosition(finish()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.contains(finish())).toBe(true);
    expect(v.getByText("Still to go: 0 red").hasAttribute("data-scene-subtitle")).toBe(true);
    expect(finish().disabled).toBe(false);
    await click(v, "Finish writing");
    expect(v.sent()).toEqual([["finishWriting", {}]]);
  });

  test("cross-step review: talk uses its own slot and does not cancel or replace a held finishWriting", async () => {
    const v = await renderGame(<GameBody gameId={G} />, null);
    const doc = packGame("writing__player-writer");
    const view = doc.view as LivePlayer;
    const draft = { red: Array.from({ length: 10 }, (_, i) => `Red ${i + 1}`), green: [] };
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft, view: { ...view, version: view.version + 1, you: { ...view.you, cardsLeft: { red: 0, green: 0 } } } } as ViewDocLoose);
    await click(v, "Finish writing");
    expect(v.sent()).toEqual([["finishWriting", {}]]);
    await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    for (let i = 0; i < 5; i++) {
      await act(() => v.f.advance(8_000));
      await act(async () => (v.f.calls.at(-1)!.fail(new CallError("functions/unavailable")), await v.f.advance(0)));
    }
    expect(v.game.commands.get().slots.lifecycle).toEqual({ type: "finishWriting", phase: "still_trying" });
    const picker = () => v.container.querySelector<HTMLElement>("[data-talk-picker]")!;
    // finishWriting's still_trying state stays on its own slot, not at the talk trigger.
    expect(picker().querySelector("[role='status']")).toBeNull();
    expect(within(picker()).queryByRole("button", { name: "Couldn't confirm. Tap to retry." })).toBeNull();
    const beforeTalk = v.f.calls.length;
    await act(async () => void fireEvent.click(v.container.querySelector("[data-talk-trigger]")!));
    await act(async () => void fireEvent.click(within(v.getByRole("dialog", { name: "Say something" })).getByRole("button", { name: "GG" })));
    expect(v.f.calls.length).toBe(beforeTalk + 1);
    expect(v.sent().at(-1)).toEqual(["setTableTalk", { emote: "GG" }]);
    expect(v.game.commands.get().slots.lifecycle).toEqual({ type: "finishWriting", phase: "still_trying" });
    expect(v.game.commands.get().slots.talk).toEqual({ type: "setTableTalk", phase: "pending" });
    expect(picker().querySelector("[role='status']")?.textContent).toBe("Sending...");
  });

  test("W7 the full-draft prompt follows Finish: a dirty local edit hides it until the draft is clean again", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const doc = packGame("writing__player-writer");
    const view = { ...(doc.view as LivePlayer), version: doc.view!.version + 1 };
    const draft = { red: Array.from({ length: 10 }, (_, i) => `Red ${i + 1}`), green: ["Green 1", "Green 2", "Green 3"] };
    await v.push({ ...doc, version: doc.version + 1, draftSeq: 1, draft, view: { ...view, you: { ...view.you, cardsLeft: { red: 0, green: 0 } } } });
    expect(v.queryByText(/^All your cards are written/)).not.toBeNull();
    // One card short locally but not yet saved: the server still says 0 left, so the prompt must not claim the draft is done.
    await type(v, "Red card 1", "");
    expect(v.queryByText(/^All your cards are written/)).toBeNull();
    // Back to the saved draft: clean again, and the prompt returns without a save.
    await type(v, "Red card 1", "Red 1");
    expect(v.queryByText(/^All your cards are written/)).not.toBeNull();
  });

  test("W7 the full-draft prompt is absent once the player is ready", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime, "writing__player-finished");
    expect(v.queryByText(/^All your cards are written/)).toBeNull();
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

// #129 W3: a WRITING pause is shown on Write: the reason and what happens next, and nothing when not paused.
describe("Write while paused (#129)", () => {
  test("W3 shows the reason line when pause is set and nothing when it is null", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.queryByText(/more player/)).toBeNull();
    const doc = packGame("writing__player-writer");
    const view = doc.view as LivePlayer;
    await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, paused: true, pause: { cause: "too_few_seated", needed: 1 } } } as ViewDocLoose);
    expect(v.getByText("Waiting for 1 more player")).toBeDefined();
    expect(v.getByText("You can keep writing. Play starts once enough players have joined and everyone has finished. The host can also end it.")).toBeDefined();
  });
});

// #132 W1, W3: per-player progress stays on Ready and the seats; Write no longer repeats an Others writing list (#235).
describe("Write does not repeat others writing (#132, #235)", () => {
  test("W1 renders no Others writing list or heading and no other writer's count or draft text", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    expect(v.queryByRole("list", { name: "Others writing" })).toBeNull();
    expect(v.queryByRole("heading", { name: "Others writing" })).toBeNull();
    expect(v.queryByText("Others writing")).toBeNull();
    expect(v.container.textContent).not.toMatch(/Name0:|Name3:|4 of 10 red|10 of 10 red/);
  });
  test("W1 a late joiner alone also renders no Others writing list", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime, "submitting__player-late-joiner-writing");
    expect(v.queryByRole("list", { name: "Others writing" })).toBeNull();
    expect(v.queryByText("Others writing")).toBeNull();
  });
  test("W3 a doc stored before rev 6 (no progress) still renders no Others writing list", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const old = raw("writing__player-writer") as { version: number; view: { version: number; you: Record<string, unknown>; players: Record<string, unknown>[] } };
    const doc = ViewDocLooseSchema.parse({
      ...old, version: old.version + 1,
      view: { ...old.view, version: old.view.version + 1, you: { ...old.view.you, writeTarget: { red: 10, green: 0 }, cardsLeft: { red: 6, green: 0 } }, players: old.view.players.map(({ progress: _p, ...rest }) => rest) },
    });
    await v.push(doc);
    expect(v.container.querySelector('[data-screen="write"]')).not.toBeNull();
    expect(v.queryByRole("list", { name: "Others writing" })).toBeNull();
    expect(v.queryByText(/red to go$/)).toBeNull();
    expect(v.container.textContent).not.toMatch(/Name0:|Name3:/);
  });
});

// Cross-step review 4868049283: a late joiner still writing in a PLAYING pause is never told to wait for themselves.
describe("Write for a late joiner in a PLAYING pause (#129)", () => {
  const pausedLate = (needed: number, other = false): ViewDocLoose => {
    const doc = packGame("submitting__player-late-joiner-writing");
    const view = doc.view as LivePlayer;
    const players = view.players.map((p) => (other && p.name === "Name4" ? { ...p, status: "writing" } : p));
    return { ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, paused: true, pause: { cause: "too_few_active", needed }, players } } as ViewDocLoose;
  };
  test("alone, the line says you; with another writer, only they are named", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime, "submitting__player-late-joiner-writing");
    await v.push(pausedLate(1));
    expect(v.getByText("Waiting for you to finish writing")).toBeDefined();
    expect(v.container.textContent).not.toContain("Waiting for Name5");
    expect(v.container.textContent).not.toContain("Name5 is still writing");
    v.unmount();
    const w = await write(clock.runtime, "submitting__player-late-joiner-writing");
    await w.push(pausedLate(1, true));
    expect(w.getByText("Waiting for Name4 to finish writing")).toBeDefined();
    expect(w.container.textContent).not.toMatch(/Waiting for [^.]*Name5/);
  });
});

// The primer (#150): static, always visible, above the red list, and reads nothing from the view.
describe("Writing primer (#150)", () => {
  const primer = (v: View) => v.container.querySelector<HTMLElement>('[data-part="writing-primer"]');
  test("P1 the heading, three ordered steps, three green-to-red chip pairs and the examples-only note render for a writer", async () => {
    const v = await write(manualDraft().runtime);
    const p = primer(v)!;
    expect(p).not.toBeNull();
    expect(within(p).getByRole("heading", { level: 2 }).textContent).toBe("How a round works");
    const ol = p.querySelector("ol");
    expect(ol).not.toBeNull();
    expect([...ol!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "The judge flips a green adjective.",
      "Everyone else plays the red noun that fits best.",
      "The judge picks a winner.",
    ]);
    const list = within(p).queryByRole("list", { name: "Examples of a green adjective and a red noun that could fit it" });
    expect(list).not.toBeNull();
    const rows = [...list!.children];
    expect(rows.map((row) => [...row.querySelectorAll("[data-kind]")].map((chip) => [chip.getAttribute("data-kind"), chip.textContent]))).toEqual([
      [["green", "GREEN Sticky"], ["red", "RED A melted popsicle"]],
      [["green", "GREEN Overrated"], ["red", "RED The Mona Lisa"]],
      [["green", "GREEN Dangerous"], ["red", "RED A slip 'n slide"]],
    ]);
    expect(p.textContent).toContain("Examples only. Your round's green cards come from the game.");
  });
  test("P2 the primer precedes the red list in DOM order", async () => {
    const v = await write(manualDraft().runtime);
    await v.findByText("How a round works");
    const input = v.container.querySelector("input, textarea")!;
    expect(primer(v)!.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("P2b the two muted explainer lines follow the primer and precede the list; the empty note shows only while no card is written", async () => {
    const v = await write(manualDraft().runtime);
    const redWhat = await v.findByText('Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV".');
    const greenWhat = v.getByText('Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".');
    const empty = v.getByText("No cards yet. Add one below.");
    expect(redWhat.tagName).toBe("P");
    expect(greenWhat.tagName).toBe("P");
    expect(redWhat.className).toContain("text-sm");
    expect(redWhat.className).toContain("text-muted");
    expect(greenWhat.className).toContain("text-sm");
    expect(greenWhat.className).toContain("text-muted");
    expect(empty.className).toContain("text-sm");
    expect(empty.className).toContain("text-muted");
    const input = v.container.querySelector("input, textarea")!;
    const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(primer(v)!.compareDocumentPosition(redWhat) & FOLLOWS).toBeTruthy();
    expect(redWhat.compareDocumentPosition(greenWhat) & FOLLOWS).toBeTruthy();
    expect(greenWhat.compareDocumentPosition(empty) & FOLLOWS).toBeTruthy();
    expect(empty.compareDocumentPosition(input) & FOLLOWS).toBeTruthy();
    await type(v, "Red card 1", "My card");
    expect(v.queryByText("No cards yet. Add one below.")).toBeNull();
    await type(v, "Red card 1", "");
    expect(v.getByText("No cards yet. Add one below.")).toBeDefined();
  });
  test("P3 the primer has no control or tab stop", async () => {
    const v = await write(manualDraft().runtime);
    expect(primer(v)!.querySelectorAll("button, a, input, textarea, select, [tabindex]").length).toBe(0);
  });
  test("P4 a PLAYING late joiner's live green and other text never reach the primer", async () => {
    const plain = await write(manualDraft().runtime, "submitting__player-late-joiner-writing");
    const base = primer(plain)!.textContent;
    plain.unmount();
    const doc = packGame("submitting__player-late-joiner-writing");
    const view = doc.view as LivePlayer;
    const live = { ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, round: { ...view.round!, green: { ...view.round!.green, text: "Zesty-live-green" } } } } as ViewDocLoose;
    const v = await write(manualDraft().runtime, "submitting__player-late-joiner-writing");
    await v.push(live);
    expect(primer(v)!.textContent).toBe(base);
    expect(primer(v)!.textContent).not.toContain("Zesty-live-green");
    expect(primer(v)!.textContent).not.toContain("the green card");
  });
});

// #160 W4: with the table beside it, Write still names its rows and counter, and only the viewer's own draft is on the page.
describe("Write beside the table (#160)", () => {
  test("W4 own draft text is the only draft text in the DOM, and the rows, counter and Finish keep their names", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    await type(v, "Red card 1", "My own sentinel draft");
    expect((v.getByLabelText("Red card 1") as HTMLInputElement).value).toBe("My own sentinel draft");
    expect(v.queryByText("21 of 80 characters")).toBeNull();
    await focus(v, "Red card 1");
    expect(v.getByText("21 of 80 characters")).toBeDefined();
    expect(v.getByRole("button", { name: "Finish writing" })).toBeDefined();
    expect(v.container.textContent).not.toContain("SECRET-HAND");
  });
});

// 10.6 V4: bookmarks on writing rows (LLD 8 section 7).
describe("Write bookmarks (V4, 10.6)", () => {
  test("V4 non-empty rows carry a 44 px bookmark that never edits the draft or Finish gating, while empty rows show none and edits update the control", async () => {
    const clock = manualDraft();
    const v = await write(clock.runtime);
    const input = v.getByLabelText("Red card 1") as HTMLInputElement;
    expect(v.queryByRole("button", { name: /^(Save|Saved):/ })).toBeNull();
    await type(v, "Red card 1", "   ");
    await act(flush);
    expect(v.queryByRole("button", { name: /^(Save|Saved):/ })).toBeNull();

    await type(v, "Red card 1", "My first car");
    const bookmark = await v.findByRole("button", { name: "Save: My first car" });
    expect(bookmark.getAttribute("aria-pressed")).toBe("false");
    expect(bookmark.className).toContain("size-11");

    await click(v, "Add a card");
    expect(v.getAllByRole("button", { name: /^(Save|Saved):/ })).toHaveLength(1);
    await type(v, "Red card 2", "   ");
    expect(v.getAllByRole("button", { name: /^(Save|Saved):/ })).toHaveLength(1);

    const finish = () => v.getByRole("button", { name: "Finish writing" }) as HTMLButtonElement;
    const before = finish().disabled;
    await act(async () => void fireEvent.click(bookmark));
    expect(input.value).toBe("My first car");
    expect(finish().disabled).toBe(before);
    expect(v.sent()).toEqual([]); // no command: bookmark never writes or finishes the draft
    expect(v.f.saveCalls).toHaveLength(1);
    expect(v.f.saveCalls[0]!.request).toEqual({ gameId: G, text: "My first car", saved: true });

    const saves = v.f.listens.filter((l) => l.path.includes("/saves/")).at(-1)!;
    expect(saves).toBeDefined();
    await act(async () => {
      saves.next(snap({ cards: ["my first car"] }));
      await flush();
    });
    expect(v.getByRole("button", { name: "Saved: My first car" }).getAttribute("aria-pressed")).toBe("true");

    await type(v, "Red card 1", "Another card");
    const edited = await v.findByRole("button", { name: "Save: Another card" });
    expect(edited.getAttribute("aria-pressed")).toBe("false");
    await type(v, "Red card 1", "");
    expect(v.queryByRole("button", { name: /^(Save|Saved): Another/ })).toBeNull();
  });
});
