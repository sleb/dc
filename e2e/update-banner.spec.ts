import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { LOBBY, createGame, signInAsHost } from "./support/game";

// #229 (LLD 7 sections 7.1, 8.4, 9.1, 9.2 and 11.2): the offline-ready note is a fixed top-centre toast overlay outside
// flow that takes no taps, keeps the felt's top edge unchanged before, during and after its 8 s life, and uses the
// existing toast tokens in light and dark. The spec sets its own two viewports, so one browser project is enough.
test.slow();
test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "the spec sets its own 390x844 and 844x390 viewports"));

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
] as const;
const SCHEMES = ["light", "dark"] as const;

const TOKENS = {
  light: { bg: "rgb(250, 250, 247)", fg: "rgb(26, 26, 26)", muted: "rgb(92, 92, 87)" },
  dark: { bg: "rgb(18, 18, 18)", fg: "rgb(242, 242, 238)", muted: "rgb(180, 180, 174)" },
} as const;

const feltTop = (page: Page) =>
  page.locator("[data-felt]").evaluate((el) => {
    window.scrollTo(0, 0);
    return el.getBoundingClientRect().top;
  });

test("the offline-ready note is a fixed top-centre overlay that never shifts the felt and matches light/dark tokens", async ({ page, device }, testInfo) => {
  let fresh = 0;
  for (const viewport of VIEWPORTS) {
    for (const scheme of SCHEMES) {
      const p = fresh++ === 0 ? page : await device();
      await p.setViewportSize(viewport);
      // Hold every /sw.js install until after the "before" felt measurement, so offlineReady only raises on release.
      let swRequested = false;
      let releaseSw!: () => void;
      const swReleased = new Promise<void>((resolve) => (releaseSw = resolve));
      await p.context().route("**/sw.js", async (route) => {
        swRequested = true;
        await swReleased;
        await route.continue();
      });
      await signInAsHost(p);
      await createGame(p, "Maya");
      await expect(p.locator(LOBBY)).toBeVisible();
      await expect(p.locator("[data-felt]")).toBeVisible();
      await expect.poll(() => swRequested, { timeout: 10_000 }).toBe(true);
      await p.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      await expect(p.locator("[data-offline-note]")).toHaveCount(0);
      const before = await feltTop(p);

      releaseSw();
      const status = p.getByRole("status").filter({ hasText: "Ready to work offline" });
      await expect(status).toBeVisible({ timeout: 30_000 });
      await expect(status).toHaveText("Ready to work offline");
      await expect(status).toHaveCount(1);
      // The no-layout-shift invariant is measured first, so an in-flow note fails on the felt shift itself.
      const during = await feltTop(p);
      expect(Math.abs(during - before), `felt top ${before} -> ${during} when the note appears`).toBeLessThanOrEqual(0.5);
      const note = p.locator("[data-offline-note]");
      await expect(note).toBeVisible();
      expect(await status.evaluate((el) => el === document.querySelector("[data-offline-note]"))).toBe(true);
      await expect(note).toHaveAttribute("role", "status");
      await expect(p.locator("[data-update-banner]")).toHaveCount(0);

      const geometry = await note.evaluate((panel) => {
        const layer = panel.parentElement!;
        const box = panel.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const layerStyle = getComputedStyle(layer);
        const panelStyle = getComputedStyle(panel);
        return {
          position: layerStyle.position,
          layerPointerEvents: layerStyle.pointerEvents,
          panelPointerEvents: panelStyle.pointerEvents,
          centerX: box.left + box.width / 2,
          top: box.top,
          innerWidth: window.innerWidth,
          hitInsideNote: hit !== null && (panel === hit || panel.contains(hit) || layer.contains(hit)),
          background: panelStyle.backgroundColor,
          color: panelStyle.color,
          border: panelStyle.borderTopColor,
        };
      });
      expect(geometry.position, "fixed overlay layer").toBe("fixed");
      expect(geometry.layerPointerEvents, "overlay layer takes no taps").toBe("none");
      expect(geometry.panelPointerEvents, "offline note panel takes no taps").toBe("none");
      expect(geometry.hitInsideNote, "a tap at the note's centre reaches what is beneath it").toBe(false);
      expect(Math.abs(geometry.centerX - geometry.innerWidth / 2), "top-centre horizontal centring").toBeLessThanOrEqual(1);
      expect(geometry.top, "near the top edge").toBeGreaterThanOrEqual(0);
      expect(geometry.top, "near the top edge").toBeLessThanOrEqual(32);
      expect({ bg: geometry.background, fg: geometry.color, muted: geometry.border }).toEqual(TOKENS[scheme]);

      const shot = testInfo.outputPath(`offline-note-${scheme}-${viewport.width}x${viewport.height}.png`);
      await p.screenshot({ path: shot });
      await testInfo.attach(`offline note ${scheme} ${viewport.width}x${viewport.height}`, { path: shot, contentType: "image/png" });

      // The note auto-clears after 8 s; the felt's top edge is still unchanged afterwards.
      await expect(status).toHaveCount(0, { timeout: 15_000 });
      await expect(note).toHaveCount(0);
      const after = await feltTop(p);
      expect(Math.abs(after - before), `felt top ${before} -> ${after} after the note clears`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after - during), `felt top ${during} -> ${after} after the note clears`).toBeLessThanOrEqual(0.5);
    }
  }
});
