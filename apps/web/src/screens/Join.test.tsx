import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { fakeServices, resetUuids, G, joined, SECRET } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { CallError } from "../firebase/callable";
import { resetUi, uiStore } from "../lib/uiStore";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { Join } from "./Join";

beforeEach(() => (resetUi(), resetSessions(), resetUuids()));

type View = Awaited<ReturnType<typeof renderWith>>;
const open = (setup: (f: ReturnType<typeof fakeServices>) => void = () => {}) => {
  const fake = fakeServices();
  setup(fake);
  return renderWith(<Join gameId={G} />, { path: `/g/${G}`, fake });
};
const type = (v: View, label: string, value: string) => act(() => void fireEvent.change(v.getByLabelText(label), { target: { value } }));
// The join form comes first; the folded "Paste a link" form has its own button.
const button = (v: View) => v.container.querySelector("form button[type=submit]") as HTMLButtonElement;
const submit = async (v: View, name = "Ann") => {
  await type(v, "Your name", name);
  await act(async () => void fireEvent.click(button(v)));
  await v.settle();
};
const no = (reason: string, extra: object = {}) => ({ ok: false as const, reason, version: 0, sv: 1, ...extra });

// T12 (LLD 7 section 7.2): the invite screen.
describe("Join (invite)", () => {
  test("T12 a name field with a code point counter, no Watch, and the button names the player", async () => {
    const v = await open();
    expect(v.container.querySelector("[data-screen]")?.getAttribute("data-screen")).toBe("invite");
    expect(button(v).disabled).toBe(true);
    await type(v, "Your name", "Ann 🎉");
    expect(v.container.textContent).toContain("5 of 24 characters");
    expect(button(v).textContent).toBe("Join as Ann 🎉");
    await type(v, "Your name", "x".repeat(25));
    expect(button(v).disabled).toBe(true);
    expect(v.container.textContent).not.toMatch(/watch/i);
  });

  test("T12 it says how many are in, or that the game may not be taking players; a failed peek says nothing", async () => {
    const some = await open();
    expect(some.container.textContent).toContain("2 players so far");
    expect(some.fake.calls("lobbyInfo")).toEqual([["lobbyInfo", G]]);
    some.unmount();
    const full = await open((f) => (f.lobby = { ok: true, joinable: false, sv: 1 }));
    expect(full.container.textContent).toContain("may not be taking new players");
    full.unmount();
    const bad = await open((f) => (f.lobby = new CallError("functions/unavailable")));
    expect(bad.container.textContent).not.toContain("players");
  });

  test("T12 joining sends the trimmed name for this game, then offers the personal link", async () => {
    const v = await open();
    await submit(v, " Ann ");
    expect(v.fake.calls("join")).toEqual([["join", { gameId: G }, "Ann", "00000000-0000-4000-8000-000000000001"]]);
    expect(v.fake.calls("seated")).toEqual([["seated", G, "p_abcdefgh"]]);
    expect(uiStore.get().sheet).toEqual({ kind: "saveLink", gameId: G });
  });

  test("T12 while the join is in flight the button says Sending and is disabled", async () => {
    let release!: (r: typeof joined) => void;
    const v = await open((f) => void (f.join = new Promise((resolve) => (release = resolve))));
    await type(v, "Your name", "Ann");
    await act(async () => void fireEvent.click(button(v)));
    expect(button(v).textContent).toBe("Sending...");
    expect(button(v).disabled).toBe(true);
    release(joined);
    await v.settle();
  });

  test("T12 when storing the seat fails, the save sheet still gets the response's personal link", async () => {
    const v = await open((f) => void (f.services.join.putSeat = async () => Promise.reject(new Error("quota"))));
    await submit(v);
    expect(uiStore.get().sheet).toEqual({ kind: "saveLink", gameId: G, link: `https://dc.test/g/${G}#k=${SECRET}` });
  });

  test("T12 rejections show inline copy", async () => {
    for (const [reason, detail, text] of [
      ["NAME_TAKEN", undefined, "Someone here already has that name. Try another."],
      ["CONTENT_REJECTED", "PROFANITY", "This word isn't allowed in this game."],
      ["WRONG_PHASE", undefined, "That isn't available right now. The game has moved on."],
      ["ROOM_FULL", undefined, "This game is full."],
      ["NOT_FOUND", undefined, "We couldn't find that game. Check the code, or ask for the invite link. It may also be full."],
    ] as const) {
      const v = await open((f) => (f.join = no(reason, detail ? { detail } : {})));
      await submit(v);
      expect([reason, v.getByRole("alert").textContent]).toEqual([reason, text]);
      expect(v.getByRole("link", { name: "Back to home" })).toBeDefined();
      v.unmount();
    }
  });

  test("T12 a full game offers Home; a miss points at the personal link", async () => {
    const full = await open((f) => (f.join = no("ROOM_FULL")));
    await submit(full);
    expect(full.getByRole("link", { name: "Back to home" }).getAttribute("href")).toBe("/");
    full.unmount();
    const miss = await open((f) => (f.join = no("NOT_FOUND")));
    await submit(miss);
    expect(miss.container.textContent).toContain("Already joined? Open your personal link.");
  });

  test("T12 RATE_LIMITED counts down and locks the button", async () => {
    const v = await open((f) => (f.join = no("RATE_LIMITED", { retryAfterMs: 90_000 })));
    await submit(v);
    expect(v.getByRole("alert").textContent).toBe("Too many tries. Wait 90 seconds and try again.");
    expect(button(v).disabled).toBe(true);
  });

  test("T12 an unconfirmed join says so, and after a reload the name is back and the same key is sent", async () => {
    const first = await open((f) => (f.join = new CallError("functions/unavailable")));
    await submit(first);
    expect(first.getByRole("alert").textContent).toBe("Couldn't confirm. Tap to retry.");
    const key = first.fake.calls("join")[0]![3];
    first.unmount();
    const fake = fakeServices();
    fake.services.join.session = first.fake.session;
    const again = await renderWith(<Join gameId={G} />, { fake });
    expect((again.getByLabelText("Your name") as HTMLInputElement).value).toBe("Ann");
    await act(async () => void fireEvent.click(button(again)));
    await again.settle();
    expect(fake.calls("join")[0]![3]).toBe(key);
  });

  test("T12 an outdated client is blocked", async () => {
    const v = await open((f) => (f.join = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" })));
    await submit(v);
    expect(sessionStore.get().blocked).toBe("outdated");
  });

  test("invite stays on the kit primitives, not the pixel start-screen look (#259)", async () => {
    const v = await open();
    expect(v.getByLabelText("Your name").className).toContain("rounded-lg");
    expect(v.getByLabelText("Your name").className).not.toContain("border-card-edge");
    expect(button(v).className).toContain("rounded-lg");
    expect(button(v).className).not.toContain("border-card-edge");
  });
});
