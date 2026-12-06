import { beforeEach, describe, expect, test } from "bun:test";
import { CONTRACT_V } from "@dc/contracts";
import { dismissSv, raiseSv, resetVersion, versionStore } from "./version";

// A5 (WC11, LLD 7 section 8.5): a response `sv` above ours raises one soft banner, an equal or lower one does not, a
// dismissal does not hide a later higher version, and a null/absent `sv` can never crash the client.
beforeEach(resetVersion);

describe("soft version gate (A5, LLD 7 section 8.5)", () => {
  test("a higher sv raises the banner", () => {
    raiseSv(CONTRACT_V + 1);
    expect(versionStore.get().soft).toBe(CONTRACT_V + 1);
  });

  test("an equal or lower sv leaves it alone", () => {
    for (const sv of [CONTRACT_V, CONTRACT_V - 1, 1]) raiseSv(sv);
    expect(versionStore.get().soft).toBeNull();
  });

  test("dismissing hides that version but not a later higher one", () => {
    raiseSv(CONTRACT_V + 1);
    dismissSv();
    expect(versionStore.get().soft).toBeNull();
    raiseSv(CONTRACT_V + 1);
    expect(versionStore.get().soft).toBeNull();
    raiseSv(CONTRACT_V + 2);
    expect(versionStore.get().soft).toBe(CONTRACT_V + 2);
  });

  test("null, undefined and non-numeric values are ignored", () => {
    for (const value of [null, undefined, "9", {}, Number.NaN]) raiseSv(value as never);
    expect(versionStore.get().soft).toBeNull();
  });
});
