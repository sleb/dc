import type { Locator, Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost, writeCards } from "./support/game";

// MO19 and MO20 (#163; LLD 7 section 7.1a, Transitions): the round start on three phones. Each page that lands on the hand sees
// seven deal flights and one green flip; the judge's page sees the flip and no flights; afterwards nothing is left running. Under
// reduced motion the same end state arrives with no flight and no flip. The counters are a MutationObserver installed before the page
// loads; they log counts only, never card text.
test.slow();

const COUNTERS = `(() => {
  const w = window;
  w.__motion = { deal: 0, flip: 0, pool: 0, reveal: 0, bad: 0, toss: 0, tossSeats: [], waapi: 0, burst: 0, burstBad: 0 };
  const count = (node) => {
    if (!(node instanceof Element)) return;
    const hit = (el, sel) => el.matches(sel) ? 1 : 0;
    w.__motion.deal += hit(node, '[data-flight="deal"]') + node.querySelectorAll('[data-flight="deal"]').length;
    w.__motion.flip += hit(node, '[data-motion="green-flip"]') + node.querySelectorAll('[data-motion="green-flip"]').length;
    w.__motion.pool += hit(node, '[data-flight="pool"]') + node.querySelectorAll('[data-flight="pool"]').length;
    w.__motion.reveal += hit(node, '[data-motion="reveal-flip"]') + node.querySelectorAll('[data-motion="reveal-flip"]').length;
    for (const burst of [hit(node, '[data-motion="winner-burst"]') ? node : null, ...node.querySelectorAll('[data-motion="winner-burst"]')]) {
      if (!burst) continue;
      w.__motion.burst += 1;
      const classes = String(burst.className).split(/\\s+/);
      const colours = ["bg-result-gold", "bg-card-red", "bg-card-green", "bg-sparkle-blue"].filter((c) => classes.includes(c));
      if (burst.textContent !== "" || burst.getAttributeNames().some((a) => /seat|player|owner|submission|card/i.test(a)) || burst.style.width !== "6px" || burst.style.height !== "6px" || colours.length !== 1) w.__motion.burstBad += 1;
    }
    for (const flight of [hit(node, '[data-flight="pool"]') ? node : null, ...node.querySelectorAll('[data-flight="pool"]')]) {
      if (!flight) continue;
      if (flight.getAttributeNames().some((a) => /seat|player|owner|slot|name/i.test(a)) || flight.textContent !== "") w.__motion.bad += 1;
    }
  };
  const toss = (records) => records.forEach((r) => {
    if (!(r.target instanceof Element) || !r.target.classList.contains("avatar-toss")) return;
    if (/(^|\\s)avatar-toss(\\s|$)/.test(r.oldValue ?? "")) return;
    w.__motion.toss += 1;
    const seat = r.target.closest("[data-seat-id]");
    w.__motion.tossSeats.push(seat?.getAttribute("data-seat-id") ?? null);
  });
  const start = () => {
    const proto = Element.prototype;
    const originalAnimate = proto.animate;
    proto.animate = function (...args) {
      w.__motion.waapi += 1;
      return originalAnimate.apply(this, args);
    };
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(count))).observe(document, { childList: true, subtree: true });
    new MutationObserver(toss).observe(document, { attributes: true, attributeFilter: ["class"], attributeOldValue: true, subtree: true });
  };
  start();
})();`;

type Counts = { deal: number; flip: number; pool: number; reveal: number; bad: number; toss: number; tossSeats: Array<string | null>; waapi: number; burst: number; burstBad: number };
const counts = (page: Page): Promise<Counts> => page.evaluate(() => (window as unknown as { __motion: Counts }).__motion);

async function arm(page: Page, reduced: boolean): Promise<void> {
  await page.addInitScript(COUNTERS);
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
}

// A9 (#180; LLD 7 section 7.1a, Timing and Skip): after a scripted plan the plan's own animations and motion nodes are
// gone; under normal motion the decorative avatar idle loops may keep running, while under reduced motion there are zero
// animations anywhere (loops and one-shots included). Scripted animations target no `[data-avatar]` element.
const animationCounts = (page: Page): Promise<{ avatar: number; scripted: number }> => page.evaluate(() => {
  let avatar = 0;
  let scripted = 0;
  for (const animation of document.getAnimations()) {
    const target = (animation as Animation & { effect?: KeyframeEffect | null }).effect?.target;
    if (target instanceof Element && target.closest("[data-avatar]") !== null) avatar++;
    else scripted++;
  }
  return { avatar, scripted };
});
async function expectQuiet(page: Page, reduced: boolean): Promise<void> {
  await expect(page.locator("[data-flight], [data-motion]")).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(async () => (await animationCounts(page)).scripted, { timeout: 10_000 }).toBe(0);
  if (reduced) await expect.poll(async () => (await animationCounts(page)).avatar, { timeout: 10_000 }).toBe(0);
  else await expect.poll(async () => (await animationCounts(page)).avatar, { timeout: 10_000 }).toBeGreaterThan(0);
}

async function roundStart(host: Page, ana: Page, sam: Page, reduced: boolean) {
  const pages = [host, ana, sam];
  await signInAsHost(host);
  const game = await createGame(host, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await host.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  const landing = '[data-screen="hand"], [data-screen="judgeWait"]';
  for (const p of pages) await expect(p.locator(landing)).toBeVisible({ timeout: 30_000 });
  for (const p of pages) {
    const onHand = await p.locator('[data-screen="hand"]').isVisible();
    const seen = await counts(p);
    expect(seen.flip, "one green flip per page").toBe(reduced ? 0 : 1);
    expect(seen.deal, onHand ? "seven deal flights" : "the judge is dealt nothing").toBe(reduced || !onHand ? 0 : 7);
    // Nothing is left behind: no flight, no flip node, no running scripted animation (avatar loops allowed unless reduced).
    await expectQuiet(p, reduced);
    if (onHand) await expect(p.locator('[data-screen="hand"] [role="radio"]')).toHaveCount(7);
    const felt = (await p.locator("[data-felt] [data-felt-green]").textContent())!.trim();
    expect(felt.length).toBeGreaterThan(0);
    await expect(p.locator("[data-screen] [data-green-line]")).toContainText(felt);
    // #231: the decorative face-down deck sits beside the green card in the end state, with or without reduced motion.
    const deck = p.locator("[data-area='deck']");
    await expect(deck).toBeVisible();
    expect(await deck.getAttribute("aria-hidden"), "deck aria-hidden").toBe("true");
    expect(await deck.textContent(), "deck text-free").toBe("");
    // The live-region line is not asserted here: it is spoken for a remote change only (LLD 7 section 9.2), so the seat whose own
    // "Finish writing" closed the phase hears nothing, and any later view clears it. `Game.test.tsx` MO15 proves the line is the same with reduced motion on and off.
  }
}

test("MO19 the round start deals seven cards per player and flips the green card once", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "motion counts are viewport-neutral; the 390x844 deal geometry is owned by #199/#231");
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await arm(p, false);
  await roundStart(page, ana, sam, false);
});

test("MO20 reduced motion shows the same end state with no flight and no flip", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "reduced-motion end state is viewport-neutral; the 390x844 judging geometry is owned by MO22");
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await arm(p, true);
  await roundStart(page, ana, sam, true);
});

// #199/#231 (LLD 7 section 7.1a, Transitions Deal; mockup review finding): a deal flight starts as the 24x36 borderless
// solid-red face-down back centred in the measured deck box and grows transform-only to the viewer's hand card. This normal-motion
// 390x844 run records the seven deal WAAPI calls on a hand page (first and last transforms + node box: first-frame width
// <= 24 px and height ~36 px, non-identity last frame ending on a measured hand-card box, 240 ms, 80 ms stagger, no text or
// seat identity) and attaches viewport screenshots 150 ms and 500 ms into the deal step for the slice-gate human eye check
// (no pixel-diff gate). Written red at base (the old full-hand-box flight starts about 143 px wide); Chromium is the slice gate.
const DEAL_RECORDER = `(() => {
  const w = window;
  w.__dcDeals = [];
  const proto = Element.prototype;
  const original = proto.animate;
  proto.animate = function (keyframes, options) {
    if (this instanceof Element && this.getAttribute("data-flight") === "deal") {
      const rect = this.getBoundingClientRect();
      const frames = Array.isArray(keyframes) ? keyframes : [];
      const opts = typeof options === "number" ? { duration: options } : (options || {});
      const first = frames[0] && typeof frames[0] === "object" ? frames[0] : {};
      const last = frames.length > 0 && frames[frames.length - 1] && typeof frames[frames.length - 1] === "object" ? frames[frames.length - 1] : {};
      w.__dcDeals.push({
        at: performance.now(),
        delay: typeof opts.delay === "number" ? opts.delay : 0,
        duration: typeof opts.duration === "number" ? opts.duration : null,
        firstTransform: String(first.transform === undefined ? "" : first.transform),
        lastTransform: String(last.transform === undefined ? "" : last.transform),
        node: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        text: this.textContent,
        attrs: this.getAttributeNames(),
        inSeat: this.closest("[data-seat]") !== null,
      });
    }
    return original.call(this, keyframes, options);
  };
})();`;

type DealRecord = {
  at: number;
  delay: number;
  duration: number | null;
  firstTransform: string;
  lastTransform: string;
  node: { left: number; top: number; width: number; height: number };
  text: string | null;
  attrs: string[];
  inSeat: boolean;
};
type DealBox = { left: number; top: number; width: number; height: number };
type DealTransform = { dx: number; dy: number; sx: number; sy: number };
const dealRecords = (page: Page): Promise<DealRecord[]> => page.evaluate(() => (window as unknown as { __dcDeals?: DealRecord[] }).__dcDeals ?? []);
const parseDealTransform = (transform: string): DealTransform | null => {
  const t = /translate\((-?[\d.eE+-]+)px,\s*(-?[\d.eE+-]+)px\)/.exec(transform);
  const s = /scale\((-?[\d.eE+-]+)(?:,\s*(-?[\d.eE+-]+))?\)/.exec(transform);
  if (t === null || s === null) return null;
  const [dx, dy, sx, sy] = [Number(t[1]), Number(t[2]), Number(s[1]), s[2] === undefined ? Number(s[1]) : Number(s[2])];
  return [dx, dy, sx, sy].every(Number.isFinite) ? { dx, dy, sx, sy } : null;
};
const dealFrameBox = (node: DealBox, transform: string): DealBox | null => {
  const tr = parseDealTransform(transform);
  if (tr === null) return null;
  const [w, h] = [node.width * Math.abs(tr.sx), node.height * Math.abs(tr.sy)];
  const [cx, cy] = [node.left + node.width / 2 + tr.dx, node.top + node.height / 2 + tr.dy];
  return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
};
const dealBoxNear = (a: DealBox, b: DealBox, tol = 2): boolean => (["left", "top", "width", "height"] as const).every((key) => Math.abs(a[key] - b[key]) <= tol);

test("#199/#231 deal flights start as 24x36 pool-card backs inside the measured deck box and grow to the hand card at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  const [ana, sam] = [await device(), await device()];
  const pages = [page, ana, sam];
  for (const p of pages) {
    await p.setViewportSize(PHONE);
    await p.addInitScript(DEAL_RECORDER);
    await arm(p, false);
  }
  const [host, a, s] = pages as [Page, Page, Page];
  await signInAsHost(host);
  const game = await createGame(host, "Maya", { target: 2 });
  await joinByCode(a, game.code, "Ana");
  await joinByCode(s, game.code, "Sam");
  await host.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  const landing = '[data-screen="hand"], [data-screen="judgeWait"]';
  await Promise.all(pages.map((p) => expect(p.locator(landing)).toBeVisible({ timeout: 30_000 })));
  let hand: Page | undefined;
  let calls: DealRecord[] = [];
  await expect.poll(async () => {
    for (const p of pages) {
      if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
      const got = await dealRecords(p);
      if (got.length === 7) {
        hand = p;
        calls = got;
        return 7;
      }
    }
    return 0;
  }, { timeout: 30_000 }).toBe(7);
  expect(hand, "a hand page dealt seven cards").toBeDefined();
  // The deal step starts at the first deal call's schedule time plus its delay (after the scene and green steps).
  const dealStart = calls[0]!.at + calls[0]!.delay;
  await hand!.waitForFunction((target: number) => performance.now() >= target, dealStart + 150, { polling: 5 });
  const shot150 = testInfo.outputPath("deal-150ms-390x844.png");
  await hand!.screenshot({ path: shot150 });
  await testInfo.attach("deal 150 ms into the deal step at 390x844", { path: shot150, contentType: "image/png" });
  await hand!.waitForFunction((target: number) => performance.now() >= target, dealStart + 500, { polling: 5 });
  const shot500 = testInfo.outputPath("deal-500ms-390x844.png");
  await hand!.screenshot({ path: shot500 });
  await testInfo.attach("deal 500 ms into the deal step at 390x844", { path: shot500, contentType: "image/png" });
  calls = await dealRecords(hand!);
  expect(calls, "seven deal WAAPI calls on the hand page").toHaveLength(7);
  const handBoxes = await hand!.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-screen="hand"] [data-card-id]')].map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }));
  expect(handBoxes, "seven measured hand card boxes").toHaveLength(7);
  const deckBox = await hand!.evaluate(() => {
    const el = document.querySelector<HTMLElement>("[data-area='deck']");
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  expect(deckBox, "the measured deck box exists on the hand page").not.toBeNull();
  const remaining = [...handBoxes];
  for (const [i, call] of calls.entries()) {
    expect(call.duration, `deal ${i} duration`).toBe(240);
    const first = dealFrameBox(call.node, call.firstTransform);
    expect(first, `deal ${i} first transform`).not.toBeNull();
    expect(first!.width, `deal ${i} first-frame width 24 px`).toBeCloseTo(24, 0);
    expect(first!.width, `deal ${i} first-frame width`).toBeLessThanOrEqual(24.01);
    expect(first!.width, `deal ${i} first-frame width is positive`).toBeGreaterThan(0);
    expect(Math.abs(first!.height - 36), `deal ${i} first-frame height ~36 px`).toBeLessThanOrEqual(0.5);
    // #231: the first-frame effective box lies inside the measured [data-area="deck"] box.
    expect(first!.left, `deal ${i} first-frame left inside deck`).toBeGreaterThanOrEqual(deckBox!.left - 0.5);
    expect(first!.top, `deal ${i} first-frame top inside deck`).toBeGreaterThanOrEqual(deckBox!.top - 0.5);
    expect(first!.left + first!.width, `deal ${i} first-frame right inside deck`).toBeLessThanOrEqual(deckBox!.left + deckBox!.width + 0.5);
    expect(first!.top + first!.height, `deal ${i} first-frame bottom inside deck`).toBeLessThanOrEqual(deckBox!.top + deckBox!.height + 0.5);
    const last = dealFrameBox(call.node, call.lastTransform);
    expect(last, `deal ${i} last transform`).not.toBeNull();
    const lastTransform = parseDealTransform(call.lastTransform)!;
    expect(lastTransform.sx === 1 && lastTransform.sy === 1 && lastTransform.dx === 0 && lastTransform.dy === 0, `deal ${i} last transform is non-identity`).toBe(false);
    expect(last!.width, `deal ${i} grows wider than the back`).toBeGreaterThan(24 + 1);
    const match = remaining.findIndex((box) => dealBoxNear(last!, box));
    expect(match, `deal ${i} ends on a measured hand card box`).toBeGreaterThanOrEqual(0);
    remaining.splice(match, 1);
    expect(call.text, `deal ${i} is text-free`).toBe("");
    expect(call.inSeat, `deal ${i} is outside any seat`).toBe(false);
    expect(call.attrs.filter((name) => /seat|player|owner/i.test(name)), `deal ${i} has no seat identity`).toEqual([]);
    if (i > 0) expect(call.delay - calls[i - 1]!.delay, `deal ${i} stagger`).toBeCloseTo(80, 5);
  }
  expect(remaining, "all seven hand card boxes covered").toHaveLength(0);
  expect(calls.map((c) => c.duration), "deal durations unchanged").toEqual(Array(7).fill(240));
  await expectQuiet(hand!, false);
});

// MO21 and MO22 (#164; LLD 7 section 7.1a, Scenes submitting, judging and result; Anonymity): one judged round at 390x844,
// from the first play to the result. A play flies to the seat-less pool and the judge's reveal flips face-up in reveal order with
// no author on any card. Reduced motion shows the same end state with no flight or flip. Four phones are needed: a judged
// round takes MIN_PLAYERS=3 (gameplay.md), and with three seats the second play closes the round into judging before every
// page observes another seat's arrival; a fourth seat keeps the round SUBMITTING after the first two plays, so every page
// observes another seat's arrival.
const PHONE = { width: 390, height: 844 };
const NAMES = ["Maya", "Ana", "Sam", "Lee"];

const reset = (page: Page): Promise<void> => page.evaluate(() => {
  (window as unknown as { __motion: Counts }).__motion = { deal: 0, flip: 0, pool: 0, reveal: 0, bad: 0, toss: 0, tossSeats: [], waapi: 0, burst: 0, burstBad: 0 };
});

async function judgedRound(pages: Page[], reduced: boolean): Promise<void> {
  for (const p of pages) {
    await p.setViewportSize(PHONE);
    await arm(p, reduced);
  }
  const [host, ana, sam, lee] = pages as [Page, Page, Page, Page];
  await signInAsHost(host);
  const game = await createGame(host, NAMES[0]!, { target: 2 });
  await joinByCode(ana, game.code, NAMES[1]!);
  await joinByCode(sam, game.code, NAMES[2]!);
  await joinByCode(lee, game.code, NAMES[3]!);
  await host.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) {
    await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
    await reset(p);
  }
  // Every non-judge plays one card; the judge does not. Remember the playing seats so the toss can be tied to an arriving play.
  const players: Page[] = [];
  for (const p of pages) if (await p.locator('[data-screen="hand"]').isVisible()) players.push(p);
  expect(players).toHaveLength(pages.length - 1);
  const playedSeats: string[] = [];
  for (const [i, p] of players.entries()) {
    const viewerSeat = p.locator("[data-viewer]").first();
    await expect(viewerSeat).toHaveAttribute("data-seat-id");
    const seatId = await viewerSeat.getAttribute("data-seat-id");
    expect(seatId).toBeTruthy();
    playedSeats.push(seatId!);
    await p.locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    // Before the last play the round stays SUBMITTING: wait until every page has drawn the played outline for this play so
    // the view cannot coalesce with the next play (or the judging transition) and skip that page's pool flight and toss.
    if (i < players.length - 1) {
      const expected = i + 1;
      await expect
        .poll(async () => {
          for (const page of pages) {
            if ((await page.locator("ol[aria-label='Seats at the table'] [data-outline]").count()) < expected) return false;
          }
          return true;
        }, { timeout: 30_000 })
        .toBe(true);
    }
  }
  expect(playedSeats.length).toBeGreaterThan(0);
  let judge!: Page;
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.locator('[data-screen="judgeReveal"]').isVisible().catch(() => false)) return (judge = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  const reveal = judge.locator('[data-screen="judgeReveal"]');
  const cards = reveal.locator("[data-submission-id]");
  const count = await cards.count();
  expect(count).toBeGreaterThan(0);
  // Anonymity (AC2, AC3): no card carries a name or a player id, for the judge or for anyone else. The ids come from the
  // seat list, so this matches whatever the emulator minted rather than a fixture prefix.
  const people = await judge.locator("ol[aria-label='Seats at the table'] [data-seat-id]").evaluateAll((els) => els.map((el) => el.getAttribute("data-seat-id")!));
  expect(people.length).toBe(pages.length);
  for (let i = 0; i < count; i++) {
    const html = await cards.nth(i).evaluate((el) => el.outerHTML);
    for (const name of NAMES) expect(html, "a judging card names its author").not.toContain(name);
    for (const id of people) expect(html, "a judging card carries a player id").not.toContain(id);
    expect(html).not.toContain("data-seat-id");
  }
  // The felt's pool is the same reveal, face up, in reveal order and without an owner: the same submission ids, in order.
  const felt = judge.locator("[data-area='pool'] [data-pool-card]");
  await expect(felt).toHaveCount(count, { timeout: 30_000 });
  const feltIds = await felt.evaluateAll((els) => els.map((el) => el.getAttribute("data-pool-card")));
  const screenIds = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-submission-id")));
  expect(feltIds).toEqual(screenIds);
  const feltHtml = (await felt.evaluateAll((els) => els.map((el) => el.outerHTML))).join("");
  for (const id of people) expect(feltHtml, "a felt pool card carries a player id").not.toContain(id);
  for (const p of pages) {
    const seen = await counts(p);
    expect(seen.bad, "a pool flight carries no seat, player or owner attribute and no text").toBe(0);
    if (reduced) {
      expect([seen.pool, seen.reveal], "no flight or flip under reduced motion").toEqual([0, 0]);
      expect(seen.toss, "no avatar toss under reduced motion").toBe(0);
      expect(seen.tossSeats).toEqual([]);
    } else {
      expect(seen.pool, "a play flies to the pool at least once per page").toBeGreaterThanOrEqual(1);
      expect(seen.reveal, "the reveal flips at least once per page").toBeGreaterThanOrEqual(1);
      expect(seen.toss, "avatar-toss is added at least once per page").toBeGreaterThanOrEqual(1);
      expect(seen.tossSeats.length, "one seat recorded per avatar-toss addition").toBe(seen.toss);
      for (const seat of seen.tossSeats) expect(playedSeats, "the toss lands on a seat whose play arrived").toContain(seat);
    }
  }
  await reveal.locator('[role="radio"]').first().click();
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  // #226: the round result frame on the felt shows the framed tilted card with paired green, owner caption, coloured
  // sparkles (static under reduced motion), winner +1 and judge judged before the 3 s result-card window can expire.
  await expect(judge.locator("[data-result-card]")).toBeVisible({ timeout: 30_000 });
  const frame = await judge.evaluate(() => {
    const card = document.querySelector<HTMLElement>("[data-result-card]");
    const green = document.querySelector<HTMLElement>("[data-result-green]");
    const owner = document.querySelector<HTMLElement>("[data-result-owner]");
    const winner = document.querySelector<HTMLElement>("[data-seat-result='winner']");
    const judged = document.querySelector<HTMLElement>("[data-seat-result='judged']");
    const plus = winner?.querySelector<HTMLElement>("[data-seat-bubble='plus']");
    const judgedBubble = judged?.querySelector<HTMLElement>("[data-seat-bubble='judged']");
    return {
      cardClass: card?.className ?? "",
      cardTransform: card?.style.transform ?? "",
      cardShadow: card?.style.boxShadow ?? "",
      cardText: card?.textContent ?? "",
      green: green !== null,
      greenText: green?.textContent ?? "",
      owner: owner?.textContent ?? "",
      sparkles: document.querySelectorAll("[data-result-sparkle]").length,
      sparkleSize: [...document.querySelectorAll<HTMLElement>("[data-result-sparkle]")].every((s) => s.style.width === "6px" && s.style.height === "6px"),
      winnerTile: winner?.querySelector<HTMLElement>("[data-seat-tile]")?.className ?? "",
      plus: plus?.textContent ?? null,
      plusHidden: plus?.getAttribute("aria-hidden") ?? null,
      judged: judgedBubble?.textContent ?? null,
      judgedHidden: judgedBubble?.getAttribute("aria-hidden") ?? null,
      plusCount: document.querySelectorAll("[data-seat-bubble='plus']").length,
    };
  });
  expect(frame.cardClass, "result card gold frame").toContain("bg-result-gold");
  expect(frame.cardTransform, "result card tilt/lift from layout").toContain("rotate(-3deg)");
  expect(frame.cardTransform, "result card lift from layout").toMatch(/translateY\(-\d+px\)/);
  expect(frame.cardShadow, "result card hard shadow from layout").toContain("3px 0");
  expect(frame.cardText.length, "result card text").toBeGreaterThan(0);
  expect(frame.green, "paired green card").toBe(true);
  expect(frame.greenText.length).toBeGreaterThan(0);
  expect(frame.owner, "owner caption").toMatch(/ played this$/);
  expect(frame.sparkles, "static sparkles under reduced motion").toBe(reduced ? 7 : 0);
  expect(frame.sparkleSize, "static sparkle size").toBe(true);
  expect(frame.winnerTile, "winner gold tile").toContain("bg-result-gold");
  expect(frame.winnerTile, "winner lift").toContain("-translate-y-1");
  expect(frame.plus, "one decorative +1").toBe("+1");
  expect(frame.plusHidden).toBe("true");
  expect(frame.plusCount).toBe(1);
  expect(frame.judged).toBe("judged");
  expect(frame.judgedHidden).toBe("true");
  // The result: the round doc arrives, every page's toast names the round and no card names an author. Hold each page's
  // toast with focus inside as soon as it appears while the checks run so the 3 s auto-dismiss (#191) cannot race them.
  const panels = new Map<Page, Locator>();
  await expect
    .poll(async () => {
      for (const p of pages) {
        if (panels.has(p)) continue;
        const panel = p.locator("[data-result]");
        if (!(await panel.isVisible().catch(() => false))) continue;
        await panel.getByRole("button", { name: "Dismiss" }).focus();
        panels.set(p, panel);
      }
      return panels.size === pages.length;
    }, { timeout: 30_000 })
    .toBe(true);
  for (const panel of panels.values()) {
    await expect(panel).toContainText("Round 1");
    await expect(panel.locator("[data-seat-id]")).toHaveCount(0);
  }
  for (const p of pages) {
    await expectQuiet(p, reduced);
    await expect(p.locator(".avatar-toss")).toHaveCount(0);
    const seen = await counts(p);
    if (reduced) {
      expect(seen.waapi, "zero WAAPI calls under reduced motion").toBe(0);
      expect([seen.burst, seen.burstBad], "no motion-layer sparkle nodes under reduced motion").toEqual([0, 0]);
      await expect(p.locator("[data-motion='winner-burst']")).toHaveCount(0);
    } else {
      expect(seen.waapi, "normal motion played the result WAAPI tweens").toBeGreaterThan(0);
      expect([seen.burst, seen.burstBad], "7 coloured 6 px motion-layer sparkles removed after the result step").toEqual([7, 0]);
      await expect(p.locator("[data-motion='winner-burst']")).toHaveCount(0, { timeout: 10_000 });
    }
  }
}

test("MO21 a play flies to the pool, the judge's reveal flips face up and the pick lands at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "judgedRound pins every page to 390x844");
  await judgedRound([page, await device(), await device(), await device()], false);
});

test("MO22 reduced motion: the same judging end state with no flight or flip at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "judgedRound pins every page to 390x844");
  await judgedRound([page, await device(), await device(), await device()], true);
});
