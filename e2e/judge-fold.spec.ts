import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { CONFIRM_BAR, expectAboveConfirmBar, reachJudging, visibleAboveBar } from "./support/fold";

// #201 (LLD 7 sections 7.1a, 7.4 and 11.2): on the judging screens the plays come first, as compact rows, and the table stays
// on the page under them. The fold is a phone measure at 390x844, so the spec runs on the Pixel project only (the desktop
// project would repeat the same viewport without touch).
test.slow();
test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "pixel", "the fold is measured on the phone project"));

const REVEAL_ROWS = '[data-screen="judgeReveal"] [role="radio"]';
const WAIT_ROWS = '[data-screen="judgingWait"] [data-card][data-submission-id]';
const TABLE = "[data-felt], [data-seat-list]";
const TABBABLE = "a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex='-1'])";

const top = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));

/** E3: the table holds nothing focusable, and the first row is drawn above the table box (the plays come first). */
async function expectPlaysFirst(page: Page, rows: string, label: string): Promise<void> {
  expect(await page.locator(TABLE).locator(TABBABLE).count(), `${label}: focusable inside the table`).toBe(0);
  const [row, felt] = await Promise.all([page.locator(rows).first().boundingBox(), page.locator("[data-felt]").boundingBox()]);
  expect(row!.y + row!.height, `${label}: the first play ends above the table`).toBeLessThanOrEqual(felt!.y);
}

/** E3: Tab from the top of the page reaches the first reveal row through nothing in the table, in visual order. */
async function expectTabOrder(page: Page): Promise<void> {
  await top(page);
  // A screen change focuses its title, and a blur leaves Chromium's sequential-navigation start point there (after the
  // header), so focus the body first: the next Tab is the page's first stop.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
  });
  const path: Array<{ inTable: boolean; y: number; radio: boolean; talk: boolean }> = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate((table) => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null || el === document.body) return null;
      const box = el.getBoundingClientRect();
      return { inTable: el.closest(table) !== null, y: box.top + window.scrollY, radio: el.matches('[data-screen="judgeReveal"] [role="radio"]'), talk: el.matches("[data-talk-trigger]") };
    }, TABLE);
    if (at === null) continue;
    path.push(at);
    if (at.radio) break;
  }
  expect(path.at(-1)?.radio, "Tab reaches a reveal row").toBe(true);
  // #204: the talk trigger is a real stop in the header, before the reveal rows.
  expect(path.some((p) => p.talk), "Tab stops on the talk trigger before the reveal rows").toBe(true);
  expect(path.filter((p) => p.inTable), "no table stop before the reveal rows").toEqual([]);
  const ys = path.map((p) => Math.round(p.y));
  expect(ys, "Tab order follows the visual order").toEqual([...ys].sort((a, b) => a - b));
}

test("E1/E3/E4 at 390x844 with 6 seats and Pitch on, all 5 plays sit above the confirm bar and the table follows them", async ({ page, device }) => {
  const { judge, others } = await reachJudging(page, device, 6);
  await top(judge);
  const rows = judge.locator(REVEAL_ROWS);
  await expect(rows).toHaveCount(5);
  await expect(judge.locator(CONFIRM_BAR)).toBeVisible();
  await expectAboveConfirmBar(judge, rows);
  // Every row keeps its pitch inside the radio and is at least 44 px tall.
  for (const box of await rows.evaluateAll((els) => els.map((el) => ({ h: el.getBoundingClientRect().height, pitch: el.querySelector("[data-pitch]") !== null })))) {
    expect(box.h).toBeGreaterThanOrEqual(44);
    expect(box.pitch).toBe(true);
  }
  await expectPlaysFirst(judge, REVEAL_ROWS, "judgeReveal");
  await expectTabOrder(judge);
  await scan(judge, "judge fold (judgeReveal)");

  const waiting = others[0]!;
  await top(waiting);
  await expect(waiting.locator(WAIT_ROWS)).toHaveCount(5);
  await expectPlaysFirst(waiting, WAIT_ROWS, "judgingWait");
  await scan(waiting, "judge fold (judgingWait)");
});

test("E2 at 390x844 with 10 seats, at least 4 of 9 plays sit above the bar at scroll 0 and each scrolls above it", async ({ page, device }) => {
  const { judge } = await reachJudging(page, device, 10);
  await top(judge);
  const rows = judge.locator(REVEAL_ROWS);
  await expect(rows).toHaveCount(9);
  expect(await visibleAboveBar(judge, rows), "rows above the bar at scroll 0").toBeGreaterThanOrEqual(4);
  for (let i = 0; i < 9; i++) {
    await rows.nth(i).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expectAboveConfirmBar(judge, rows.nth(i));
  }
  await top(judge);
  await expectPlaysFirst(judge, REVEAL_ROWS, "judgeReveal N=10");
  await scan(judge, "judge fold N=10");
});
