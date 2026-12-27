import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, within } from "@testing-library/react";
import { fakeServices, resetUuids, G, gamesPage } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { CallError } from "../firebase/callable";
import { resetUi, uiStore } from "../lib/uiStore";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { HostHome } from "./HostHome";

beforeEach(() => (resetUi(), resetUuids(), resetSessions()));
const screen = (c: HTMLElement) => c.querySelector("[data-screen]")?.getAttribute("data-screen");
const type = (el: Element, value: string) => act(() => void fireEvent.change(el, { target: { value } }));
type View = Awaited<ReturnType<typeof renderWith>>;
const gameLinks = (v: View) => v.getAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/g/"));
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const press = async (v: View, name: string | RegExp) => {
  await act(async () => void fireEvent.click(v.getByRole("button", { name })));
  await v.settle();
};
const signedIn = (setup?: (f: ReturnType<typeof fakeServices>) => void) => {
  const fake = fakeServices();
  fake.user = { uid: `h-${Math.random()}`, email: "host@example.test" };
  setup?.(fake);
  return renderWith(<HostHome />, { path: "/host", fake });
};
const signedOut = () => {
  const fake = fakeServices();
  fake.user = null;
  return renderWith(<HostHome />, { path: "/host", fake });
};

describe("HostHome: signed out (T5)", () => {
  test("a skeleton while Auth restores", async () => {
    const v = await renderWith(<HostHome />);
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    expect(v.queryByLabelText("Email")).toBeNull();
  });

  test("send a link: the email is kept for this device, the sent state counts down, and a different email goes back", async () => {
    const v = await signedOut();
    await type(v.getByLabelText("Email"), " host@example.test ");
    await press(v, "Send sign-in link");
    expect(v.fake.calls("sendLink")).toEqual([["sendLink", "host@example.test"]]);
    expect(v.fake.local.get("dc.hostEmail")).toBe("host@example.test");
    expect(v.getByRole("heading").textContent).toBe("Check your email");
    expect((v.getByRole("button", { name: "Resend in 60s" }) as HTMLButtonElement).disabled).toBe(true);
    await press(v, "Use a different email");
    expect(v.getByLabelText("Email")).toBeDefined();
    await press(v, "Send sign-in link");
    expect(v.fake.calls("sendLink")).toHaveLength(1); // still cooling down
    expect(v.getByRole("alert").textContent).toContain("60");
  });

  test("a send that fails shows its copy and stays on the form", async () => {
    const v = await signedOut();
    v.fake.sendLinkError = Object.assign(new Error("x"), { code: "auth/too-many-requests" });
    await type(v.getByLabelText("Email"), "host@example.test");
    await press(v, "Send sign-in link");
    expect(v.getByRole("alert").textContent).toContain("Too many");
    expect(v.getByLabelText("Email")).toBeDefined();
  });

  test("paste a sign-in link: signs in with that link and the email", async () => {
    const v = await signedOut();
    await press(v, "Paste a sign-in link");
    await type(v.getByLabelText("Email"), "host@example.test");
    await type(v.getByLabelText("Sign-in link"), " https://dc.test/host/finish?oobCode=z ");
    await press(v, "Sign in");
    expect(v.fake.calls("signIn")).toEqual([["signIn", "host@example.test", "https://dc.test/host/finish?oobCode=z"]]);
  });

  test("host sign-in re-resolves the open game sessions without a reload", async () => {
    const v = await signedOut();
    await press(v, "Paste a sign-in link");
    await type(v.getByLabelText("Email"), "host@example.test");
    await type(v.getByLabelText("Sign-in link"), "https://dc.test/host/finish?oobCode=z");
    await press(v, "Sign in");
    expect(v.fake.calls("restartSessions")).toHaveLength(1);
  });

  test("paste: something that is no sign-in link is refused without a call", async () => {
    const v = await signedOut();
    v.fake.signInLink = false;
    await press(v, "Paste a sign-in link");
    await type(v.getByLabelText("Email"), "host@example.test");
    await type(v.getByLabelText("Sign-in link"), "nonsense");
    await press(v, "Sign in");
    expect(v.fake.calls("signIn")).toEqual([]);
    expect(v.getByRole("alert").textContent).toContain("sign-in link");
  });
});

describe("HostHome: signed in (T5, T6)", () => {
  test("profile once, then the games, with room code, phase and player count linking to each game", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{ playerCount: 3 }])));
    expect(v.fake.calls("profile")).toHaveLength(1);
    expect(v.fake.calls("games")).toHaveLength(1);
    const link = v.getByRole("link", { name: /BCDF/ });
    expect(link.getAttribute("href")).toBe(`/g/${G}`);
    expect(link.textContent).toContain("3 players");
    expect(link.textContent).toContain("In the lobby");
  });

  test("loading, empty and error states of the list", async () => {
    const loading = await signedIn((f) => void (f.games = new Promise<never>(() => {})));
    expect(loading.container.querySelector("[aria-busy]")).not.toBeNull();
    loading.unmount();
    const empty = await signedIn();
    expect(empty.container.textContent).toContain("No games yet");
    empty.unmount();
    const bad = await signedIn((f) => (f.games = new CallError("functions/unavailable")));
    expect(bad.getByRole("alert").textContent).toContain("Couldn't load your games");
    bad.fake.games = gamesPage([{}]);
    await press(bad, "Retry");
    expect(bad.getByRole("link", { name: /BCDF/ })).toBeDefined();
  });

  test("a further page is asked for with the cursor and appended; an unknown phase still renders", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{ roomCode: null, phase: "SOMETHING_NEW" }], { createdAt: 5, gameId: G })));
    v.fake.games = gamesPage([{ gameId: "BbCdEfGhIjKlMnOpQrSt", roomCode: "GHJK" }]);
    await press(v, "Show more");
    expect(v.fake.calls("games")[1]).toEqual(["games", { createdAt: 5, gameId: G }]);
    expect(v.getAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/g/"))).toHaveLength(2);
    expect(v.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("create: the target, the profanity filter and the pack are offered, and no sign-out", async () => {
    const v = await signedIn();
    expect(v.getByLabelText("Your name")).toBeDefined();
    expect(v.getByLabelText("Score target")).toBeDefined();
    expect(v.getByRole("checkbox", { name: "Profanity filter" })).toBeDefined();
    expect(v.getAllByRole("checkbox")).toHaveLength(1);
    expect(v.container.textContent).not.toMatch(/variant|spectat|sign out/i);
    expect((v.getByRole("button", { name: "Create game" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("create: Family is checked by default in one named radiogroup, and the profanity filter leaves it the only choice", async () => {
    const v = await signedIn();
    expect(v.queryByRole("group", { name: "Content pack" })).toBeNull(); // one name, not fieldset + radiogroup
    const group = v.getByRole("radiogroup", { name: "Content pack" });
    const family = within(group).getByRole("radio", { name: "Family" }) as HTMLInputElement;
    const adult = within(group).getByRole("radio", { name: "Adult" }) as HTMLInputElement;
    expect(family.checked).toBe(true);
    expect(adult.checked).toBe(false);
    expect(adult.disabled).toBe(true);
    expect(family.disabled).toBe(false);
    expect(family.tabIndex).toBe(0);
    expect(v.getByText("The adult pack needs the profanity filter off.")).toBeDefined();
    expect(v.getByText("The pack supplies the green cards; you write the red ones. The pack is fixed when the game starts.")).toBeDefined();
    // The disabled Adult reason and the help line describe the group, so AT hears them when it enters it.
    expect(group.getAttribute("aria-describedby")).toBe("pack-reason pack-help");
    expect(v.container.querySelector("#pack-reason")?.textContent).toBe("The adult pack needs the profanity filter off.");
    expect(v.container.querySelector("#pack-help")?.textContent).toContain("The pack supplies the green cards");
    // Each radio row is a 44 px tap target.
    for (const radio of [family, adult]) expect(radio.closest("label")!.className).toContain("min-h-11");
  });

  test("create: with the filter off both packs are offered; choosing Adult then turning the filter on resets to Family and disables it", async () => {
    const v = await signedIn();
    const filter = () => v.getByRole("checkbox", { name: "Profanity filter" }) as HTMLInputElement;
    const family = () => v.getByRole("radio", { name: "Family" }) as HTMLInputElement;
    const adult = () => v.getByRole("radio", { name: "Adult" }) as HTMLInputElement;
    await act(async () => void fireEvent.click(filter()));
    expect(adult().disabled).toBe(false);
    expect(v.queryByText("The adult pack needs the profanity filter off.")).toBeNull();
    expect(v.getByRole("radiogroup", { name: "Content pack" }).getAttribute("aria-describedby")).toBe("pack-help");
    await act(async () => void fireEvent.click(adult()));
    expect(adult().checked).toBe(true);
    await act(async () => void fireEvent.click(filter()));
    expect(adult().checked).toBe(false);
    expect(adult().disabled).toBe(true);
    expect(family().checked).toBe(true);
    expect(v.getByText("The adult pack needs the profanity filter off.")).toBeDefined();
    expect(v.getByRole("radiogroup", { name: "Content pack" }).getAttribute("aria-describedby")).toBe("pack-reason pack-help");
    // The reset pack still creates: Create is not blocked by the filter.
    await type(v.getByLabelText("Your name"), "Maya");
    await press(v, "Create game");
    expect((v.fake.calls("create")[0]![1] as { settings: unknown }).settings).toEqual({ targetOverride: null, profanity: "on", pack: "family" });
  });

  test("create: an Adult pack chosen with the filter off is sent as settings.pack", async () => {
    const v = await signedIn();
    await act(async () => void fireEvent.click(v.getByRole("checkbox", { name: "Profanity filter" })));
    await act(async () => void fireEvent.click(v.getByRole("radio", { name: "Adult" })));
    await type(v.getByLabelText("Your name"), "Maya");
    await press(v, "Create game");
    expect((v.fake.calls("create")[0]![1] as { settings: unknown }).settings).toEqual({ targetOverride: null, profanity: "off", pack: "adult" });
  });

  test("create: one key per intent, the host role is remembered, the share sheet opens and the game is shown", async () => {
    const v = await signedIn((f) => (f.create = new CallError("functions/unavailable")));
    await type(v.getByLabelText("Your name"), "Maya");
    await type(v.getByLabelText("Score target"), "5");
    await act(async () => void fireEvent.click(v.getByRole("checkbox", { name: "Profanity filter" })));
    await press(v, "Create game");
    expect(v.getByRole("alert").textContent).toBe("Couldn't confirm. Tap to retry.");
    v.fake.create = { ok: true, gameId: G, roomCode: "BCDF", inviteUrl: "x", replay: false, sv: 1 };
    await press(v, "Create game");
    const [first, second] = v.fake.calls("create").map((c) => c[1]) as { idempotencyKey: string }[];
    expect(first).toEqual({ idempotencyKey: "00000000-0000-4000-8000-000000000001", hostName: "Maya", settings: { targetOverride: 5, profanity: "off", pack: "family" } } as never);
    expect(second).toEqual(first!);
    expect(v.fake.calls("rememberHost")).toEqual([["rememberHost", G, "Maya"]]);
    expect(uiStore.get().sheet).toEqual({ kind: "share", gameId: G, roomCode: "BCDF" });
    expect(v.at()).toBe(`/g/${G}`);
  });

  test("create: changing the request mints a new key; a rejection shows its copy and drops the key", async () => {
    const v = await signedIn((f) => (f.create = { ok: false, reason: "CONTENT_REJECTED", detail: "PROFANITY", version: 0, sv: 1 }));
    await type(v.getByLabelText("Your name"), "Maya");
    await press(v, "Create game");
    expect(v.getByRole("alert").textContent).toBe("This word isn't allowed in this game.");
    await press(v, "Create game");
    const keys = v.fake.calls("create").map((c) => (c[1] as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect((v.fake.calls("create")[0]![1] as { settings: unknown }).settings).toEqual({ targetOverride: null, profanity: "on", pack: "family" });
    expect(screen(v.container)).toBe("host-home");
  });

  test("create: a rate limit says the response's wait, not a fixed minute", async () => {
    const v = await signedIn((f) => (f.create = { ok: false, reason: "RATE_LIMITED", retryAfterMs: 90_000, version: 0, sv: 1 }));
    await type(v.getByLabelText("Your name"), "Maya");
    await press(v, "Create game");
    expect(v.getByRole("alert").textContent).toBe("Too many tries. Wait 90 seconds and try again.");
  });

  test("create: an outdated client raises the hard block, and a definitive invalid-argument is not retryable", async () => {
    const old = await signedIn((f) => (f.create = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" })));
    await type(old.getByLabelText("Your name"), "Maya");
    await press(old, "Create game");
    expect(sessionStore.get().blocked).toBe("outdated");
    old.unmount();
    resetSessions();
    const bug = await signedIn((f) => (f.create = new CallError("functions/invalid-argument")));
    await type(bug.getByLabelText("Your name"), "Maya");
    await press(bug, "Create game");
    expect(bug.getByRole("alert").textContent).toBe("That value isn't allowed. Check it and try again.");
    expect(bug.getByRole("alert").textContent).not.toContain("retry");
  });

  test("the list raises the outdated block too", async () => {
    const v = await signedIn((f) => (f.games = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" })));
    await v.settle();
    expect(sessionStore.get().blocked).toBe("outdated");
  });

  test("Show more ignores a second tap while a page is loading", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{}], { createdAt: 5, gameId: G })));
    let release!: (page: ReturnType<typeof gamesPage>) => void;
    v.fake.games = new Promise((resolve) => (release = resolve));
    await press(v, "Show more");
    await press(v, "Show more");
    expect(v.fake.calls("games").filter((c) => c[1] !== undefined)).toHaveLength(1);
    release(gamesPage([{ gameId: "BbCdEfGhIjKlMnOpQrSt", roomCode: "GHJK" }]));
    await v.settle();
    expect(v.getAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/g/"))).toHaveLength(2);
  });
});

// #259 (LLD 7 section 7.2): "Create a game" first, only unfinished hosted rows, Show more while next exists, the empty
// note and the Past games link only under their stated conditions.
describe("HostHome: start-screen switch and /host filtering (#259)", () => {
  test("signed in: h1 Your games, Create a game first, only unfinished rows listed, 44 px Past games link to /games", async () => {
    const [done, ended, live, mine] = ["BbCdEfGhIjKlMnOpQrSt", "CcCdEfGhIjKlMnOpQrSt", "DdCdEfGhIjKlMnOpQrSt", "EeCdEfGhIjKlMnOpQrSt"];
    const v = await signedIn((f) => {
      f.games = gamesPage([
        { gameId: done, roomCode: null, phase: "FINISHED" },
        { gameId: ended, roomCode: null, phase: "ENDED" },
        { gameId: live, roomCode: "LMNP", phase: "PLAYING" },
        { gameId: mine, roomCode: "QRST", phase: "LOBBY" },
      ]);
    });
    expect(v.getByRole("heading", { level: 1, name: "Your games" })).toBeDefined();
    expect(gameLinks(v).map((l) => l.getAttribute("href"))).toEqual([`/g/${live}`, `/g/${mine}`]);
    expect(before(v.getByRole("heading", { name: "Create a game" }), gameLinks(v)[0]!)).toBe(true);
    expect(before(v.getByRole("button", { name: "Create game" }), gameLinks(v)[0]!)).toBe(true);
    const past = v.getByRole("link", { name: "Past games" });
    expect(past.getAttribute("href")).toBe("/games");
    expect(past.textContent).toBe("Past games");
    expect(past.className).toMatch(/min-h-(11|12)/);
    expect(v.queryByText("No games yet.")).toBeNull();
  });

  test("only finished rows loaded with next: Show more stays, no empty note, Past games link shows, the next page appends an unfinished row", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{ gameId: G, roomCode: null, phase: "FINISHED" }], { createdAt: 5, gameId: G })));
    expect(gameLinks(v)).toEqual([]);
    expect(v.getByRole("button", { name: "Show more" })).toBeDefined();
    expect(v.queryByText("No games yet.")).toBeNull();
    expect(v.getByRole("link", { name: "Past games" }).getAttribute("href")).toBe("/games");
    v.fake.games = gamesPage([{ gameId: "BbCdEfGhIjKlMnOpQrSt", roomCode: "GHJK", phase: "PLAYING" }]);
    await press(v, "Show more");
    expect(v.fake.calls("games")[1]).toEqual(["games", { createdAt: 5, gameId: G }]);
    expect(gameLinks(v).map((l) => l.getAttribute("href"))).toEqual(["/g/BbCdEfGhIjKlMnOpQrSt"]);
    expect(v.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("only finished rows loaded and no next: No games yet. shows with the Past games link", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{ roomCode: null, phase: "ENDED" }])));
    expect(v.getByText("No games yet.")).toBeDefined();
    expect(gameLinks(v)).toEqual([]);
    expect(v.getByRole("link", { name: "Past games" }).getAttribute("href")).toBe("/games");
    expect(v.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("unfinished rows with no finished or ended row loaded show neither No games yet. nor Past games", async () => {
    const v = await signedIn((f) => (f.games = gamesPage([{ phase: "LOBBY" }])));
    expect(gameLinks(v)).toHaveLength(1);
    expect(v.queryByText("No games yet.")).toBeNull();
    expect(v.queryByRole("link", { name: "Past games" })).toBeNull();
  });
});
