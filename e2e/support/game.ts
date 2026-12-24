// What the specs do with the app, by what a person sees. The emulators' REST APIs stand in for the inbox and a clean slate.
import { expect, type Locator, type Page } from "@playwright/test";
import { emulatorHost } from "../../scripts/emulator-ports";

const PROJECT = "demo-deepcuts";
export const LOBBY = '[data-screen="lobby"]';
export const HOST_CONSOLE = '[data-screen="host-console"]';
/** E1: a join reaches the lobby within this. */
export const JOIN_BUDGET_MS = 10_000;

/** Every document, so that rate-limit counters (the sign-in email one is per IP) do not build up on a long-running emulator. */
export async function clearFirestore(): Promise<void> {
  const res = await fetch(`http://${emulatorHost("firestore")}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  if (!res.ok) throw new Error(`clearing Firestore: ${res.status}`);
}

type OobCode = { email: string; requestType: string; oobLink: string };

async function signInLink(email: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(async () => {
      const res = await fetch(`http://${emulatorHost("auth")}/emulator/v1/projects/${PROJECT}/oobCodes`);
      const { oobCodes } = (await res.json()) as { oobCodes: OobCode[] };
      return (link = oobCodes.findLast((c) => c.email === email && c.requestType === "EMAIL_SIGNIN")?.oobLink);
    })
    .toBeTruthy();
  return link!;
}

export async function signInAsHost(page: Page): Promise<void> {
  const email = `host-${crypto.randomUUID()}@example.test`;
  await page.goto("/host");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await signInLink(email));
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();
}

export type Created = { gameId: string; code: string; invite: string };

/** From the signed-in host page: create, read the share sheet, and open the lobby. */
export async function createGame(page: Page, hostName: string, { target }: { target?: number } = {}): Promise<Created> {
  await page.getByLabel("Your name").fill(hostName);
  if (target !== undefined) await page.getByLabel("Score target").selectOption(String(target));
  await page.getByRole("button", { name: "Create game" }).click();
  const sheet = page.getByRole("dialog", { name: "Your game is ready" });
  const code = (await sheet.locator("strong").textContent())!.trim();
  const invite = (await sheet.getByText(/\/g\/[A-Za-z0-9]{20}/).textContent())!.match(/http\S+/)![0];
  await sheet.getByRole("button", { name: "Open the lobby" }).click();
  await expect(page.locator(LOBBY)).toBeVisible();
  return { gameId: new URL(invite).pathname.split("/")[2]!, code, invite };
}

/** Past the one-time "Save your personal link" sheet, into the lobby. */
async function reachLobby(page: Page): Promise<void> {
  await page.getByRole("dialog", { name: "Save your personal link" }).getByRole("button", { name: "Continue" }).click({ timeout: JOIN_BUDGET_MS });
  await expect(page.locator(LOBBY)).toBeVisible({ timeout: JOIN_BUDGET_MS });
}

export async function joinByCode(page: Page, code: string, name: string): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Room code").fill(code);
  await page.getByLabel("Your name").fill(name);
  const started = Date.now();
  await page.getByRole("button", { name: "Join game" }).click();
  await reachLobby(page);
  expect(Date.now() - started).toBeLessThan(JOIN_BUDGET_MS);
}

export async function joinByLink(page: Page, invite: string, name: string): Promise<void> {
  await page.goto(invite);
  await page.getByLabel("Your name").fill(name);
  const started = Date.now();
  await page.getByRole("button", { name: `Join as ${name}` }).click();
  await reachLobby(page);
  expect(Date.now() - started).toBeLessThan(JOIN_BUDGET_MS);
}

/**
 * The seats-first players contract (#209): one `Seats at the table` list, its nameplates in join order, and the viewer's
 * sr-only "(you)" marker stripped. A host's separate `Players` roster is not part of this contract.
 */
export async function expectPlayers(page: Page, names: string[]): Promise<void> {
  const seats = page.getByRole("list", { name: "Seats at the table" });
  await expect(seats).toHaveCount(1);
  await expect
    .poll(() => seats.locator("[data-seat-name]").evaluateAll((els) => els.map((el) => (el.textContent ?? "").replace(/ \(you\)$/, ""))), { timeout: 30_000 })
    .toEqual(names);
}

export async function personalLink(page: Page, screen = LOBBY): Promise<string> {
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Copy personal link" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole("link", { name: "Back to the game" }).click();
  await expect(page.locator(screen)).toBeVisible();
  return link;
}

/** Write the first round's ten red cards (a pack supplies every green card), then finish (E1/E3 only need the round loop to start). */
export async function writeCards(page: Page, text: (i: number) => string = (i) => `Red card ${i}`): Promise<void> {
  await expect(page.locator('[data-screen="write"]')).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(text(i));
  }
  // The last fill leaves focus in its row, so the blur flush never runs and the final debounce races the previous save.
  // A player leaves the field before tapping Finish; mirror that, then wait for the server count to reach zero.
  await page.keyboard.press("Tab");
  await expect(page.getByText(/^Still to go: 0 red$/)).toBeVisible({ timeout: 30_000 });
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

/** From the lobby or a round header: the host's console. */
export async function openHostConsole(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Host console" }).first().click();
  await expect(page.locator(HOST_CONSOLE)).toBeVisible();
}

/** The C1/WC15 fixture: all four key families for one game, plus another game's keys that must survive. */
export async function seedGameKeys(page: Page, gameId: string, otherId: string): Promise<void> {
  await page.evaluate(({ gameId, otherId }) => {
    localStorage.setItem(`dc.draft.${gameId}`, "draft");
    localStorage.setItem(`dc.votes.${gameId}`, "votes");
    sessionStorage.setItem(`dc.sel.${gameId}.1`, "sel");
    sessionStorage.setItem(`dc.intent.${gameId}.host`, "intent");
    localStorage.setItem(`dc.draft.${otherId}`, "keep");
    localStorage.setItem(`dc.votes.${otherId}`, "keep");
    sessionStorage.setItem(`dc.sel.${otherId}.1`, "keep");
    sessionStorage.setItem(`dc.intent.${otherId}.host`, "keep");
  }, { gameId, otherId });
}

export async function gameKeys(page: Page, gameId: string): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate((gameId) => {
    const ours = (key: string) => key === `dc.draft.${gameId}` || key === `dc.votes.${gameId}` || key.startsWith(`dc.sel.${gameId}.`) || key.startsWith(`dc.intent.${gameId}.`);
    return {
      local: Object.keys(localStorage).filter(ours).sort(),
      session: Object.keys(sessionStorage).filter(ours).sort(),
    };
  }, gameId);
}

/** Holds a visible result toast open with the pointer over it (LLD 7 section 7.1, #191), moving no focus. */
export async function hoverResult(page: Page, timeout = 30_000): Promise<void> {
  const result = page.locator("[data-result]");
  await expect(result).toBeVisible({ timeout });
  await result.hover();
}

/** Focuses the result toast's Dismiss so the countdown pauses while a slow scan or geometry check runs. */
export async function holdResult(page: Page, timeout = 30_000): Promise<Locator> {
  const result = page.locator("[data-result]");
  await expect(result).toBeVisible({ timeout });
  await result.getByRole("button", { name: "Dismiss" }).focus();
  return result;
}

/** Dismiss the result (toast or Over's inline panel) if it is showing; an already auto-dismissed toast is success too. */
export async function dismissResult(page: Page): Promise<void> {
  const panel = page.locator("[data-result]");
  if (!(await panel.isVisible().catch(() => false))) return;
  try {
    await panel.getByRole("button", { name: "Dismiss" }).click({ timeout: 1000 });
  } catch (error) {
    // Only the auto-dismiss race is tolerable: the click failed because the toast detached/got hidden under it. A
    // covered or broken Dismiss while the panel is still attached must fail loudly.
    if (await panel.count()) throw error;
  }
  await expect(panel).toHaveCount(0, { timeout: 4000 });
}

/** The remembered-games registry entry (IndexedDB `dc/games`), or null when cleanup removed it. */
export async function registryEntry(page: Page, gameId: string): Promise<unknown | null> {
  return page.evaluate((gameId) => new Promise((resolve) => {
    const req = indexedDB.open("dc", 1);
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("games")) return resolve(null);
      const get = db.transaction("games", "readonly").objectStore("games").get(gameId);
      get.onerror = () => resolve(null);
      get.onsuccess = () => resolve(get.result ?? null);
    };
  }), gameId);
}

