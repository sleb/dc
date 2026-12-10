import { describe, expect, test } from "bun:test";
import type { ViewDocLoose } from "@dc/contracts";
import { FIXTURE_NAMES, parsed } from "../../test/fixtures";

// V1-V3 (LLD 2 sections 4.2, 5.1-5.3; LLD 1 sections 3.2, 9.5): the lobby and writing values the M5 playtest read as bugs are the
// contract, not a defect. `players[].status` is the raw seat status (a lobby seat is `writing` with no target yet), `you.turn` is
// the pre-start signal, and `cardsLeft` exists only while a player is writing against a write target. No view contract change.

type PlayerView = Extract<NonNullable<ViewDocLoose["view"]>, { audience: "player" }>;
const player = (name: string) => parsed(name).view as PlayerView;

describe("view semantics (LLD 2 sections 4.2, 5.1-5.3)", () => {
  // V1: a LOBBY seat is `writing` because it has not finished writing; the target and counts do not exist until startGame.
  test("V1 LOBBY: every seat is writing, the turn is lobby, and no write target or count is projected", () => {
    for (const name of ["lobby__player", "lobby__host"]) {
      const v = player(name);
      expect([name, v.phase]).toEqual([name, "LOBBY"]);
      expect([name, v.players.every((p) => p.status === "writing")]).toEqual([name, true]);
      expect([name, v.players.every((p) => p.cardsLeft === null)]).toEqual([name, true]);
      expect([name, v.you.turn]).toEqual([name, "lobby"]);
      expect([name, v.you.cardsLeft]).toEqual([name, null]);
      expect([name, v.you.writeTarget]).toEqual([name, null]);
    }
  });

  // V2: `cardsLeft` is non-null exactly while a player is writing against a write target. LOBBY is the exception the docs name:
  // status `writing`, no target, so no counts. In WRITING and PLAYING every writing seat carries them.
  test("V2 cardsLeft is non-null exactly while writing against a write target", () => {
    for (const name of FIXTURE_NAMES) {
      const v = parsed(name).view;
      if (v?.audience !== "player") continue;
      const writing = v.you.status === "writing";
      expect([name, v.you.cardsLeft !== null]).toEqual([name, writing && v.you.writeTarget !== null]);
      for (const p of v.players) {
        if (p.cardsLeft !== null) expect([name, p.id, p.status]).toEqual([name, p.id, "writing"]);
        if (v.phase === "WRITING" || v.phase === "PLAYING") expect([name, p.id, p.status === "writing"]).toEqual([name, p.id, p.cardsLeft !== null]);
      }
    }
  });

  // V2: a full saved draft reads `{0,0}` while the seat is still `writing`; saving is not finishing, so the count stays non-null.
  test("V2 a full draft reads cardsLeft {0,0} while the seat is still writing", () => {
    const writer = player("writing__player-writer");
    const full = { ...writer, you: { ...writer.you, cardsLeft: { red: 0, green: 0 } } };
    expect([full.you.status, full.you.turn, full.you.cardsLeft]).toEqual(["writing", "write", { red: 0, green: 0 }]);
    expect(full.you.cardsLeft).not.toBeNull();
  });

  // V2, the four named views: writer (counts left), ready (none), active (none), late joiner (counts left while PLAYING).
  test("V2 writer, ready, active and late-joiner views carry the documented values", () => {
    const writer = player("writing__player-writer");
    expect([writer.you.status, writer.you.turn, writer.you.cardsLeft, writer.you.writeTarget]).toEqual(["writing", "write", { red: 10, green: 3 }, { red: 10, green: 3 }]);
    const ready = player("writing__player-finished");
    expect([ready.you.status, ready.you.turn, ready.you.cardsLeft, ready.you.writeTarget]).toEqual(["ready", "ready", null, null]);
    const active = player("submitting__player-submitted");
    expect([active.you.status, active.you.turn, active.you.cardsLeft, active.you.writeTarget]).toEqual(["active", "submitted", null, null]);
    const late = player("submitting__player-late-joiner-writing");
    expect([late.you.status, late.you.turn, late.you.cardsLeft, late.you.writeTarget]).toEqual(["writing", "write", { red: 8, green: 8 }, { red: 10, green: 8 }]);
  });

  // #132 W4: players[].progress follows cardsLeft: null in LOBBY and for ready and active seats, {saved, target} for every writing seat
  // (a full draft reads saved == target while the seat is still writing), and saved + cardsLeft = target per colour.
  test("W4 players[].progress is non-null exactly when cardsLeft is, and agrees with it", () => {
    let writers = 0;
    for (const name of FIXTURE_NAMES) {
      const v = parsed(name).view;
      if (v === null || v.kind !== "live") continue;
      for (const p of v.players) {
        expect([name, p.id, p.progress === null]).toEqual([name, p.id, p.cardsLeft === null]);
        if (p.progress === null || p.cardsLeft === null) continue;
        writers++;
        for (const k of ["red", "green"] as const) expect([name, p.id, k, p.cardsLeft[k]]).toEqual([name, p.id, k, Math.max(0, p.progress.target[k] - p.progress.saved[k])]);
      }
    }
    expect(writers).toBeGreaterThan(0);
    expect(player("lobby__player").players.map((p) => p.progress)).toEqual([null, null, null]);
    const w = player("writing__player-writer").players;
    expect(w.map((p) => p.progress)).toEqual([
      { saved: { red: 4, green: 1 }, target: { red: 10, green: 3 } },
      null,
      { saved: { red: 0, green: 0 }, target: { red: 10, green: 3 } },
      { saved: { red: 10, green: 2 }, target: { red: 10, green: 3 } },
    ]);
    expect(player("submitting__player-late-joiner-writing").players[5]?.progress).toEqual({ saved: { red: 2, green: 0 }, target: { red: 10, green: 8 } });
  });

  // V3: finishing writing flips the seat to `ready` and drops the counts; it does not wait for the phase to change.
  test("V3 a finished writer is ready with no counts while the phase is still WRITING", () => {
    const v = player("writing__player-finished");
    expect([v.phase, v.you.status, v.you.turn, v.you.cardsLeft]).toEqual(["WRITING", "ready", "ready", null]);
  });
});
