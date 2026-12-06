import { describe, expect, test } from "bun:test";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { BlockedScreen } from "./BlockedScreen";
import { OUTDATED_MARKER, OUTDATED_WINDOW_MS, recoverOutdated, reloadForOutdated, type OutdatedDeps } from "./outdatedRecovery";

// §8.5 (WC11): a still-outdated page after one reload unregisters workers, deletes the origin caches and reloads once.

function harness(over: Partial<OutdatedDeps> = {}) {
  const session = memoryStorage();
  const calls: string[] = [];
  let now = 1_000;
  const deps: OutdatedDeps = {
    session,
    now: () => now,
    update: async () => void calls.push("update"),
    registrations: async () => [
      { unregister: async () => (calls.push("unregister-1"), true) },
      { unregister: async () => (calls.push("unregister-2"), true) },
    ],
    cacheNames: async () => ["dc-shell-v1", "other"],
    deleteCache: async (name) => (calls.push(`delete-${name}`), true),
    reload: () => void calls.push("reload"),
    ...over,
  };
  return { session, calls, deps, setNow: (n: number) => (now = n) };
}

describe("outdated recovery (LLD 7 section 8.5)", () => {
  test("the first reload asks the worker to update, sets the marker and reloads", async () => {
    const h = harness();
    await reloadForOutdated(h.deps);
    expect(h.calls).toEqual(["update", "reload"]);
    expect(h.session.get(OUTDATED_MARKER)).toBe("1000");
  });

  test("a block that recurs after the reload tears down workers and caches, then reloads once", async () => {
    const h = harness();
    h.session.set(OUTDATED_MARKER, "1000");
    h.setNow(1_000 + OUTDATED_WINDOW_MS - 1);
    expect(await recoverOutdated(h.deps)).toBe("teardown");
    expect(h.calls).toEqual(["unregister-1", "unregister-2", "delete-dc-shell-v1", "delete-other", "reload"]);
    expect(h.session.get(OUTDATED_MARKER)).toBeNull();
  });

  test("no marker, or a stale one, does nothing", async () => {
    const none = harness();
    expect(await recoverOutdated(none.deps)).toBe("none");
    expect(none.calls).toEqual([]);

    const stale = harness();
    stale.session.set(OUTDATED_MARKER, "1000");
    stale.setNow(1_000 + OUTDATED_WINDOW_MS + 1);
    expect(await recoverOutdated(stale.deps)).toBe("none");
    expect(stale.calls).toEqual([]);
    expect(stale.session.get(OUTDATED_MARKER)).toBeNull();
  });

  test("the outdated screen runs the fallback on mount and its Reload button asks the worker to update", async () => {
    let recovered = 0;
    let reloaded = 0;
    const v = render(
      <BlockedScreen
        reason="outdated"
        recovery={async () => { recovered++; }}
        reload={() => { reloaded++; }}
      />,
    );
    await waitFor(() => expect(recovered).toBe(1));
    fireEvent.click(v.getByRole("button", { name: "Reload" }));
    expect(reloaded).toBe(1);
  });
});