// The draft state machine of one open game (LLD 7 sections 6.1 and 6.3): local text, the server base, the localStorage
// mirror, the 1.5 s debounce, one save in flight, the own echo, buffered remote snapshots, rejection flags and Finish.
import type { Draft } from "@dc/contracts";
import type { Message, Outcome } from "../commands/client";
import type { DraftRegion } from "../game/viewReducer";
import { keys, type SafeStorage } from "../lib/storage";
import { createStore, type Store } from "../lib/store";
import { merge3, mergeKey, sameDraft, sendable } from "./merge";

/** What the screens inject for the clock and the mirror; only the real binding touches `window`. */
export type DraftRuntime = { local: SafeStorage; after(ms: number, cb: () => void): () => void; now(): number; online?(cb: () => void): () => void };
export type DraftStoreDeps = DraftRuntime & {
  gameId: string;
  save(payload: Draft): Promise<Outcome>;
  finish(): Promise<Outcome>;
  merge?: (base: string[], local: string[], remote: string[]) => string[];
};
export type DraftFlags = { red: number[]; green: number[] };
export type DraftState = {
  local: Draft;
  /** The last server draft applied; `baseSeq` is its `draftSeq`. */
  base: Draft;
  baseSeq: number;
  dirty: boolean;
  /** A save is in flight, or accepted and waiting for its listener echo. */
  saving: boolean;
  flagged: DraftFlags;
  error: Message | null;
  finished: boolean;
};
export type DraftStatus = "saved" | "saving" | "notSaved";

export const DRAFT_DEBOUNCE_MS = 1500;
export const DRAFT_MIRROR_MS = 300;

const emptyDraft = (): Draft => ({ red: [], green: [] });
const clone = (d: Draft): Draft => ({ red: [...d.red], green: [...d.green] });
const ensure = (d: Draft | null | undefined): Draft => (d === null || d === undefined ? emptyDraft() : clone(d));
const noFlags = (): DraftFlags => ({ red: [], green: [] });

type Mirror = { red: string[]; green: string[]; base: Draft; baseSeq: number; dirty: boolean };
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The persisted mirror, or null when absent or malformed (storage can hold an older shape). */
function readMirror(storage: SafeStorage, gameId: string): Mirror | null {
  const raw = storage.get(keys.draft(gameId));
  if (raw === null) return null;
  try {
    const m = JSON.parse(raw) as Partial<Mirror>;
    if (!strings(m.red) || !strings(m.green) || !m.base || !strings(m.base.red) || !strings(m.base.green)) return null;
    if (typeof m.baseSeq !== "number" || !Number.isInteger(m.baseSeq) || m.baseSeq < 0) return null;
    return { red: m.red, green: m.green, base: { red: m.base.red, green: m.base.green }, baseSeq: m.baseSeq, dirty: m.dirty === true };
  } catch {
    return null;
  }
}

/** The row indices whose sendable card is not in `base`, counting duplicates once each (D8). */
function changedRows(local: Draft, base: Draft): DraftFlags {
  const flags = noFlags();
  const want = sendable(base);
  for (const color of ["red", "green"] as const) {
    const counts = new Map<string, number>();
    for (const text of want[color]) {
      const key = mergeKey(text);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    local[color].forEach((text, index) => {
      if (text.trim() === "") return;
      const key = mergeKey(text);
      const n = counts.get(key) ?? 0;
      if (n > 0) counts.set(key, n - 1);
      else flags[color].push(index);
    });
  }
  return flags;
}

/**
 * One game's draft. `applyRegion` takes every monotonic `draftSeq` that `GameSession` accepted; `edit`, `add` and `remove`
 * are the editor's writes. The store owns its timers and mirror and must be disposed when its screen unmounts.
 */
export function createDraftStore(deps: DraftStoreDeps, boot: DraftRegion) {
  const { gameId, local: storage, after } = deps;
  const merge = deps.merge ?? merge3;

  let local = emptyDraft();
  let base = emptyDraft();
  let baseSeq = 0;
  let flags = noFlags();
  let error: Message | null = null;
  let finished = false;
  let disposed = false;

  // Boot (D5): the mirror's local paints first; a newer server region merges into it, and unsaved text is never dropped.
  const mirror = readMirror(storage, gameId);
  if (mirror === null) {
    base = ensure(boot.draft);
    baseSeq = boot.seq;
    local = clone(base);
  } else {
    local = { red: [...mirror.red], green: [...mirror.green] };
    base = clone(mirror.base);
    baseSeq = mirror.baseSeq;
    if (boot.seq > baseSeq) {
      const remote = ensure(boot.draft);
      local = sameDraft(local, base)
        ? clone(remote)
        : { red: merge(base.red, local.red, remote.red), green: merge(base.green, local.green, remote.green) };
      base = clone(remote);
      baseSeq = boot.seq;
    }
  }

  let sent: Draft | null = null;
  let sentFrom = emptyDraft();
  let sentFromSeq = 0;
  let responding = false;
  /** The own echo arrived during this flight: a count-changing response (no `draftSeq`) must still settle it. */
  let echoed = false;
  let resave = false;
  let buffered: DraftRegion | null = null;
  let debounceTimer: (() => void) | undefined;
  let mirrorTimer: (() => void) | undefined;
  let attempt = 0;
  const idle: (() => void)[] = [];

  const state = (): DraftState => ({
    local: clone(local),
    base: clone(base),
    baseSeq,
    dirty: !sameDraft(local, base),
    saving: sent !== null || responding,
    flagged: { red: [...flags.red], green: [...flags.green] },
    error,
    finished,
  });
  const writer: Pick<Store<DraftState>, "get" | "subscribe"> & { publish(): void } = (() => {
    const s = createStore<DraftState>(state());
    return { get: s.get, subscribe: s.subscribe, publish: () => s.set(state()) };
  })();

  const writeMirror = (): void => {
    storage.set(keys.draft(gameId), JSON.stringify({ red: local.red, green: local.green, baseSeq, base, dirty: !sameDraft(local, base) }));
  };
  const scheduleMirror = (): void => {
    if (mirrorTimer !== undefined || finished) return;
    mirrorTimer = after(DRAFT_MIRROR_MS, () => {
      mirrorTimer = undefined;
      if (!finished) writeMirror();
    });
  };
  const publish = (): void => {
    if (disposed) return;
    scheduleMirror();
    writer.publish();
  };
  const cancelDebounce = (): void => {
    debounceTimer?.();
    debounceTimer = undefined;
  };
  const settleIdle = (): void => {
    if (sent !== null || responding) return;
    for (const resolve of idle.splice(0)) resolve();
  };
  const scheduleSave = (): void => {
    if (disposed || finished) return;
    cancelDebounce();
    debounceTimer = after(DRAFT_DEBOUNCE_MS, () => {
      debounceTimer = undefined;
      void flushNow();
    });
  };

  function adoptRemote(seq: number, remote: Draft): void {
    if (seq <= baseSeq) return;
    if (sameDraft(local, base)) {
      local = clone(remote); // clean: adopt the other device's draft as is
    } else {
      local = { red: merge(base.red, local.red, remote.red), green: merge(base.green, local.green, remote.green) };
    }
    base = clone(remote);
    baseSeq = seq;
    flags = noFlags();
    publish();
    if (!sameDraft(local, base)) scheduleSave();
  }

  /** A flight just settled at `at` (a response's `draftSeq`, or the own echo's seq); release any buffered remote edit. */
  function flushBuffer(at: number | null): void {
    const next = buffered;
    buffered = null;
    if (next === null) return;
    const remote = ensure(next.draft);
    if (at !== null && next.seq < at) {
      // Our full-array save (seq `at`) overwrote this older snapshot: recover its changes against the base the save was
      // built on, while `base` stays `sent` and `baseSeq` stays `at` (LLD 7 section 6.3).
      if (next.seq <= sentFromSeq) return;
      local = { red: merge(sentFrom.red, local.red, remote.red), green: merge(sentFrom.green, local.green, remote.green) };
      publish();
      if (!sameDraft(local, base)) scheduleSave();
      return;
    }
    if (next.seq <= baseSeq) return;
    adoptRemote(next.seq, remote);
  }

  function afterFlight(): void {
    publish();
    if (disposed || finished) return;
    if (resave) {
      resave = false;
      void flushNow();
      return;
    }
    settleIdle();
  }

  async function sendNow(): Promise<void> {
    const payload = sendable(local);
    if (sameDraft(payload, base)) {
      sent = null;
      responding = false;
      publish();
      settleIdle();
      return;
    }
    const mine = clone(payload);
    sent = mine;
    sentFrom = clone(base);
    sentFromSeq = baseSeq;
    responding = true;
    echoed = false;
    resave = false;
    const mineAttempt = ++attempt;
    publish();
    let outcome: Outcome;
    try {
      outcome = await deps.save(mine);
    } catch {
      outcome = { kind: "unconfirmed" };
    }
    if (disposed || mineAttempt !== attempt) return;

    if (outcome.kind === "applied") {
      error = null;
      flags = noFlags();
      if (outcome.draftSeq !== undefined) {
        const seq = outcome.draftSeq;
        if (seq > baseSeq) {
          base = clone(sent ?? payload);
          baseSeq = seq;
        }
        sent = null;
        responding = false;
        echoed = false;
        flushBuffer(seq);
        afterFlight();
      } else {
        // A count-changing save returns no draftSeq. If its echo already advanced the base, the flight is settled;
        // otherwise keep `sent` until that echo (risk 1, LLD 7 section 6.3).
        responding = false;
        if (echoed) {
          sent = null;
          echoed = false;
          flushBuffer(baseSeq);
          afterFlight();
        } else {
          publish();
        }
      }
      return;
    }

    sent = null;
    responding = false;
    echoed = false;
    if (outcome.kind === "rejected") {
      error = outcome.message;
      flags = outcome.reason === "CONTENT_REJECTED" && outcome.detail === "PROFANITY" ? changedRows(local, base) : noFlags();
    } else if (outcome.kind === "failed") {
      error = outcome.message;
    }
    flushBuffer(null);
    afterFlight();
  }

  async function flushNow(): Promise<void> {
    cancelDebounce();
    if (disposed || finished) return;
    if (sent !== null) {
      // One save in flight (WC9): while a count-changing response holds `sent` for its echo, a flush queues too.
      resave = true;
      return;
    }
    if (sameDraft(local, base)) {
      publish();
      settleIdle();
      return;
    }
    await sendNow();
  }

  function waitIdle(): Promise<void> {
    if (sent === null && !responding) return Promise.resolve();
    return new Promise<void>((resolve) => idle.push(resolve));
  }

  return {
    get: writer.get,
    subscribe: writer.subscribe,

    edit(color: "red" | "green", index: number, text: string): void {
      if (disposed || finished || local[color][index] === undefined) return;
      local[color][index] = text;
      flags = { ...flags, [color]: flags[color].filter((i) => i !== index) };
      error = null;
      publish();
      scheduleSave();
    },

    add(color: "red" | "green"): number {
      if (disposed || finished) return -1;
      local[color].push("");
      publish();
      return local[color].length - 1;
    },

    remove(color: "red" | "green", index: number): void {
      if (disposed || finished || local[color][index] === undefined) return;
      local[color].splice(index, 1);
      flags = { ...flags, [color]: flags[color].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)) };
      error = null;
      publish();
      scheduleSave();
    },

    /** One accepted `draftSeq` from the view listener, or the boot region once. Older or equal regions are ignored (WC9). */
    applyRegion(region: DraftRegion): void {
      if (disposed || finished || region.seq <= baseSeq) return;
      const remote = ensure(region.draft);
      if (sent !== null) {
        if (sameDraft(remote, sent)) {
          // The own echo: advance the base without merging (D3); the response, if still out, is then a no-op.
          base = clone(sent);
          baseSeq = region.seq;
          if (responding) {
            echoed = true;
            publish();
          } else {
            sent = null;
            flushBuffer(region.seq);
            afterFlight();
          }
          return;
        }
        buffered = { seq: region.seq, draft: remote }; // latest wins
        return;
      }
      adoptRemote(region.seq, remote);
    },

    /**
     * Retry a dirty boot mirror once the view is server-confirmed (WC14): called by the screen when `confirmed` turns true,
     * so a reload that lands inside the debounce (or after a killed unload flush) resaves and can reach Finish.
     */
    resume(): void {
      if (disposed || finished || sent !== null || responding) return;
      if (!sameDraft(local, base)) scheduleSave();
    },

    /** A fire-and-forget flush (blur, hidden, `pagehide`). */
    flush(): void {
      void flushNow();
    },
    flushNow,

    canFinish(cardsLeft: { red: number; green: number } | null): boolean {
      return (
        !finished &&
        !disposed &&
        cardsLeft !== null &&
        cardsLeft.red === 0 &&
        cardsLeft.green === 0 &&
        sent === null &&
        !responding &&
        sameDraft(local, base)
      );
    },

    /** Finish (D9): flush and await acceptance first; only then send `finishWriting`. */
    async finish(): Promise<boolean> {
      if (finished) return true;
      cancelDebounce();
      if (sent !== null) await waitIdle();
      if (disposed) return false;
      if (!sameDraft(local, base)) {
        await flushNow();
        if (disposed) return false;
      }
      if (sent !== null) await waitIdle();
      if (disposed || finished || sent !== null || !sameDraft(local, base)) return false;
      let outcome: Outcome;
      try {
        outcome = await deps.finish();
      } catch {
        outcome = { kind: "unconfirmed" };
      }
      if (disposed) return false;
      if (outcome.kind === "applied") {
        finished = true;
        cancelDebounce();
        mirrorTimer?.();
        mirrorTimer = undefined;
        storage.remove(keys.draft(gameId));
        publish();
        settleIdle();
        return true;
      }
      if (outcome.kind === "rejected" || outcome.kind === "failed") {
        error = outcome.message;
        publish();
        if (!finished) writeMirror();
      }
      return false;
    },

    /** Force the mirror write (hidden, `pagehide`, unmount). */
    persistNow(): void {
      mirrorTimer?.();
      mirrorTimer = undefined;
      if (!finished) writeMirror();
    },

    /** On a final game (gone/departed) the mirror must stay cleared, so the unmount writes nothing. */
    dispose({ persist = true }: { persist?: boolean } = {}): void {
      if (disposed) return;
      cancelDebounce();
      mirrorTimer?.();
      mirrorTimer = undefined;
      if (persist && !finished) writeMirror();
      disposed = true;
      for (const resolve of idle.splice(0)) resolve();
    },
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;

/** The status copy the editor shows; `saving` includes an accepted save waiting for its echo. */
export const draftStatus = (s: DraftState): DraftStatus => (s.saving ? "saving" : s.dirty ? "notSaved" : "saved");
