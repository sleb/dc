import { beforeEach, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { fakeServices, G, SECRET } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { openSheet, resetUi, uiStore } from "../lib/uiStore";
import { GameSheets } from "./Sheets";

beforeEach(resetUi);
const click = (el: Element) => act(async () => void fireEvent.click(el));
const shown = (button: HTMLElement) => [...button.querySelectorAll("span")].find((label) => !label.className.includes("invisible"))?.textContent;

// T6: the share sheet after a create (LLD 7 section 7.4).
test("T6 share: room code, invite link on this origin, copy, and the system share when there is one", async () => {
  const fake = fakeServices();
  const shared: unknown[] = [];
  fake.services.share = async (d) => void shared.push(d);
  const v = await renderWith(<GameSheets gameId={G} />, { fake });
  expect(v.queryByRole("dialog")).toBeNull();
  await act(async () => openSheet({ kind: "share", gameId: G, roomCode: "BCDF" }));
  expect(v.getByRole("dialog").textContent).toContain("BCDF");
  expect(v.getByRole("dialog").textContent).toContain(`https://dc.test/g/${G}`);
  await click(v.getByRole("button", { name: "Copy invite link" }));
  await click(v.getByRole("button", { name: "Copy room code" }));
  expect(fake.calls("copy")).toEqual([["copy", `https://dc.test/g/${G}`], ["copy", "BCDF"]]);
  await click(v.getByRole("button", { name: "Share invite" }));
  expect(shared).toEqual([{ url: `https://dc.test/g/${G}` }]);
  await click(v.getByRole("button", { name: "Open the lobby" }));
  expect(uiStore.get().sheet).toBeNull();
});

test("T6 without navigator.share there is no share button; a sheet of another game stays closed", async () => {
  const v = await renderWith(<GameSheets gameId={G} />);
  await act(async () => openSheet({ kind: "share", gameId: "other", roomCode: "BCDF" }));
  expect(v.queryByRole("dialog")).toBeNull();
  await act(async () => openSheet({ kind: "share", gameId: G, roomCode: "BCDF" }));
  expect(v.queryByRole("button", { name: "Share invite" })).toBeNull();
});

// T12 (LLD 7 section 6.1): the one-time "Save your personal link" sheet after a join.
test("T12 save your link: copies the link built from the stored secret, and Continue closes it", async () => {
  const fake = fakeServices();
  fake.seats.set(G, { secret: SECRET, playerId: "p_abcdefgh" });
  const v = await renderWith(<GameSheets gameId={G} />, { fake });
  await act(async () => openSheet({ kind: "saveLink", gameId: G }));
  await v.settle();
  expect(v.getByRole("heading").textContent).toBe("Save your personal link");
  await click(v.getByRole("button", { name: "Copy personal link" }));
  expect(fake.calls("copy")).toEqual([["copy", `https://dc.test/g/${G}#k=${SECRET}`]]);
  expect(v.getByRole("dialog").textContent).not.toContain(SECRET);
  await click(v.getByRole("button", { name: "Continue" }));
  expect(uiStore.get().sheet).toBeNull();
});

test("T12 with no stored secret the save-link sheet does not open", async () => {
  const v = await renderWith(<GameSheets gameId={G} />);
  await act(async () => openSheet({ kind: "saveLink", gameId: G }));
  await v.settle();
  expect(v.queryByRole("dialog")).toBeNull();
});

test("T12 when storing the seat failed, the join response's link opens the save sheet", async () => {
  const fake = fakeServices();
  const v = await renderWith(<GameSheets gameId={G} />, { fake });
  await act(async () => openSheet({ kind: "saveLink", gameId: G, link: `https://dc.test/g/${G}#k=${SECRET}` }));
  await v.settle();
  expect(v.getByRole("heading").textContent).toBe("Save your personal link");
  await click(v.getByRole("button", { name: "Copy personal link" }));
  expect(fake.calls("copy")).toEqual([["copy", `https://dc.test/g/${G}#k=${SECRET}`]]);
});

// C5 (LLD 7 section 9.2): both share-sheet copy controls flip and announce in the dialog's region; a repeat still changes it.
test("C5 share: the room code and invite link each flip to Copied and announce once", async () => {
  const fake = fakeServices();
  const v = await renderWith(<GameSheets gameId={G} />, { fake });
  await act(async () => openSheet({ kind: "share", gameId: G, roomCode: "BCDF" }));
  const dialog = v.getByRole("dialog");
  const region = () => dialog.querySelector<HTMLElement>('[aria-live="polite"].sr-only');
  const link = v.getByRole("button", { name: "Copy invite link" });
  await click(link);
  await v.settle();
  expect(shown(link)).toBe("Copied");
  expect(region()?.textContent).toBe("Copied");
  expect(shown(v.getByRole("button", { name: "Copy room code" }))).toBe("Copy room code");
  // A repeat must still change the DOM. Observe the region rather than sampling its intermediate empty frame, which races
  // the announcer's 0 ms clear-then-set tick.
  const seen: MutationRecord[] = [];
  const observer = new MutationObserver((records) => seen.push(...records));
  observer.observe(region()!, { childList: true, characterData: true, subtree: true });
  await click(v.getByRole("button", { name: "Copy room code" }));
  await v.settle();
  seen.push(...observer.takeRecords());
  observer.disconnect();
  expect(seen.length).toBeGreaterThan(0);
  expect(shown(v.getByRole("button", { name: "Copy room code" }))).toBe("Copied");
  expect(region()?.textContent).toBe("Copied");
});

// C6: the save-link sheet flips and announces once; the personal link itself stays hidden.
test("C6 save your link: the copy control flips and announces once, and the secret stays hidden", async () => {
  const fake = fakeServices();
  fake.seats.set(G, { secret: SECRET, playerId: "p_abcdefgh" });
  const v = await renderWith(<GameSheets gameId={G} />, { fake });
  await act(async () => openSheet({ kind: "saveLink", gameId: G }));
  await v.settle();
  const dialog = v.getByRole("dialog");
  const button = v.getByRole("button", { name: "Copy personal link" });
  await click(button);
  await v.settle();
  expect(shown(button)).toBe("Copied");
  expect(dialog.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe("Copied");
  expect(v.getByRole("dialog").textContent).not.toContain(SECRET);
});
