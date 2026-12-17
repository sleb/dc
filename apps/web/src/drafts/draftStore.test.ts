import { describe, expect, test } from "bun:test";
import type { Draft } from "@dc/contracts";
import { errorCopy } from "../commands/errorCopy";
import type { Outcome } from "../commands/client";
import { keys, type SafeStorage } from "../lib/storage";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import type { DraftRegion } from "../game/viewReducer";
import { createDraftStore, type DraftStoreDeps } from "./draftStore";
import { merge3 } from "./merge";

const G = "AbCdEfGhIjKlMnOpQrSt";
const empty = (): Draft => ({ red: [], green: [] });
const applied = (draftSeq?: number): Outcome => ({ kind: "applied", replay: false, ...(draftSeq === undefined ? {} : { draftSeq }) });
const rejected = (reason: string, detail?: string): Outcome => ({
  kind: "rejected", reason, ...(detail === undefined ? {} : { detail }), message: { key: errorCopy(reason, detail) },
});
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

type Call = { type: "saveDraft"; payload: Draft } | { type: "finishWriting" };

function harness(opts: { region?: DraftRegion; storage?: SafeStorage; merge?: DraftStoreDeps["merge"] } = {}) {
  const local = opts.storage ?? memoryStorage();
  let now = 0;
  const timers = new Set<{ at: number; cb: () => void }>();
  const calls: Call[] = [];
  const pending: ((o: Outcome) => void)[] = [];
  const merges: [string[], string[], string[]][] = [];
  const deps: DraftStoreDeps = {
    gameId: G,
    local,
    after: (ms, cb) => {
      const t = { at: now + ms, cb };
      timers.add(t);
      return () => void timers.delete(t);
    },
    now: () => now,
    save: (payload) => {
      calls.push({ type: "saveDraft", payload });
      return new Promise<Outcome>((resolve) => pending.push(resolve));
    },
    finish: () => {
      calls.push({ type: "finishWriting" });
      return new Promise<Outcome>((resolve) => pending.push(resolve));
    },
    merge: (base, mine, remote) => {
      merges.push([base, mine, remote]);
      return (opts.merge ?? merge3)(base, mine, remote);
    },
  };
  const store = createDraftStore(deps, opts.region ?? { seq: 0, draft: null });
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await flush();
      const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      now = due.at;
      due.cb();
    }
    now = end;
    await flush();
  };
  const reply = async (outcome: Outcome) => {
    const resolve = pending.shift();
    if (!resolve) throw new Error("no command is waiting for a reply");
    resolve(outcome);
    await flush();
  };
  const mirror = (): unknown => {
    const raw = local.get(keys.draft(G));
    return raw === null ? null : JSON.parse(raw);
  };
  const add = (color: "red" | "green", text: string) => {
    const index = store.add(color);
    store.edit(color, index, text);
    return index;
  };
  return { store, local, calls, pending, merges, advance, reply, mirror, add };
}

// D3 (LLD 7 section 6.3): the own echo is recognised, never merged, and never brings an older text back.
describe("own echo (D3)", () => {
  test("[A] then [B] with the echo before the response, then [C]: the editor never shows A and the final save is [C]", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    expect(h.calls).toEqual([{ type: "saveDraft", payload: { red: ["A"], green: [] } }]);
    h.store.edit("red", 0, "B");
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } }); // the listener echo, response still out
    expect(h.store.get().local.red).toEqual(["B"]); // never A again
    h.store.edit("red", 0, "C");
    await h.reply(applied(1));
    await h.advance(1500);
    expect(h.calls.at(-1)).toEqual({ type: "saveDraft", payload: { red: ["C"], green: [] } });
    expect(h.calls).toHaveLength(2);
    expect(h.merges).toHaveLength(0); // the echo is not a remote edit
  });

  test("the response first, then the echo: the stale echo is ignored and the next save is still [C]", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    h.store.edit("red", 0, "B");
    await h.reply(applied(1));
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } });
    h.store.edit("red", 0, "C");
    await h.advance(1500);
    expect(h.calls.at(-1)).toEqual({ type: "saveDraft", payload: { red: ["C"], green: [] } });
    expect(h.merges).toHaveLength(0);
  });

  test("a count-changing save whose response carries no draftSeq waits for the echo", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    await h.reply(applied()); // no draftSeq: the aggregate changed
    expect(h.store.get().base).toEqual(empty()); // nothing advances without the echo
    h.store.edit("red", 0, "C");
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } });
    expect(h.store.get().base).toEqual({ red: ["A"], green: [] });
    expect(h.merges).toHaveLength(0);
    await h.advance(1500);
    expect(h.calls.at(-1)).toEqual({ type: "saveDraft", payload: { red: ["C"], green: [] } });
  });

  test("the echo first, then a count-changing response with no draftSeq: the flight settles and a buffered remote is released", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } }); // the echo, response still out
    expect(h.store.get().saving).toBe(true);
    h.store.applyRegion({ seq: 2, draft: { red: ["A", "R"], green: [] } }); // a remote snapshot during the flight
    await h.reply(applied()); // no draftSeq: the aggregate changed
    const s = h.store.get();
    expect(s.saving).toBe(false);
    expect(s.local).toEqual({ red: ["A", "R"], green: [] });
    expect(s.base).toEqual({ red: ["A", "R"], green: [] });
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(true);
    await h.advance(5000);
    expect(h.calls).toHaveLength(1); // the buffered edit was adopted, not resaved
  });

  test("a count-changing response first, then the echo: the flight settles and a buffered remote is released", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    await h.reply(applied()); // no draftSeq, the echo is still coming
    expect(h.store.get().saving).toBe(true);
    h.store.applyRegion({ seq: 2, draft: { red: ["A", "R"], green: [] } }); // buffered while sent is held
    expect(h.store.get().saving).toBe(true);
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } }); // the echo
    const s = h.store.get();
    expect(s.saving).toBe(false);
    expect(s.local).toEqual({ red: ["A", "R"], green: [] });
    expect(s.base).toEqual({ red: ["A", "R"], green: [] });
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(true);
    await h.advance(5000);
    expect(h.calls).toHaveLength(1);
  });

  test("a flush while a count-changing save waits for its echo queues instead of overlapping it, and the echo never merges back", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    await h.reply(applied()); // count-changing save: no draftSeq, sent [A] is held until its echo
    h.store.edit("red", 0, "B");
    h.store.flush(); // an input-leave flush before the echo: one in flight, so this must only queue the next save
    await flush();
    expect(h.calls).toHaveLength(1);
    h.store.edit("red", 0, "C");
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } }); // the own echo of [A]
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]).toEqual({ type: "saveDraft", payload: { red: ["C"], green: [] } });
    expect(h.store.get().base).toEqual({ red: ["A"], green: [] });
    expect(h.store.get().local.red).toEqual(["C"]);
    expect(h.merges).toHaveLength(0); // an echo is never treated as a remote edit
    await h.reply(applied(2));
    await h.advance(5000);
    expect(h.calls).toHaveLength(2);
    expect(h.store.get().local.red).toEqual(["C"]);
    expect(h.merges).toHaveLength(0);
  });
});

// D4 (LLD 7 section 6.3): a remote edit that arrives during a flight, above or below the own save's `s`.
describe("remote snapshots during a flight (D4)", () => {
  test("one above s is buffered and merged against sent once s is known", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    h.add("red", "Mine"); // an edit during the flight keeps us dirty
    h.store.applyRegion({ seq: 2, draft: { red: ["A", "R"], green: [] } });
    await h.reply(applied(1)); // our save was seq 1; the remote edit is seq 2, built on A
    expect(h.store.get().base).toEqual({ red: ["A", "R"], green: [] });
    expect(h.store.get().local).toEqual({ red: ["A", "Mine", "R"], green: [] });
    await h.advance(1500);
    expect(h.calls.at(-1)).toEqual({ type: "saveDraft", payload: { red: ["A", "Mine", "R"], green: [] } });
  });

  test("one below s is recovered with merge3(sentFrom, local, remote) while base stays sent and baseSeq stays s", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    h.store.applyRegion({ seq: 3, draft: { red: ["R"], green: [] } });
    await h.reply(applied(5)); // our save landed at seq 5; the buffered snapshot is older
    expect(h.store.get().base).toEqual({ red: ["A"], green: [] });
    expect(h.store.get().baseSeq).toBe(5);
    expect(h.store.get().local).toEqual({ red: ["A", "R"], green: [] });
    await h.advance(1500);
    expect(h.calls.at(-1)).toEqual({ type: "saveDraft", payload: { red: ["A", "R"], green: [] } });
  });

  test("the latest buffered snapshot wins", async () => {
    const h = harness();
    h.add("red", "A");
    await h.advance(1500);
    h.add("red", "Mine");
    h.store.applyRegion({ seq: 2, draft: { red: ["A", "R1"], green: [] } });
    h.store.applyRegion({ seq: 3, draft: { red: ["A", "R2"], green: [] } });
    await h.reply(applied(1));
    expect(h.store.get().base).toEqual({ red: ["A", "R2"], green: [] });
    expect(h.store.get().local).toEqual({ red: ["A", "Mine", "R2"], green: [] });
  });

  test("a save is scheduled only when the merge leaves local different from base", async () => {
    const h = harness({ region: { seq: 1, draft: { red: ["A"], green: [] } } });
    h.store.applyRegion({ seq: 2, draft: { red: ["A"], green: [] } });
    expect(h.store.get().dirty).toBe(false);
    await h.advance(5000);
    expect(h.calls).toEqual([]);
  });
});

// D5 (LLD 7 section 6.3) and D7 (section 6.1): the mirror paints first, unsaved text never drops, old servers never win.
describe("boot and the mirror (D5, D7)", () => {
  const seed = (local: SafeStorage, draft: { red: string[]; green: string[]; base: Draft; baseSeq: number }) => {
    const dirty = JSON.stringify(draft.red) !== JSON.stringify(draft.base.red) || JSON.stringify(draft.green) !== JSON.stringify(draft.base.green);
    local.set(keys.draft(G), JSON.stringify({ ...draft, dirty }));
  };

  test("the mirror's local paints first, before any server region", () => {
    const storage = memoryStorage();
    seed(storage, { red: ["mine"], green: [], base: empty(), baseSeq: 0 });
    const h = harness({ storage });
    expect(h.store.get().local).toEqual({ red: ["mine"], green: [] });
    expect(h.store.get().dirty).toBe(true);
  });

  test("a newer server region merges with merge3 and never drops unsaved mirror text", () => {
    const storage = memoryStorage();
    const base = { red: ["old"], green: [] };
    seed(storage, { red: ["old", "unsaved"], green: [], base, baseSeq: 2 });
    const h = harness({ storage });
    h.store.applyRegion({ seq: 3, draft: { red: ["old", "remote"], green: [] } });
    expect(h.store.get().local).toEqual({ red: ["old", "unsaved", "remote"], green: [] });
    expect(h.store.get().base).toEqual({ red: ["old", "remote"], green: [] });
    expect(h.store.get().baseSeq).toBe(3);
    expect(h.store.get().dirty).toBe(true);
  });

  test("a clean mirror adopts the newer server draft as is", () => {
    const storage = memoryStorage();
    const base = { red: ["old"], green: [] };
    seed(storage, { red: ["old"], green: [], base, baseSeq: 2 });
    const h = harness({ storage, region: { seq: 3, draft: { red: ["server"], green: [] } } });
    expect(h.store.get().local).toEqual({ red: ["server"], green: [] });
    expect(h.store.get().base).toEqual({ red: ["server"], green: [] });
    expect(h.store.get().baseSeq).toBe(3);
    expect(h.store.get().dirty).toBe(false);
  });

  test("an older or equal draftSeq never overwrites the mirror", () => {
    const storage = memoryStorage();
    seed(storage, { red: ["mine"], green: [], base: empty(), baseSeq: 5 });
    const h = harness({ storage });
    h.store.applyRegion({ seq: 5, draft: { red: ["server"], green: [] } });
    expect(h.store.get().local).toEqual({ red: ["mine"], green: [] });
    expect(h.store.get().baseSeq).toBe(5);
  });

  test("a dirty mirror at an equal seq is resaved after resume() and Finish becomes reachable", async () => {
    const storage = memoryStorage();
    seed(storage, { red: ["saved", "typed"], green: [], base: { red: ["saved"], green: [] }, baseSeq: 2 });
    const h = harness({ storage, region: { seq: 2, draft: { red: ["saved"], green: [] } } });
    expect(h.store.get().dirty).toBe(true);
    expect(h.store.get().saving).toBe(false);
    await h.advance(5000);
    expect(h.calls).toEqual([]); // nothing is sent before the view is server-confirmed (WC14)
    h.store.resume();
    h.store.resume(); // a repeated resume does not arm a second save
    await h.advance(1499);
    expect(h.calls).toEqual([]);
    await h.advance(1);
    expect(h.calls).toEqual([{ type: "saveDraft", payload: { red: ["saved", "typed"], green: [] } }]);
    await h.reply(applied(3));
    expect(h.store.get().saving).toBe(false);
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(true);
  });

  test("a dirty mirror merged with a newer region is resaved after resume(), exactly once", async () => {
    const storage = memoryStorage();
    seed(storage, { red: ["old", "unsaved"], green: [], base: { red: ["old"], green: [] }, baseSeq: 2 });
    const h = harness({ storage, region: { seq: 3, draft: { red: ["old", "remote"], green: [] } } });
    expect(h.store.get().local).toEqual({ red: ["old", "unsaved", "remote"], green: [] });
    expect(h.store.get().dirty).toBe(true);
    h.store.resume();
    await h.advance(1499);
    expect(h.calls).toEqual([]);
    await h.advance(1);
    expect(h.calls).toEqual([{ type: "saveDraft", payload: { red: ["old", "unsaved", "remote"], green: [] } }]);
    await h.reply(applied(4));
    await h.advance(5000);
    expect(h.calls).toHaveLength(1);
  });

  test("the mirror holds the documented shape and writes are throttled 300 ms, with a forced write", async () => {
    const h = harness();
    h.store.edit("red", h.store.add("red"), "A");
    await h.advance(299);
    expect(h.mirror()).toBeNull();
    await h.advance(1);
    expect(h.mirror()).toMatchObject({ red: ["A"], green: [], base: empty(), baseSeq: 0, dirty: true });
    h.store.edit("red", 0, "AB");
    await h.advance(500);
    h.store.edit("red", 0, "ABC");
    h.store.persistNow();
    expect(h.mirror()).toMatchObject({ red: ["ABC"] });
  });

  test("a new store over the same storage restores the draft, and an accepted finish clears it", async () => {
    const storage = memoryStorage();
    const first = harness({ storage });
    first.add("red", "A");
    first.store.persistNow();
    first.store.dispose();

    const second = harness({ storage });
    expect(second.store.get().local.red).toEqual(["A"]);
    const done = second.store.finish();
    await flush();
    await flush();
    await second.reply(applied(1)); // the save
    await flush();
    await second.reply(applied()); // finishWriting
    expect(await done).toBe(true);
    expect(storage.get(keys.draft(G))).toBeNull();
  });
});

// D6 (LLD 7 section 6.3): 1.5 s after the last keystroke, one save in flight, one more queued, flush now, timers torn down.
describe("debounce and serialization (D6)", () => {
  test("saves 1.5 s after the last keystroke", async () => {
    const h = harness();
    h.store.edit("red", h.store.add("red"), "A");
    await h.advance(1000);
    h.store.edit("red", 0, "AB");
    await h.advance(1499);
    expect(h.calls).toEqual([]);
    await h.advance(1);
    expect(h.calls).toEqual([{ type: "saveDraft", payload: { red: ["AB"], green: [] } }]);
  });

  test("flush() sends now and only one save is ever in flight", async () => {
    const h = harness();
    h.store.edit("red", h.store.add("red"), "A");
    h.store.flush();
    h.store.flush();
    await flush();
    expect(h.calls).toHaveLength(1);
    await h.reply(applied(1));
    expect(h.store.get().dirty).toBe(false);
  });

  test("edits during a flight schedule exactly one more save, with the latest text", async () => {
    const h = harness();
    h.store.edit("red", h.store.add("red"), "A");
    h.store.flush();
    await flush();
    h.store.edit("red", 0, "B");
    await h.advance(2000);
    h.store.edit("red", 0, "C");
    await h.advance(2000);
    expect(h.calls).toHaveLength(1);
    await h.reply(applied(1));
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]).toEqual({ type: "saveDraft", payload: { red: ["C"], green: [] } });
  });

  test("dispose tears the timers down", async () => {
    const h = harness();
    h.store.edit("red", h.store.add("red"), "A");
    h.store.dispose();
    await h.advance(10_000);
    expect(h.calls).toEqual([]);
  });

  test("C1 a final game's dispose does not rewrite a mirror WC15 has just cleared", () => {
    const storage = memoryStorage();
    const h = harness({ storage });
    h.store.add("red");
    h.store.persistNow();
    expect(storage.get(keys.draft(G))).not.toBeNull();
    storage.remove(keys.draft(G)); // what clearGameLocal does on departed/gone
    h.store.dispose({ persist: false });
    expect(storage.get(keys.draft(G))).toBeNull();
  });
});

// D8 (LLD 7 section 6.3, conflict 8): a rejected save flags the sendable cards changed since base and changes nothing else.
describe("CONTENT_REJECTED flags (D8)", () => {
  const boot = () => harness({ region: { seq: 2, draft: { red: ["keep"], green: [] } } });

  test("PROFANITY flags exactly the changed cards, leaves the server draft and keeps dirty", async () => {
    const h = boot();
    const bad = h.store.add("red");
    h.store.edit("red", bad, "bad");
    h.store.edit("red", 0, "keep");
    await h.advance(1500);
    await h.reply(rejected("CONTENT_REJECTED", "PROFANITY"));
    const s = h.store.get();
    expect(s.flagged).toEqual({ red: [1], green: [] });
    expect(s.base).toEqual({ red: ["keep"], green: [] });
    expect(s.baseSeq).toBe(2);
    expect(s.dirty).toBe(true);
    expect(s.error?.key).toBe("reject.profanity");
  });

  test("editing a flagged card clears its flag", async () => {
    const h = boot();
    h.store.edit("red", h.store.add("red"), "bad");
    await h.advance(1500);
    await h.reply(rejected("CONTENT_REJECTED", "PROFANITY"));
    expect(h.store.get().flagged.red).toEqual([1]);
    h.store.edit("red", 1, "better");
    expect(h.store.get().flagged.red).toEqual([]);
  });

  test("other details are form-level copy, with no row flags", async () => {
    const h = boot();
    h.store.edit("red", h.store.add("red"), "long");
    await h.advance(1500);
    await h.reply(rejected("CONTENT_REJECTED", "TOO_LONG"));
    expect(h.store.get().flagged).toEqual({ red: [], green: [] });
    expect(h.store.get().error?.key).toBe("reject.tooLong");
  });
});

// D9 (LLD 7 section 6.3): Finish needs 0 cards left, nothing dirty and no save in flight; the tap flushes first.
describe("finish gating (D9)", () => {
  test("needs you.cardsLeft {0,0}, a clean draft and no save in flight", async () => {
    const h = harness();
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(true);
    expect(h.store.canFinish({ red: 1, green: 0 })).toBe(false);
    h.store.edit("red", h.store.add("red"), "A");
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(false);
    h.store.flush();
    await flush();
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(false);
    await h.reply(applied(1));
    expect(h.store.canFinish({ red: 0, green: 0 })).toBe(true);
  });

  test("a tap flushes first and sends finishWriting only after the save is accepted", async () => {
    const h = harness();
    h.add("red", "A");
    const done = h.store.finish();
    await flush();
    expect(h.calls).toEqual([{ type: "saveDraft", payload: { red: ["A"], green: [] } }]);
    await h.reply(applied()); // count changed: no draftSeq; the echo is still coming
    await flush();
    expect(h.calls.filter((c) => c.type === "finishWriting")).toEqual([]);
    h.store.applyRegion({ seq: 1, draft: { red: ["A"], green: [] } });
    await flush();
    expect(h.calls.filter((c) => c.type === "finishWriting")).toEqual([{ type: "finishWriting" }]);
    await h.reply(applied());
    expect(await done).toBe(true);
  });

  test("a rejected finish does not finish and keeps the mirror", async () => {
    const h = harness({ region: { seq: 1, draft: { red: ["A"], green: [] } } });
    await h.advance(500);
    const done = h.store.finish();
    await flush();
    await h.reply(rejected("NOT_PLAYABLE", "incomplete"));
    expect(await done).toBe(false);
    expect(h.store.get().finished).toBe(false);
    expect(h.mirror()).not.toBeNull();
    expect(h.store.get().error?.key).toBe("reject.incomplete");
  });
});
