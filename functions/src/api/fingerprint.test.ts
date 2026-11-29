import { describe, expect, test } from "bun:test";
import { fingerprint } from "./fingerprint";

// V3 (LLD 5 section 6.3, API5): the ledger fingerprint is 12 lowercase hex of SHA-256 over the command `type` and a
// canonical payload. It must not depend on object key order at any depth (a retry that reserialised the same intent is
// the same command) and must differ when the type, a value or an array's order differs. The fingerprint is exactly 12
// hex because LLD 3's ledger doc and the replay comparison are pinned to that length.

describe("V3 fingerprint", () => {
  test("is 12 lowercase hex", () => {
    expect(fingerprint("saveDraft", { red: [], green: [] })).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprint("leave", {}).length).toBe(12);
  });

  test("equal across object key order at every depth (the vacuity case)", () => {
    const a = { patch: { variants: { pitch: true, writeIn: false }, profanity: "on" }, note: "x" };
    const b = { note: "x", patch: { profanity: "on", variants: { writeIn: false, pitch: true } } };
    // The same intent serialised by a different client must be the same command.
    expect(fingerprint("updateSettings", a)).toBe(fingerprint("updateSettings", b));
    // The vacuity guard: the two payloads really are different objects in key order.
    expect(Object.keys(a).join(",")).not.toBe(Object.keys(b).join(","));
    expect(Object.keys(a.patch).join(",")).not.toBe(Object.keys(b.patch).join(","));
  });

  test("equal across absent and undefined optionals at every depth", () => {
    expect(fingerprint("confirmSubmission", { cardId: "c_aaaaaaaaaa" })).toBe(fingerprint("confirmSubmission", { cardId: "c_aaaaaaaaaa", pitch: undefined }));
    expect(fingerprint("saveDraft", { red: ["a"], green: [] })).toBe(fingerprint("saveDraft", { red: ["a"], green: [], extra: undefined }));
  });

  test("differs on the type, on a value and on array order", () => {
    const p = { red: ["a", "b"], green: [] };
    expect(fingerprint("saveDraft", p)).not.toBe(fingerprint("finishWriting", p));
    expect(fingerprint("saveDraft", p)).not.toBe(fingerprint("saveDraft", { red: ["a", "c"], green: [] }));
    expect(fingerprint("saveDraft", p)).not.toBe(fingerprint("saveDraft", { red: ["b", "a"], green: [] }));
  });
});
