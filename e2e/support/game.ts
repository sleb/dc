// What the specs do with the app, by what a person sees. The emulators' REST APIs stand in for the inbox and a clean slate.
import { expect, type Page } from "@playwright/test";

const PROJECT = "demo-deepcuts";
export const LOBBY = '[data-screen="lobby"]';
/** E1: a join reaches the lobby within this. */
export const JOIN_BUDGET_MS = 10_000;

/** Every document, so that rate-limit counters (the sign-in email one is per IP) do not build up on a long-running emulator. */
export async function clearFirestore(): Promise<void> {
  const res = await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  if (!res.ok) throw new Error(`clearing Firestore: ${res.status}`);
}

type OobCode = { email: string; requestType: string; oobLink: string };

async function signInLink(email: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(async () => {
      const res = await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/oobCodes`);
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

export async function expectPlayers(page: Page, names: string[]): Promise<void> {
  await expect(page.getByRole("list", { name: "Players" }).locator("[data-name]")).toHaveText(names);
}

export async function personalLink(page: Page, screen = LOBBY): Promise<string> {
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Copy personal link" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole("link", { name: "Back to the game" }).click();
  await expect(page.locator(screen)).toBeVisible();
  return link;
}
