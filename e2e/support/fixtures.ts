import { test as base, expect, type BrowserContext } from "@playwright/test";

export { expect };

const LOCAL = new Set(["127.0.0.1", "localhost"]);

/**
 * Every context of a test is guarded: a request to anything but this machine is aborted and fails the test (an
 * `--mode emulator` build that missed an emulator would otherwise call a real service), and so does an uncaught page error.
 */
export const test = base.extend<{ guard: (context: BrowserContext) => Promise<void> }>({
  guard: [
    async ({ context }, use) => {
      const outbound: string[] = [];
      const errors: string[] = [];
      const guard = async (c: BrowserContext) => {
        c.on("weberror", (e) => errors.push(e.error().message));
        await c.route(
          (url) => (url.protocol === "http:" || url.protocol === "https:") && !LOCAL.has(url.hostname),
          (route) => (outbound.push(new URL(route.request().url()).host), route.abort()),
        );
      };
      await guard(context);
      await use(guard);
      expect(outbound, "requests that left this machine").toEqual([]);
      expect(errors, "uncaught page errors").toEqual([]);
    },
    { auto: true },
  ],
});
