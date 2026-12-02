import { describe, expect, test } from "bun:test";
import { spectateBody } from "./spectate";

// V22's pure half (LLD 4 section 7, section 12.2; ID10): `available` and `vote` from one read, unknown and deleting are
// indistinguishable from spectators-off, and vote requires available AND People's Choice AND spectators.vote.

const game = (over: { spectators?: { enabled: boolean; vote: boolean }; peoplesChoice?: boolean; deleting?: boolean } = {}) =>
  ({
    settings: { spectators: over.spectators ?? { enabled: true, vote: true }, variants: { peoplesChoice: over.peoplesChoice ?? true } },
    store: { deleting: over.deleting === true ? { at: 1, by: "h" } : null },
  }) as never;

describe("V22 spectateBody", () => {
  test("the enabled/off x People's-Choice x vote table", () => {
    expect(spectateBody(game())).toEqual({ ok: true, available: true, vote: true });
    expect(spectateBody(game({ peoplesChoice: false }))).toEqual({ ok: true, available: true, vote: false });
    expect(spectateBody(game({ spectators: { enabled: true, vote: false } }))).toEqual({ ok: true, available: true, vote: false });
    expect(spectateBody(game({ spectators: { enabled: false, vote: true } }))).toEqual({ ok: true, available: false, vote: false });
  });

  test("an unknown game and a deleting game are {available:false, vote:false}", () => {
    expect(spectateBody(undefined)).toEqual({ ok: true, available: false, vote: false });
    expect(spectateBody(game({ deleting: true }))).toEqual({ ok: true, available: false, vote: false });
  });
});
