import { beforeEach, describe, expect, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { dismissSv, raiseSv, resetVersion, setNeedRefresh, setOfflineReady } from "./version";
import { UpdateBanner } from "./UpdateBanner";

// A5/A6 (WC11, LLD 7 sections 8.4 and 8.5): the one banner shows a soft version, an update and an offline-ready note,
// its Reload asks the worker to activate and reloads, and a dismiss is remembered per version.
beforeEach(resetVersion);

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

  test("offline-ready is a note, not an alert", async () => {
    const v = render(<UpdateBanner check={() => {}} />);
    await act(async () => setOfflineReady(true));
    expect(v.getByRole("status").textContent).toContain("Ready to work offline");
  });

  test("the offline-ready note clears after it has been shown", async () => {
    const v = render(<UpdateBanner check={() => {}} offlineNoteMs={10} />);
    await act(async () => setOfflineReady(true));
    expect(v.getByRole("status").textContent).toContain("Ready to work offline");
    await waitFor(() => expect(v.queryByRole("status")).toBeNull());
  });
});
