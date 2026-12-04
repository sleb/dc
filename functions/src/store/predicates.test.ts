import { describe, expect, test } from "bun:test";
import { isDeleting, isLivePhase, LIVE_PHASES } from "./predicates";

// The two predicates that decide whether a game is live (ST8) and whether it is being deleted (LLD 3 6.4). They are
// deliberately total over raw documents, so the identity modules and the list mapper share one definition.
describe("isLivePhase", () => {
  test("LOBBY, WRITING and PLAYING are live; FINISHED and ENDED are not", () => {
    expect([...LIVE_PHASES].sort()).toEqual(["LOBBY", "PLAYING", "WRITING"]);
    expect(isLivePhase("LOBBY")).toBe(true);
    expect(isLivePhase("WRITING")).toBe(true);
    expect(isLivePhase("PLAYING")).toBe(true);
    expect(isLivePhase("FINISHED")).toBe(false);
    expect(isLivePhase("ENDED")).toBe(false);
  });
});

describe("isDeleting", () => {
  test("is true only when a store map carries a non-null deleting marker", () => {
    expect(isDeleting(null)).toBe(false);
    expect(isDeleting(undefined)).toBe(false);
    expect(isDeleting({})).toBe(false);
    expect(isDeleting({ store: null })).toBe(false);
    expect(isDeleting({ store: {} })).toBe(false);
    expect(isDeleting({ store: { deleting: null } })).toBe(false);
    expect(isDeleting({ store: { deleting: undefined } })).toBe(false);
    expect(isDeleting({ store: { deleting: { at: 1, by: "u" } } })).toBe(true);
  });

  test("accepts a raw Firestore document body", () => {
    expect(isDeleting({ phase: "LOBBY", store: { deleting: { at: 1, by: "u" } } })).toBe(true);
  });
});
