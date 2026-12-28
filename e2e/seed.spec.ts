import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { expectPlayers } from "./support/game";
import { seedTable } from "./support/seed";

// H1 (TT7, TT9; LLD 7 section 11.2): the emulator seeding helper reaches a seeded multi-player round from emulator calls
// without rendering the invite/join or write screens. A recorder installed before the app loads logs rendered
// `data-screen` values only (never names or card text). The helper keeps the host sign-in/create UI path and real guest
// `joinGame` rejoin links; seats and phase come from the emulator-only `storeHarness`.
const SCREEN_RECORDER = `(() => {
  const w = window;
  w.__screens = [];
  const seen = new Set();
  const record = typeof w.__recordScreen === "function" ? w.__recordScreen : null;
  const note = (value) => {
    if (typeof value !== "string" || seen.has(value)) return;
    seen.add(value);
    w.__screens.push(value);
    if (record !== null) record(value);
  };
  const scan = (node) => {
    if (!(node instanceof Element)) return;
    if (node.hasAttribute("data-screen")) note(node.getAttribute("data-screen"));
    for (const el of node.querySelectorAll("[data-screen]")) note(el.getAttribute("data-screen"));
  };
  const scanDocument = () => { for (const el of document.querySelectorAll("[data-screen]")) note(el.getAttribute("data-screen")); };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") scan(record.target);
      else for (const node of record.addedNodes) scan(node);
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-screen"] });
  document.addEventListener("DOMContentLoaded", scanDocument);
  scanDocument();
})();`;

const screens = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...((window as unknown as { __screens?: string[] }).__screens ?? [])]);

test("the seeding helper reaches a four-seat round 1 hand/judgeWait without rendering invite or write", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the helper proof observes rendered screens and seats; table geometry is owned by the pixel specs");
  const recorded: string[] = [];
  const watch = async (p: Page): Promise<void> => {
    await p.exposeFunction("__recordScreen", (value: string) => {
      recorded.push(value);
    });
    await p.addInitScript(SCREEN_RECORDER);
  };
  // Every page the helper creates through the device factory is watched before it loads, even if the helper closes it
  // internally and never returns or opens it.
  const watchedDevice = async (): Promise<Page> => {
    const p = await device();
    await watch(p);
    return p;
  };
  await watch(page);
  const table = await seedTable(page, watchedDevice, {
    seats: 4,
    target: 2,
    phase: "hand",
  });

  const state = await table.controller.state();
  expect(state.phase).toBe("PLAYING");
  expect(state.round?.number).toBe(1);
  expect(state.round?.phase).toBe("SUBMITTING");
  expect(state.players.filter((p) => p.status === "active").map((p) => p.name)).toEqual(["Maya", "Ana", "Sam", "Lee"]);
  expect(table.pages).toHaveLength(4);

  const current: string[] = [];
  for (const p of table.pages) {
    await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);
    const screen = await p.locator("[data-screen]").first().getAttribute("data-screen");
    current.push(screen ?? "");
    const rendered = await screens(p);
    expect(rendered, "a seeded page rendered the invite screen").not.toContain("invite");
    expect(rendered, "a seeded page rendered the write screen").not.toContain("write");
    expect(rendered.some((name) => name === "hand" || name === "judgeWait"), `expected hand or judgeWait among ${JSON.stringify(rendered)}`).toBe(true);
  }
  expect(recorded, "an internal helper page rendered the invite screen").not.toContain("invite");
  expect(recorded, "an internal helper page rendered the write screen").not.toContain("write");
  expect(current.filter((s) => s === "hand")).toHaveLength(3);
  expect(current.filter((s) => s === "judgeWait")).toHaveLength(1);
  for (const p of table.pages) {
    if ((await p.locator("[data-screen]").first().getAttribute("data-screen")) === "hand") {
      await expect(p.locator('[data-screen="hand"] [role="radio"]')).toHaveCount(7);
    }
  }
});
