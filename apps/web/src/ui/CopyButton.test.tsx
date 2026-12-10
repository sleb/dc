import { expect, spyOn, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { fakeServices } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { AnnounceContext, useAnnouncer } from "./announce";
import { CopyButton } from "./CopyButton";
import { LiveRegion } from "./LiveRegion";

const labels = (button: HTMLElement) => [...button.querySelectorAll("span")];
const shown = (button: HTMLElement) => labels(button).find((label) => !label.className.includes("invisible"))?.textContent;
const click = (el: Element) => act(async () => void fireEvent.click(el));
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

function Harness({ children }: { children: ReactNode }) {
  const { message, announce } = useAnnouncer();
  return (
    <AnnounceContext value={announce}>
      {children}
      <LiveRegion>{message}</LiveRegion>
    </AnnounceContext>
  );
}

const deferred = () => {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

// C1 (LLD 7 section 9.2): a successful copy flips the visible label, reverts, and keeps the accessible name.
test("C1 success: one copy, the visible label flips to Copied and reverts, the name stays", async () => {
  const fake = fakeServices();
  const announced: string[] = [];
  const v = await renderWith(
    <AnnounceContext value={(message) => void announced.push(message)}>
      <CopyButton text="BCDF" label="Copy room code" revertAfterMs={30} />
    </AnnounceContext>,
    { fake },
  );
  const button = v.getByRole("button", { name: "Copy room code" });
  await click(button);
  expect(fake.calls("copy")).toEqual([["copy", "BCDF"]]);
  expect(button.getAttribute("aria-label")).toBe("Copy room code");
  expect(shown(button)).toBe("Copied");
  expect(announced).toEqual(["Copied"]);
  await wait(60);
  expect(shown(button)).toBe("Copy room code");
});

// C2: a failed copy says so, persists, stays retryable, and a second click calls copy again.
test("C2 failure: Couldn't copy persists, the button stays enabled, and a second click retries", async () => {
  const fake = fakeServices();
  let attempts = 0;
  fake.services.copy = async () => {
    attempts += 1;
    throw new Error("denied");
  };
  const v = await renderWith(<CopyButton text="BCDF" label="Copy room code" revertAfterMs={20} />, { fake });
  const button = v.getByRole("button", { name: "Copy room code" }) as HTMLButtonElement;
  await click(button);
  expect(attempts).toBe(1);
  expect(shown(button)).toBe("Couldn't copy");
  expect(button.disabled).toBe(false);
  await wait(40);
  expect(shown(button)).toBe("Couldn't copy");
  await click(button);
  expect(attempts).toBe(2);
});

// C3: the three labels share one grid cell, so the button's width cannot change; inactive labels are invisible.
test("C3 the three labels share one grid cell, inactive ones are invisible, and the name is the base label", async () => {
  const v = await renderWith(<CopyButton text="BCDF" label="Copy room code" />);
  const button = v.getByRole("button", { name: "Copy room code" });
  expect(button.className).toContain("grid");
  const all = labels(button);
  expect(all.map((label) => label.textContent)).toEqual(["Copy room code", "Copied", "Couldn't copy"]);
  for (const label of all) {
    expect(label.className).toContain("col-start-1");
    expect(label.className).toContain("row-start-1");
  }
  expect(all.map((label) => label.className.includes("invisible"))).toEqual([false, true, true]);
});

// C4: an unmount before the revert clears the timer instead of updating an unmounted control.
test("C4 unmounting before the revert clears the timer", async () => {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const ids: unknown[] = [];
  const cleared: unknown[] = [];
  const setSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
    const id = realSet(fn, ms, ...args);
    if (ms === 5000) ids.push(id);
    return id;
  }) as typeof setTimeout);
  const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id: ReturnType<typeof setTimeout>) => {
    cleared.push(id);
    realClear(id as unknown as Parameters<typeof realClear>[0]);
  }) as typeof clearTimeout);
  try {
    const v = await renderWith(<CopyButton text="BCDF" label="Copy room code" revertAfterMs={5000} />);
    await click(v.getByRole("button", { name: "Copy room code" }));
    expect(ids).toHaveLength(1);
    v.unmount();
    expect(cleared).toContain(ids[0]);
  } finally {
    setSpy.mockRestore();
    clearSpy.mockRestore();
  }
});

// C5: overlapping copies are tied to the latest click; a stale result never wins.
test("C5 a stale failure never overwrites a newer success", async () => {
  const fake = fakeServices();
  const pending: ReturnType<typeof deferred>[] = [];
  fake.services.copy = () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  };
  const v = await renderWith(<Harness><CopyButton text="BCDF" label="Copy room code" revertAfterMs={5000} /></Harness>, { fake });
  const button = v.getByRole("button", { name: "Copy room code" });
  const region = () => v.container.querySelector('[aria-live="polite"].sr-only')?.textContent;
  await click(button);
  await click(button);
  expect(pending).toHaveLength(2);
  // The latest click succeeds first; the older click then fails.
  await act(async () => {
    pending[1]!.resolve();
    await Promise.resolve();
  });
  await v.settle();
  expect(shown(button)).toBe("Copied");
  expect(region()).toBe("Copied");
  await act(async () => {
    pending[0]!.reject(new Error("slow"));
    await Promise.resolve();
  });
  await v.settle();
  expect(shown(button)).toBe("Copied");
  expect(region()).toBe("Copied");
});

test("C5 a stale success never overwrites a newer failure", async () => {
  const fake = fakeServices();
  const pending: ReturnType<typeof deferred>[] = [];
  fake.services.copy = () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  };
  const v = await renderWith(<Harness><CopyButton text="BCDF" label="Copy room code" revertAfterMs={5000} /></Harness>, { fake });
  const button = v.getByRole("button", { name: "Copy room code" });
  const region = () => v.container.querySelector('[aria-live="polite"].sr-only')?.textContent;
  await click(button);
  await click(button);
  expect(pending).toHaveLength(2);
  // The latest click fails first; the older click then succeeds.
  await act(async () => {
    pending[1]!.reject(new Error("fast"));
    await Promise.resolve();
  });
  await v.settle();
  expect(shown(button)).toBe("Couldn't copy");
  expect(region()).toBe("Try again.");
  await act(async () => {
    pending[0]!.resolve();
    await Promise.resolve();
  });
  await v.settle();
  expect(shown(button)).toBe("Couldn't copy");
  expect(region()).toBe("Try again.");
});
