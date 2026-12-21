import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { dismissSv, raiseSv, resetVersion, setNeedRefresh, setOfflineReady } from "./version";
import { UpdateBanner } from "./UpdateBanner";

// A5/A6 (WC11, LLD 7 sections 8.4 and 8.5): the one banner shows a soft version, an update and an offline-ready note,
// its Reload asks the worker to activate and reloads, and a dismiss is remembered per version. The offline-ready note is
// a fixed top-centre toast overlay outside flow; the soft and update banners stay in flow.
beforeEach(resetVersion);

const classesOf = (el: Element) => [...el.classList].sort();

describe("UpdateBanner (A5/A6, LLD 7 sections 8.4 and 8.5)", () => {
  test("a higher sv shows the soft banner and asks the registration to check", async () => {
    let checked = 0;
    const v = render(<UpdateBanner check={() => void checked++} />);
    await act(async () => raiseSv(CONTRACT_V + 1));
    expect(v.getByRole("status").textContent).toContain("New version available");
    expect(checked).toBeGreaterThan(0);
    await act(async () => fireEvent.click(v.getByRole("button", { name: "Dismiss" })));
    expect(v.queryByRole("status")).toBeNull();
  });

  test("a later higher sv shows again after a dismissal", async () => {
    const v = render(<UpdateBanner check={() => {}} />);
    await act(async () => raiseSv(CONTRACT_V + 1));
    await act(async () => dismissSv());
    expect(v.queryByRole("status")).toBeNull();
    await act(async () => raiseSv(CONTRACT_V + 2));
    expect(v.getByRole("status").textContent).toContain("New version available");
  });

  test("the worker's update prompt reloads through the update function", async () => {
    let updates = 0;
    const v = render(<UpdateBanner check={() => {}} update={() => (updates++, Promise.resolve())} />);
    await act(async () => setNeedRefresh(true));
    expect(v.getByRole("status").textContent).toContain("Update available");
    await act(async () => fireEvent.click(v.getByRole("button", { name: "Reload" })));
    expect(updates).toBe(1);
  });

  test("offline-ready is a fixed top-centre toast overlay outside flow and takes no taps", async () => {
    const v = render(<UpdateBanner check={() => {}} />);
    await act(async () => setOfflineReady(true));
    const status = v.getByRole("status");
    expect(status.textContent).toBe("Ready to work offline");
    expect(v.queryByRole("alert")).toBeNull();
    const panel = v.container.querySelector("[data-offline-note]")!;
    expect(panel).not.toBeNull();
    expect(panel).toBe(status);
    expect(v.container.querySelector("[data-update-banner]")).toBeNull();
    const layer = panel.parentElement!;
    expect(classesOf(layer)).toEqual(
      ["fixed", "flex", "inset-x-0", "justify-center", "p-3", "pointer-events-none", "top-0", "z-40"].sort(),
    );
    expect(classesOf(panel)).toEqual(
      ["bg-bg", "border", "border-muted", "p-3", "pointer-events-none", "rounded-lg", "shadow-lg", "text-fg"].sort(),
    );
  });

  test("the offline-ready note clears after it has been shown", async () => {
    const v = render(<UpdateBanner check={() => {}} offlineNoteMs={10} />);
    await act(async () => setOfflineReady(true));
    expect(v.getByRole("status").textContent).toContain("Ready to work offline");
    await waitFor(() => expect(v.queryByRole("status")).toBeNull());
  });

  test("the default offline-ready note clears after 8 s", async () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    let scheduled: (() => void) | undefined;
    let delay: number | undefined;
    const setSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (scheduled === undefined && ms === 8_000) {
        scheduled = fn;
        delay = ms;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSet(fn, ms, ...args);
    }) as typeof setTimeout);
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id: ReturnType<typeof setTimeout>) => {
      if ((id as unknown) === 1) return;
      realClear(id as unknown as Parameters<typeof realClear>[0]);
    }) as typeof clearTimeout);
    try {
      const v = render(<UpdateBanner check={() => {}} />);
      await act(async () => setOfflineReady(true));
      expect(v.getByRole("status").textContent).toBe("Ready to work offline");
      expect(delay).toBe(8_000);
      await act(async () => scheduled!());
      expect(v.queryByRole("status")).toBeNull();
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  test("soft and update banners stay in flow and take precedence over the offline note", async () => {
    const expectInFlow = (container: HTMLElement) => {
      const banner = container.querySelector("[data-update-banner]");
      expect(banner).not.toBeNull();
      expect(classesOf(banner!)).toEqual(
        ["flex", "flex-wrap", "gap-2", "items-center", "justify-between", "max-w-xl", "mx-auto", "px-4", "py-2", "text-sm", "w-full"].sort(),
      );
      expect(classesOf(banner!).filter((name) => name === "fixed" || name === "absolute" || name === "sticky")).toEqual([]);
    };
    const v = render(<UpdateBanner check={() => {}} />);
    await act(async () => {
      setOfflineReady(true);
      raiseSv(CONTRACT_V + 1);
    });
    expect(v.getByRole("status").textContent).toBe("New version available");
    expectInFlow(v.container);
    expect(v.container.querySelector("[data-offline-note]")).toBeNull();

    await act(async () => setNeedRefresh(true));
    expect(v.getByRole("status").textContent).toBe("Update available - Reload");
    expectInFlow(v.container);
    expect(v.container.querySelector("[data-offline-note]")).toBeNull();
  });
});
