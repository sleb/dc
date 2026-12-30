import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, within } from "@testing-library/react";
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
    // Scoped to this render: bun:test preload shares document.body across files, so an unscoped count could see another file's DOM.
    expect(within(v.container).getAllByRole("button")).toHaveLength(1);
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
    act(() => alpha.focus());
    expect(document.activeElement).toBe(alpha);
    await act(async () => void fireEvent.click(alpha));
    expect(alpha.hasAttribute("disabled")).toBe(false);
    expect(alpha.getAttribute("aria-disabled")).toBe("true");
    expect(beta.getAttribute("aria-disabled")).toBe("false");
    expect(document.activeElement).toBe(alpha);
    expect(v.f.saveCalls).toHaveLength(1);
    expect(v.f.saveCalls[0]!.appName).toBe(`game-${G}`);
    expect(v.f.saveCalls[0]!.request).toEqual({ gameId: G, text: "Alpha", saved: true });
    expect(alpha.getAttribute("aria-pressed")).toBe("false");
    // A second activation while pending is ignored and sends no duplicate saveCard.
    await act(async () => void fireEvent.click(alpha));
    expect(v.f.saveCalls).toHaveLength(1);
    expect(document.activeElement).toBe(alpha);

    const sequence: boolean[] = [alpha.getAttribute("aria-pressed") === "true"];
    await act(async () => {
      v.f.saveCalls[0]!.reply({ ok: true, sv: 1 });
      await flush();
    });
    sequence.push(alpha.getAttribute("aria-pressed") === "true");
    expect(alpha.getAttribute("aria-disabled")).toBe("false");
    expect(document.activeElement).toBe(alpha);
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
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("false");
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
    expect(brokenButton.hasAttribute("disabled")).toBe(false);
    expect(brokenButton.getAttribute("aria-disabled")).toBe("false");
    expect(brokenButton.getAttribute("aria-pressed")).toBe("false");
    expect(broken.getByRole("alert").textContent).toBe("Couldn't save that card. Try again.");
  });

  test("unauthenticated refreshes tokens once and retries the same saveCard; the second failure probes App Check and the seat", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    const button = await v.findByRole("button", { name: "Save: Alpha" });
    act(() => button.focus());
    await act(async () => void fireEvent.click(button));
    await act(async () => {
      v.f.saveCalls[0]!.fail(new CallError("functions/unauthenticated"));
      await flush();
    });
    expect(v.f.tokenRefreshes).toBe(1);
    expect(v.f.saveCalls).toHaveLength(2);
    expect(v.f.saveCalls[1]!.appName).toBe(`game-${G}`);
    expect(v.f.saveCalls[1]!.request).toEqual(v.f.saveCalls[0]!.request);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(button);
    await act(async () => {
      v.f.saveCalls[1]!.reply({ ok: true, sv: 1 });
      await flush();
    });
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(button.getAttribute("aria-pressed")).toBe("false");

    const still = await renderGame(<Bookmark text="Beta" />, "submitting__player-unsubmitted");
    const stillButton = await still.findByRole("button", { name: "Save: Beta" });
    still.f.refreshes = 0;
    await act(async () => void fireEvent.click(stillButton));
    await act(async () => {
      still.f.saveCalls[0]!.fail(new CallError("functions/unauthenticated"));
      await flush();
    });
    await act(async () => {
      still.f.saveCalls[1]!.fail(new CallError("functions/unauthenticated"));
      await flush();
    });
    expect([still.f.tokenRefreshes, still.f.appCheckProbes, still.f.saveCalls.length]).toEqual([1, 1, 2]);
    expect(still.f.refreshes).toBe(1); // seat probed once after passing App Check
    expect(sessionStore.get().sessions[G]?.status).toBe("live");
    expect(stillButton.getAttribute("aria-disabled")).toBe("false");
    expect(stillButton.getAttribute("aria-pressed")).toBe("false");
    expect(still.getByRole("alert").textContent).toBe("Please sign in again.");
  });

  test("persistent unauthenticated with App Check failing blocks the app and skips the seat probe", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    v.f.appCheckError = new Error("blocked");
    v.f.refreshes = 0;
    const button = await v.findByRole("button", { name: "Save: Alpha" });
    await act(async () => void fireEvent.click(button));
    await act(async () => {
      v.f.saveCalls[0]!.fail(new CallError("functions/unauthenticated"));
      await flush();
    });
    await act(async () => {
      v.f.saveCalls[1]!.fail(new CallError("functions/unauthenticated"));
      await flush();
    });
    expect(sessionStore.get().blocked).toBe("appcheck");
    expect([v.f.tokenRefreshes, v.f.appCheckProbes, v.f.refreshes, v.f.saveCalls.length]).toEqual([1, 1, 0, 2]);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-disabled")).toBe("false");
  });

  test("seat NOT_AUTHORIZED seat_revoked goes straight to NeedsLink without probing; no detail probes; host never probes", async () => {
    const Bookmark = await loadBookmark();
    const revoked = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    revoked.f.refreshes = 0;
    const revokedButton = await revoked.findByRole("button", { name: "Save: Alpha" });
    await act(async () => void fireEvent.click(revokedButton));
    await act(async () => {
      revoked.f.saveCalls[0]!.reply({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0, sv: 1 });
      await flush();
    });
    expect(sessionStore.get().sessions[G]).toMatchObject({ status: "needsLink", reason: "revoked" });
    expect(revoked.f.refreshes).toBe(0);
    expect(revokedButton.getAttribute("aria-pressed")).toBe("false");
    revoked.unmount();
    resetSessions();

    const probed = await renderGame(<Bookmark text="Beta" />, "submitting__player-unsubmitted");
    probed.f.refreshError = Object.assign(new Error("expired"), { code: "auth/user-token-expired" });
    probed.f.refreshes = 0;
    const probedButton = await probed.findByRole("button", { name: "Save: Beta" });
    await act(async () => void fireEvent.click(probedButton));
    await act(async () => {
      probed.f.saveCalls[0]!.reply({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: 1 });
      await flush();
    });
    expect(probed.f.refreshes).toBe(1);
    expect(sessionStore.get().sessions[G]).toMatchObject({ status: "needsLink", reason: "revoked" });
    probed.unmount();
    resetSessions();

    const host = await renderGame(<Bookmark text="Gamma" />, "lobby__host", { kind: "host" });
    const hostButton = await host.findByRole("button", { name: "Save: Gamma" });
    await act(async () => void fireEvent.click(hostButton));
    await act(async () => {
      host.f.saveCalls[0]!.reply({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0, sv: 1 });
      await flush();
    });
    expect(host.f.refreshes).toBe(0);
    expect(sessionStore.get().sessions[G]).toMatchObject({ status: "live", kind: "host" });
    expect(hostButton.getAttribute("aria-pressed")).toBe("false");
    expect(host.getByRole("alert").textContent).toBe("You can't save cards in this game.");
    host.unmount();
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
