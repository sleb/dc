import { test as base, expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { clearFirestore } from "./game";

export { expect };

/** Skip the test outside `project`: a test that sets its own viewport would otherwise repeat the same run in both projects. */
export function onlyInProject(testInfo: TestInfo, project: "desktop" | "pixel", why: string): void {
  test.skip(testInfo.project.name !== project, why);
}

/** Declare that a test runs in both projects and why the desktop and phone viewports can fail differently (TT6). */
export function bothProjects(testInfo: TestInfo, why: string): void {
  if (why.trim() === "") throw new Error("bothProjects requires a non-empty viewport reason");
  testInfo.annotations.push({ type: "viewport-reason", description: why });
}

const LOCAL = new Set(["127.0.0.1", "localhost"]);

/**
 * Every context of a test is guarded: a request to anything but this machine is aborted and fails the test (an
 * `--mode emulator` build that missed an emulator would otherwise call a real service), and so does an uncaught page error.
 */
export const test = base.extend<{ guard: (context: BrowserContext) => Promise<void>; device: () => Promise<Page> }>({
  /** A page of its own browser profile: another person's phone. */
  device: async ({ browser, guard }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      contexts.push(context);
      await guard(context);
      return context.newPage();
    });
    await Promise.all(contexts.map((c) => c.close()));
  },
  guard: [
    async ({ context }, use) => {
      const outbound: string[] = [];
      const errors: string[] = [];
      const guard = async (c: BrowserContext) => {
        c.on("weberror", (e) => errors.push(e.error().message));
        await c.route(
          (url) => (url.protocol === "http:" || url.protocol === "https:") && !LOCAL.has(url.hostname),
          (route) => {
            const url = new URL(route.request().url());
            // Firestore asks this when its stream errors, to tell "offline" apart; aborted like the rest, but not a fault.
            if (!(url.hostname === "www.google.com" && url.pathname === "/images/cleardot.gif")) outbound.push(url.host);
            return route.abort();
          },
        );
      };
      await clearFirestore();
      await guard(context);
      await use(guard);
      expect(outbound, "requests that left this machine").toEqual([]);
      expect(errors, "uncaught page errors").toEqual([]);
    },
    { auto: true },
  ],
});
