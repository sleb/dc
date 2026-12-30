import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { renderGame, rejection } from "../../test/game";
import { coded, flush, snap } from "../../test/fakes/fakeGameDeps";
import { fakeServices, G, SECRET } from "../../test/fakes/fakeServices";
import { parsed } from "../../test/fixtures";
import { resetSessions } from "../session/sessionStore";
import { MeLive } from "./Me";

beforeEach(resetSessions);

type View = Awaited<ReturnType<typeof renderGame>>;
const press = (v: View, name: string | RegExp) => act(async () => void fireEvent.click(v.getByRole("button", { name })));
const shown = (button: HTMLElement) => [...button.querySelectorAll("span")].find((label) => !label.className.includes("invisible"))?.textContent;
const region = (v: View) => v.container.querySelector('[aria-live="polite"].sr-only')?.textContent;
const seat = (setup: (f: ReturnType<typeof fakeServices>) => void = (f) => void f.seats.set(G, { secret: SECRET, playerId: "p_aaaaaaab" })) => {
  const fake = fakeServices();
  setup(fake);
  return renderGame(<MeLive gameId={G} />, "lobby__player", { fake, path: `/g/${G}/me` });
};

// T9 (LLD 7 section 7.2).
describe("Me", () => {
  test("T9 a seat copies its personal link, which is never shown", async () => {
    const v = await seat();
    expect(v.container.textContent).toContain("Name1");
    await press(v, "Copy personal link");
    await v.settle();
    expect(v.fake.calls("copy")).toEqual([["copy", `https://dc.test/g/${G}#k=${SECRET}`]]);
    expect(shown(v.getByRole("button", { name: "Copy personal link" }))).toBe("Copied");
    expect(region(v)).toBe("Copied");
    expect(v.container.innerHTML).not.toContain(SECRET);
    expect(v.container.textContent).not.toMatch(/sign out/i);
  });

  // C7: a failed copy says so, persists, stays retryable, and the secret stays hidden.
  test("C7 a failed personal-link copy says Couldn't copy, persists, stays retryable, and the secret stays hidden", async () => {
    const v = await seat((f) => {
      f.seats.set(G, { secret: SECRET, playerId: "p_aaaaaaab" });
      f.services.copy = async () => {
        throw new Error("denied");
      };
    });
    const button = v.getByRole("button", { name: "Copy personal link" });
    await press(v, "Copy personal link");
    await v.settle();
    expect(shown(button)).toBe("Couldn't copy");
    expect(region(v)).toBe("Try again.");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(v.container.innerHTML).not.toContain(SECRET);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
    expect(shown(button)).toBe("Couldn't copy");
  });

  // C9: the Me route shell owns exactly one explicit live region.
  test("C9 the Me route has exactly one explicit live region", async () => {
    const v = await seat();
    expect(v.container.querySelectorAll('[aria-live="polite"].sr-only')).toHaveLength(1);
  });

  test("T9 with no stored link it says to ask the host", async () => {
    const v = await seat(() => {});
    expect(v.queryByRole("button", { name: "Copy personal link" })).toBeNull();
    expect(v.container.textContent).toContain("Ask the host to reissue");
  });

  test("T9 the personal link is a skeleton while the seat is read, and a failed read says to ask the host", async () => {
    const loading = await seat((f) => void (f.services.registry.getSeat = () => new Promise<never>(() => {})));
    expect(loading.container.querySelector("[aria-busy]")).not.toBeNull();
    loading.unmount();
    const broken = await seat((f) => void (f.services.registry.getSeat = () => Promise.reject(new Error("idb"))));
    expect(broken.queryByRole("button", { name: "Copy personal link" })).toBeNull();
    expect(broken.container.textContent).toContain("Ask the host to reissue");
  });

  test("T9 loading until a view arrives", async () => {
    const v = await renderGame(<MeLive gameId={G} />, null);
    expect(v.container.querySelector("[aria-busy]")).not.toBeNull();
    await v.push(parsed("lobby__player"));
    expect(v.container.querySelector("[aria-busy]")).toBeNull();
  });

  test("T9 Leave asks first, sends leave, and goes back to the game; a refusal shows", async () => {
    const v = await seat();
    await press(v, "Leave game");
    expect(v.getByRole("dialog").textContent).toContain("You'll give up your seat");
    expect(v.sent()).toEqual([]);
    await press(v, "Leave");
    expect(v.sent()).toEqual([["leave", {}]]);
    await v.reply(rejection("WRONG_PHASE"));
    expect(v.getByRole("alert").textContent).toContain("The game has moved on");
    await press(v, "Leave game");
    await press(v, "Leave");
    await v.reply({ ok: true, version: 5, view: { ...parsed("departed__left").view!, version: 5 }, replay: false, sv: 1 });
    expect(v.at()).toBe(`/g/${G}`);
    expect(v.f.cleaned).toEqual([G]);
  });

  test("T9 the host has no personal link, is told to sign in, and is warned they cannot sit down again", async () => {
    const v = await renderGame(<MeLive gameId={G} />, "lobby__host", { kind: "host" });
    expect(v.queryByRole("button", { name: "Copy personal link" })).toBeNull();
    expect(v.container.textContent).toContain("sign in to get back");
    await press(v, "Leave game");
    expect(v.getByRole("dialog").textContent).toContain("You can't sit down again in this game");
  });

  test("T9 a host with no seat has nothing to leave", async () => {
    const v = await renderGame(<MeLive gameId={G} />, "lobby__unseatedHost", { kind: "host" });
    expect(v.queryByRole("button", { name: "Leave game" })).toBeNull();
  });

  // T1 (5.8, #52; LLD 7 sections 1 and 9.1): the three-state theme override on Me.
  test("T1 the theme control defaults to System and applying Dark stores dc.theme and sets data-theme", async () => {
    delete document.documentElement.dataset["theme"];
    const v = await seat();
    expect(v.getByRole("group", { name: "Theme" })).toBeDefined();
    expect(v.getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe("true");
    await press(v, "Dark");
    expect(v.fake.local.get("dc.theme")).toBe("dark");
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    expect(v.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    await press(v, "System");
    expect(v.fake.local.get("dc.theme")).toBe("system");
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
  });
  // #158 (LLD 7 sections 6.1 and 7.2): the Reduce motion setting, stored in dc.reduceMotion and read by useReducedMotion.
  test("the Reduce motion setting is off by default and stores dc.reduceMotion", async () => {
    localStorage.clear();
    const v = await seat();
    const toggle = v.getByRole("button", { name: "Reduce motion" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await press(v, "Reduce motion");
    expect(localStorage.getItem("dc.reduceMotion")).toBe("on");
    expect(v.getByRole("button", { name: "Reduce motion" }).getAttribute("aria-pressed")).toBe("true");
    await press(v, "Reduce motion");
    expect(localStorage.getItem("dc.reduceMotion")).toBe("off");
    expect(v.getByRole("button", { name: "Reduce motion" }).getAttribute("aria-pressed")).toBe("false");
  });

  test("a stored on value shows the setting pressed", async () => {
    localStorage.setItem("dc.reduceMotion", "on");
    const v = await seat();
    expect(v.getByRole("button", { name: "Reduce motion" }).getAttribute("aria-pressed")).toBe("true");
    localStorage.clear();
  });
});

// 10.6 V7: the leave confirm warns only for a seat session with unclaimed saved cards (LLD 8 section 3.1).
describe("Me leave warning (V7, 10.6)", () => {
  test("V7 the seat leave confirm warns only when the saves doc is non-empty; loading, empty and seated host do not warn", async () => {
    const v = await seat();
    await act(flush);
    const saves = v.f.listens.filter((l) => l.path.includes("/saves/")).at(-1);
    expect(saves).toBeDefined();
    await press(v, "Leave game");
    expect(v.getByRole("dialog").textContent).toContain("You'll give up your seat");
    expect(v.getByRole("dialog").textContent).not.toContain("Cards you saved haven't been kept yet");

    await act(async () => {
      saves!.next(snap({ cards: [] }));
      await flush();
    });
    expect(v.getByRole("dialog").textContent).not.toContain("Cards you saved haven't been kept yet");
    await act(async () => {
      saves!.next(snap({ cards: ["Alpha"] }));
      await flush();
    });
    expect(v.getByRole("dialog").textContent).toContain("Cards you saved haven't been kept yet. Leaving gives them up.");
    await press(v, "Cancel");
    expect(v.queryByRole("dialog")).toBeNull();
    v.unmount();

    const host = await renderGame(<MeLive gameId={G} />, "lobby__host", { kind: "host" });
    await host.settle();
    expect(host.f.listens.some((l) => l.path.includes("/saves/"))).toBe(false);
    await press(host, "Leave game");
    expect(host.getByRole("dialog").textContent).toContain("You can't sit down again");
    expect(host.getByRole("dialog").textContent).not.toContain("Cards you saved haven't been kept yet");
    host.unmount();

    const loading = await seat();
    await act(flush);
    await press(loading, "Leave game");
    expect(loading.getByRole("dialog").textContent).not.toContain("Cards you saved haven't been kept yet");
  });
});

test("V7 a saves listener error leaves the leave confirm unwarned; the retry recovers and then warns", async () => {
  const v = await seat();
  await act(flush);
  const first = v.f.listens.filter((l) => l.path.includes("/saves/")).at(-1)!;
  await act(async () => {
    first.error(coded("unavailable"));
    await flush();
  });
  await press(v, "Leave game");
  expect(v.getByRole("dialog").textContent).not.toContain("Cards you saved haven't been kept yet");
  await act(async () => {
    await v.f.advance(1000);
    await flush();
  });
  const retried = v.f.listens.filter((l) => l.path.includes("/saves/")).at(-1)!;
  expect(retried).not.toBe(first);
  await act(async () => {
    retried.next(snap({ cards: ["Alpha"] }));
    await flush();
  });
  expect(v.getByRole("dialog").textContent).toContain("Cards you saved haven't been kept yet. Leaving gives them up.");
});
