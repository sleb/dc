import { defineConfig, devices } from "@playwright/test";

// The end-to-end suite (LLD 7 section 11.2): Chromium only, desktop and a phone, against the Auth, Firestore and Functions
// emulators (`bun run test:e2e` starts them) and `vite preview` of an `--mode emulator` build. The preview port is the one
// `APP_ORIGIN` names in `functions/.env.demo-deepcuts`, so the links the server mints open this build.
const ORIGIN = "http://127.0.0.1:5002";

export default defineConfig({
  testDir: "e2e",
  // One game at a time: the specs share one emulator, and the per-IP rate buckets with it.
  workers: 1,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  // The functions emulator starts each function on its first call.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: ORIGIN, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 720 } } },
    { name: "pixel", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "bun run --cwd apps/web vite preview --mode emulator --host 127.0.0.1 --port 5002 --strictPort",
    url: ORIGIN,
    reuseExistingServer: false,
  },
});
