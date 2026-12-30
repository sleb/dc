import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { coded, flush, missing, snap } from "../../test/fakes/fakeGameDeps";
import { G } from "../../test/fakes/fakeServices";
import { resetSessions } from "../session/sessionStore";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const savedListeners = (v: View) => v.f.listens.filter((l) => l.path.includes("/saves/"));
async function openSaves(v: View, count = 1) {
  for (let i = 0; i < 20 && savedListeners(v).filter((l) => !l.closed).length !== count; i++) await act(flush);
  return savedListeners(v).filter((l) => !l.closed);
}
const loadState = async () => {
  const mod = await import("./state").catch(() => null);
  expect(mod, "bookmarks/state module exists").not.toBeNull();
  return mod!;
};
const loadModel = async () => {
  const mod = await import("./model").catch(() => null);
  expect(mod, "bookmarks/model module exists").not.toBeNull();
  return mod!;
};
const loadBookmark = async () => {
  const mod = await import("./Bookmark").catch(() => null);
  expect(mod, "bookmarks/Bookmark module exists").not.toBeNull();
  return mod!.Bookmark;
};

describe("bookmarks/state (V2, 10.6)", () => {
  test("V2 savesPath and savedKeys match server cardsOf: arrays keep string entries only, other malformed bodies are empty", async () => {
    const { savesPath, savedKeys } = await loadModel();
    expect(savesPath(G, "uid-9")).toBe(`games/${G}/saves/uid-9`);
    expect([...savedKeys({ cards: ["The  DMV", " Pizza "] })].sort()).toEqual(["pizza", "the dmv"]);
    expect([...savedKeys({ cards: ["ok", 1, null, "Two"] })].sort()).toEqual(["ok", "two"]);
    for (const bad of [undefined, null, {}, { cards: "x" }, { cards: [1, null] }, [], "x"]) {
      expect([...savedKeys(bad)]).toEqual([]);
    }
  });

  test("V2 one shared listener on the seat app reads games/{gameId}/saves/{seatUid}; absent/malformed docs read empty; unmount closes it", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(
      <>
        <Bookmark text="Alpha" />
        <Bookmark text="Beta" />
      </>,
      "submitting__player-unsubmitted",
    );
    await v.findByRole("button", { name: "Save: Alpha" });
    const listeners = await openSaves(v);
    expect(listeners).toHaveLength(1);
    expect([listeners[0]!.appName, listeners[0]!.path]).toEqual([`game-${G}`, `games/${G}/saves/uid-1`]);

    const alpha = v.getByRole("button", { name: "Save: Alpha" });
    const beta = v.getByRole("button", { name: "Save: Beta" });
    await act(async () => {
      listeners[0]!.next(snap({ cards: ["  BETA  "] }));
      await flush();
    });
    expect(beta.getAttribute("aria-pressed")).toBe("true");
    expect(beta.getAttribute("aria-label")).toBe("Saved: Beta");
    expect(alpha.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      listeners[0]!.next(missing());
      await flush();
    });
    expect(v.getByRole("button", { name: "Save: Beta" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      listeners[0]!.next(snap({ cards: "not-a-list" }));
      await flush();
    });
    expect(v.getByRole("button", { name: "Save: Beta" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      listeners[0]!.next(snap({ cards: ["Alpha"] }));
      await flush();
    });
    expect(v.getByRole("button", { name: "Saved: Alpha" }).getAttribute("aria-pressed")).toBe("true");

    v.unmount();
    await act(flush);
    expect(listeners[0]!.closed).toBe(true);
  });

  test("V2 dispose closes the saves listener", async () => {
    const Bookmark = await loadBookmark();
    const v = await renderGame(<Bookmark text="Alpha" />, "submitting__player-unsubmitted");
    await v.findByRole("button", { name: "Save: Alpha" });
    const [listener] = await openSaves(v);
    expect(listener).toBeDefined();
    v.game.dispose();
    await act(flush);
    expect(listener!.closed).toBe(true);
  });

  test("V2 a seated host reads and saves on the default app under the host uid; spectator and unseated host mount neither listener nor control", async () => {
    const Bookmark = await loadBookmark();
    const host = await renderGame(<Bookmark text="Alpha" />, "lobby__host", { kind: "host" });
    const button = await host.findByRole("button", { name: "Save: Alpha" });
    const hostListeners = await openSaves(host);
    expect(hostListeners).toHaveLength(1);
    expect([hostListeners[0]!.appName, hostListeners[0]!.path]).toEqual(["[DEFAULT]", `games/${G}/saves/uid-1`]);
    await act(async () => void fireEvent.click(button));
    expect(host.f.saveCalls[0]!.appName).toBe("[DEFAULT]");
    expect(host.f.saveCalls[0]!.request).toEqual({ gameId: G, text: "Alpha", saved: true });
    host.unmount();
    await act(flush);
    expect(hostListeners[0]!.closed).toBe(true);

    const spectator = await renderGame(<Bookmark text="Alpha" />, "submitting__spectator", { kind: "spectator" });
    await act(async () => {
      await flush();
      await flush();
    });
    expect(savedListeners(spectator)).toHaveLength(0);
    expect(spectator.queryByRole("button", { name: /^(Save|Saved):/ })).toBeNull();
    spectator.unmount();

    const unseated = await renderGame(<Bookmark text="Alpha" />, "lobby__unseatedHost", { kind: "host" });
    await act(async () => {
      await flush();
      await flush();
    });
    expect(savedListeners(unseated)).toHaveLength(0);
    expect(unseated.queryByRole("button", { name: /^(Save|Saved):/ })).toBeNull();
    unseated.unmount();
  });

  test("V2 a listens error is not loaded/empty, retries with backoff, recovers on a snapshot, and unmount cancels a pending retry", async () => {
    const { useSavedCards } = await loadState();
    function Probe() {
      const { loaded, count } = useSavedCards();
      return <span data-probe>{`${loaded}:${count}`}</span>;
    }
    const v = await renderGame(<Probe />, "submitting__player-unsubmitted");
    const probe = () => v.container.querySelector("[data-probe]")!.textContent;
    expect(probe()).toBe("false:0");
    const first = await openSaves(v);
    expect(first).toHaveLength(1);
    await act(async () => {
      first[0]!.error(coded("unavailable"));
      await flush();
    });
    expect(probe()).toBe("false:0");
    expect(first[0]!.closed).toBe(true);
    await act(async () => {
      await v.f.advance(999);
      await flush();
    });
    expect(savedListeners(v)).toHaveLength(1);
    await act(async () => {
      await v.f.advance(1);
      await flush();
    });
    const retried = await openSaves(v);
    expect(retried).toHaveLength(1);
    expect(retried[0]).not.toBe(first[0]);
    await act(async () => {
      retried[0]!.next(snap({ cards: ["Alpha"] }));
      await flush();
    });
    expect(probe()).toBe("true:1");

    await act(async () => {
      retried[0]!.error(coded("unavailable"));
      await flush();
    });
    const count = savedListeners(v).length;
    v.unmount();
    await act(async () => {
      await v.f.advance(5000);
      await flush();
    });
    expect(savedListeners(v).length).toBe(count);
  });
});
