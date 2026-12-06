import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { fakeServices, G, SECRET } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { clearPendingRejoin, getPendingRejoin } from "../session/boot";
import { markNeedsLink, resetSessions, sessionStore } from "../session/sessionStore";
import { NeedsLink } from "./NeedsLink";

beforeEach(() => (resetSessions(), clearPendingRejoin()));

const open = (reason: Parameters<typeof NeedsLink>[0]["reason"] = "missing", setup: (f: ReturnType<typeof fakeServices>) => void = () => {}) => {
  const fake = fakeServices();
  setup(fake);
  return renderWith(<NeedsLink gameId={G} reason={reason} retryAfterSec={30} />, { path: `/g/${G}`, fake });
};

// T10 (LLD 7 section 3.2): the recovery screen.
describe("NeedsLink", () => {
  test("T10 each reason has its detail, and the host has a way in", async () => {
    for (const [reason, text] of [
      ["missing", "Open your personal link, or paste it here."],
      ["notFound", "This link doesn't work any more. Ask the host for a new one."],
      ["revoked", "Your link was replaced. Open the new link from the host."],
      ["failed", "We couldn't confirm your link. Paste it again, or reload if it came from the address bar."],
      ["rateLimited", "Open the link again in 30 seconds."],
    ] as const) {
      const v = await open(reason);
      expect(v.container.textContent).toContain(text);
      expect(v.getByRole("link", { name: "Sign in as the host instead" }).getAttribute("href")).toBe("/host");
      v.unmount();
    }
  });

  test("T10 a remembered game names the player", async () => {
    const v = await open("missing", (f) => (f.remembered = [{ gameId: G, role: "seat", name: "Ann", lastOpenedAt: 1, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 }]));
    expect(v.container.textContent).toContain("You were playing as Ann.");
  });

  // R1 (5.8, #52): revocation clears the registry entry, so the name must come from the captured session state.
  test("R1 a revoked seat keeps the name captured before cleanup", async () => {
    const v = await renderWith(<NeedsLink gameId={G} reason="revoked" name="Ann" />, { path: `/g/${G}`, fake: fakeServices() });
    expect(v.container.textContent).toContain("Your link was replaced");
    expect(v.container.textContent).toContain("You were playing as Ann.");
  });

  test("T10 while the remembered game is read the screen is usable, and a failed read says nothing", async () => {
    const loading = await open("missing", (f) => void (f.services.registry.getGame = () => new Promise<never>(() => {})));
    expect(loading.getByRole("heading").textContent).toBe("We can't find your seat on this device");
    expect(loading.getByLabelText("Personal link")).toBeDefined();
    loading.unmount();
    const broken = await open("missing", (f) => void (f.services.registry.getGame = () => Promise.reject(new Error("idb"))));
    expect(broken.getByRole("heading").textContent).toBe("We can't find your seat on this device");
    expect(broken.container.textContent).not.toContain("You were playing as");
  });

  test("T10 pasting the link or the bare secret redeems it for this game, restarting the session", async () => {
    for (const text of [`https://deep.example/g/${G}#k=${SECRET}`, SECRET]) {
      markNeedsLink(G, "missing");
      clearPendingRejoin();
      const redeemed: unknown[][] = [];
      const v = await open("missing", (f) => {
        f.services.session = { getPending: getPendingRejoin, facts: () => new Promise<never>(() => {}), redeem: async (...a) => (redeemed.push(a), { kind: "seat", playerId: "p_abcdefgh" }) };
      });
      await act(() => void fireEvent.change(v.getByLabelText("Personal link"), { target: { value: text } }));
      await act(async () => void fireEvent.click(v.getByRole("button", { name: "Open link" })));
      await v.settle();
      expect(redeemed).toEqual([[G, SECRET, true]]);
      expect(sessionStore.get().sessions[G]?.status).toBe("live");
      v.unmount();
      resetSessions();
    }
  });
});
