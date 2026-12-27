import { expect, onlyInProject, test } from "./support/fixtures";

// The harness itself: the built app reaches the Functions emulator (with an App Check token, which it demands) and nothing
// else. A well-formed rejoin link for a game that does not exist gets the server's own NOT_FOUND.
test("a dead rejoin link is answered by the emulator", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the build-to-emulator harness check is viewport-neutral");
  await page.goto(`/g/${"A".repeat(20)}#k=${"b".repeat(22)}`);
  await expect(page.getByText("This link doesn't work any more. Ask the host for a new one.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
});
