import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { G } from "../../test/fakes/fakeServices";
import { CallError } from "../firebase/callable";
import { resetSessions, sessionStore } from "../session/sessionStore";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const savesListener = (v: View) => v.f.listens.filter((l) => l.path.includes("/saves/")).at(-1);
const loadBookmark = async () => {
  const mod = await import("./Bookmark").catch(() => null);
  expect(mod, "bookmarks/Bookmark module exists").not.toBeNull();
  return mod!.Bookmark;
};

const classes = (el: Element) => new Set((el.getAttribute("class") ?? "").split(/\s+/));
const is44 = (el: Element) => {
  const tokens = classes(el);
  return tokens.has("size-11") || (tokens.has("min-h-11") && tokens.has("min-w-11"));
};
/** A bookmark is its own native toggle (V1): button, aria-pressed, 44x44, never a card-selection radio. */
const isBookmarkToggle = (el: Element): boolean =>
  el.tagName === "BUTTON" &&
  el.getAttribute("type") === "button" &&
  el.getAttribute("role") === null &&
  (el.getAttribute("aria-pressed") === "true" || el.getAttribute("aria-pressed") === "false") &&
  is44(el);

describe("bookmarks/Bookmark (V1, V3, 10.6)", () => {
  test("V1 is a separate 44x44 native toggle with aria-pressed; empty and whitespace text render no active control", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(
      <>
        <Bookmark text="The DMV" />
        <Bookmark text="" />
        <Bookmark text="   " />
      </>,
      "submitting__player-unsubmitted",
    );
    const button = await v.findByRole("button", { name: "Save: The DMV" });
    expect(isBookmarkToggle(button), "bookmark is a native 44 px aria-pressed button").toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(v.getAllByRole("button")).toHaveLength(1);
    expect(button.tabIndex).not.toBe(-1);
    // Native buttons handle Enter and Space; the control never intercepts them (TT3).
    for (const key of [" ", "Enter"]) expect(fireEvent.keyDown(button, { key })).toBe(true);

    // Planted wrong-role and wrong-size controls fail the same predicate for the stated reason.
    const wrongRole = document.createElement("button");
    wrongRole.setAttribute("type", "button");
    wrongRole.setAttribute("role", "radio");
    wrongRole.setAttribute("aria-pressed", "false");
    wrongRole.className = "size-11";
    expect(isBookmarkToggle(wrongRole), "planted radio role").toBe(false);
    const wrongElement = document.createElement("div");
    wrongElement.setAttribute("role", "button");
    wrongElement.setAttribute("aria-pressed", "false");
    wrongElement.className = "size-11";
    expect(isBookmarkToggle(wrongElement), "planted non-button").toBe(false);
    const small = document.createElement("button");
    small.setAttribute("type", "button");
    small.setAttribute("aria-pressed", "false");
    small.className = "size-10";
    expect(isBookmarkToggle(small), "planted wrong 44 px size").toBe(false);
  });

  test("V3 pressing sends saveCard on the session app; a pending save disables only that control and never flips optimistically; the listener is authoritative", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(
      <>
        <Bookmark text="Alpha" />
        <Bookmark text="Beta" />
      </>,
      "submitting__player-unsubmitted",
    );
    const alpha = await v.findByRole("button", { name: "Save: Alpha" });
    const beta = v.getByRole("button", { name: "Save: Beta" });
    await act(async () => void fireEvent.click(alpha));
    expect((alpha as HTMLButtonElement).disabled).toBe(true);
    expect((beta as HTMLButtonElement).disabled).toBe(false);
    expect(v.f.saveCalls).toHaveLength(1);
    expect(v.f.saveCalls[0]!.appName).toBe(`game-${G}`);
    expect(v.f.saveCalls[0]!.request).toEqual({ gameId: G, text: "Alpha", saved: true });
    expect(alpha.getAttribute("aria-pressed")).toBe("false");

    const sequence: boolean[] = [alpha.getAttribute("aria-pressed") === "true"];
    await act(async () => {
      v.f.saveCalls[0]!.reply({ ok: true, sv: 1 });
      await flush();
    });
    sequence.push(alpha.getAttribute("aria-pressed") === "true");
    expect((alpha as HTMLButtonElement).disabled).toBe(false);
    // The ok reply alone never flips the toggle; a planted optimistic flip would be [false, true].
    expect(sequence).toEqual([false, false]);
    expect([false, true]).not.toEqual(sequence);

    const listener = savesListener(v);
    expect(listener).toBeDefined();
    await act(async () => {
      listener!.next(snap({ cards: ["  alpha  "] }));
      await flush();
    });
    sequence.push(alpha.getAttribute("aria-pressed") === "true");
    expect(sequence).toEqual([false, false, true]);
    expect(alpha.getAttribute("aria-label")).toBe("Saved: Alpha");
    expect(beta.getAttribute("aria-pressed")).toBe("false");
  });

  test("V3 a rejection shows copy, clears pending and never falsely presses; a rate limit names seconds", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    const button = await v.findByRole("button", { name: "Save: Alpha" });
    await act(async () => void fireEvent.click(button));
    await act(async () => {
      v.f.saveCalls[0]!.reply({ ok: false, reason: "CONTENT_REJECTED", detail: "PROFANITY", version: 0, sv: 1 });
      await flush();
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Save: Alpha");
    expect(v.getByRole("alert").textContent).toBe("This word isn't allowed in this game.");

    // A new press clears the error and the rate-limit copy names the wait.
    await act(async () => void fireEvent.click(button));
    expect(v.queryByRole("alert")).toBeNull();
    await act(async () => {
      v.f.saveCalls[1]!.reply({ ok: false, reason: "RATE_LIMITED", retryAfterMs: 5000, version: 0, sv: 1 });
      await flush();
    });
    expect(v.getByRole("alert").textContent).toBe("Too many tries. Wait 5 seconds and try again.");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  test("V3 CLIENT_OUTDATED blocks the app and other failures show copy without a false pressed state", async () => {
    const Bookmark = await loadBookmark();
    const outdated = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    const outdatedButton = await outdated.findByRole("button", { name: "Save: Alpha" });
    await act(async () => void fireEvent.click(outdatedButton));
    await act(async () => {
      outdated.f.saveCalls[0]!.fail(new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }));
      await flush();
    });
    expect(sessionStore.get().blocked).toBe("outdated");
    expect(outdatedButton.getAttribute("aria-pressed")).toBe("false");
    outdated.unmount();
    resetSessions();

    const broken = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    const brokenButton = await broken.findByRole("button", { name: "Save: Alpha" });
    await act(async () => void fireEvent.click(brokenButton));
    await act(async () => {
      broken.f.saveCalls[0]!.fail(new CallError("functions/unavailable"));
      await flush();
    });
    expect((brokenButton as HTMLButtonElement).disabled).toBe(false);
    expect(brokenButton.getAttribute("aria-pressed")).toBe("false");
    expect(broken.getByRole("alert").textContent).toBe("Couldn't save that card. Try again.");
  });

  test("lazyCopy owns the bookmark and leave-warning copy; en.ts does not", async () => {
    const { LAZY_COPY } = await import("../i18n/lazyCopy");
    const { en } = await import("../i18n/en");
    const copy = LAZY_COPY as Record<string, string>;
    expect(copy["bookmark.save"]).toBe("Save: {text}");
    expect(copy["bookmark.saved"]).toBe("Saved: {text}");
    expect(copy["bookmark.failed"]).toBe("Couldn't save that card. Try again.");
    expect(copy["bookmark.contentProfanity"]).toBe("This word isn't allowed in this game.");
    expect(copy["bookmark.rateLimited"]).toBe("Too many tries. Wait {seconds} seconds and try again.");
    expect(copy["me.leaveSaved"]).toBe("Cards you saved haven't been kept yet. Leaving gives them up.");
    for (const key of ["bookmark.save", "bookmark.saved", "bookmark.failed", "me.leaveSaved"]) {
      expect(key in en, `${key} in entry copy`).toBe(false);
    }
  });
});
