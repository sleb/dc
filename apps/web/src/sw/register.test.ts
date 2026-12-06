import { beforeEach, describe, expect, test } from "bun:test";
import { resetVersion, versionStore } from "../app/version";
import { announceWaiting, startUpdateChecks, UPDATE_CHECK_MS } from "./register";

// A6 (LLD 7 section 8.4): a worker already waiting at load is announced, and a long-lived tab checks for an update on
// visibilitychange at most hourly.
beforeEach(resetVersion);

const worker = (state: ServiceWorkerState) => ({ state }) as ServiceWorker;

describe("register (A6, LLD 7 section 8.4)", () => {
  test("a worker already waiting at load raises the update banner", () => {
    announceWaiting({ waiting: worker("installed") });
    expect(versionStore.get().needRefresh).toBe(true);
  });

  test("no waiting worker announces nothing", () => {
    announceWaiting({ waiting: null });
    expect(versionStore.get().needRefresh).toBe(false);
  });

  test("visibility checks update at most hourly", async () => {
    let calls = 0;
    let now = 0;
    let visible = true;
    const listeners = new Set<() => void>();
    const doc = {
      get visibilityState() {
        return visible ? "visible" : "hidden";
      },
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    };
    const stop = startUpdateChecks({ update: async () => (void calls++, {} as ServiceWorkerRegistration) }, { doc: doc as unknown as Document, now: () => now, intervalMs: 1000 });
    const fire = async () => {
      for (const cb of [...listeners]) cb();
      await Promise.resolve();
    };

    visible = false;
    now = 500;
    await fire();
    expect(calls).toBe(0);
    visible = true;
    now = 1200;
    await fire();
    expect(calls).toBe(1);
    now = 1500;
    await fire();
    expect(calls).toBe(1);
    now = 2400;
    await fire();
    expect(calls).toBe(2);
    expect(UPDATE_CHECK_MS).toBe(3_600_000);
    stop();
    expect(listeners.size).toBe(0);
  });
});