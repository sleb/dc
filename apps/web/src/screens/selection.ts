// The unconfirmed card selection (LLD 7 sections 6.1, 6.2 and 5.3, WC8): per (gameId, round), with the phase stored in
// the value so a reused round number cannot restore a stale pick. The pure helpers take the tab's storage; the hook binds
// the open game and `Services.tab`.
import { useEffect, useRef, useState } from "react";
import { useServices } from "../app/services";
import { useGameSession } from "../game/GameSession";
import { keys, type SafeStorage } from "../lib/storage";

export type SelectionSlot = { gameId: string; round: number; phase: string; ids: readonly string[] };

const guarded = <T,>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

export function readSelection(storage: SafeStorage, slot: SelectionSlot): string | null {
  const key = keys.selection(slot.gameId, slot.round);
  const raw = guarded(() => storage.get(key), null);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value === "object" && value !== null) {
      const { phase, id } = value as Record<string, unknown>;
      if (typeof phase === "string" && typeof id === "string" && phase === slot.phase && slot.ids.includes(id)) return id;
    }
  } catch {
    // A malformed value is no selection; clear it below.
  }
  clearSelection(storage, slot.gameId, slot.round);
  return null;
}

export function writeSelection(storage: SafeStorage, slot: SelectionSlot, id: string): void {
  guarded(() => storage.set(keys.selection(slot.gameId, slot.round), JSON.stringify({ phase: slot.phase, id })), undefined);
}

export function clearSelection(storage: SafeStorage, gameId: string, round: number): void {
  guarded(() => storage.remove(keys.selection(gameId, round)), undefined);
}

/** Drops the previous round's key and reads the current one, so a round or phase change never restores a stale pick. */
export function reconcileSelection(storage: SafeStorage, slot: SelectionSlot, previous?: { round: number; phase: string }): string | null {
  if (previous && (previous.round !== slot.round || previous.phase !== slot.phase)) clearSelection(storage, slot.gameId, previous.round);
  return readSelection(storage, slot);
}

/** `stale` is a changed round or phase (LLD 7 section 5.3); `withdrawn` is a gone card in the same round (section 7.4). */
export type SelectionNotice = "stale" | "withdrawn" | null;

export function useSelection(round: number, phase: string, ids: readonly string[]) {
  const services = useServices();
  const game = useGameSession();
  const idsKey = ids.join("\u0000");
  const previous = useRef<{ round: number; phase: string } | null>(null);
  const slot = { gameId: game.gameId, round, phase, ids };
  const [selected, setSelected] = useState<string | null>(() => readSelection(services.tab, slot));
  const [notice, setNotice] = useState<SelectionNotice>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    const before = previous.current ?? undefined;
    previous.current = { round, phase };
    const changed = before !== undefined && (before.round !== round || before.phase !== phase);
    const current = selectedRef.current;
    if (current !== null && !ids.includes(current) && !changed) {
      // The card left the hand or reveal while the round stayed put: a withdrawal, not STALE (LLD 7 section 7.4).
      clearSelection(services.tab, game.gameId, round);
      selectedRef.current = null;
      setSelected(null);
      setNotice("withdrawn");
      return;
    }
    const next = reconcileSelection(services.tab, { gameId: game.gameId, round, phase, ids }, before);
    const keep = current !== null && ids.includes(current) ? current : next;
    selectedRef.current = keep;
    setSelected(keep);
  }, [services.tab, game.gameId, round, phase, idsKey]);

  const select = (id: string): void => {
    selectedRef.current = id;
    setSelected(id);
    writeSelection(services.tab, slot, id);
  };
  const clear = (): void => {
    selectedRef.current = null;
    setSelected(null);
    clearSelection(services.tab, game.gameId, round);
  };
  /** STALE (LLD 7 section 5.3): keep a card that is still there, clear one that is not, never resend. */
  const stale = (): void => {
    // The reply arrives after a re-render: read the current selection and hand, not the render that sent it.
    const current = selectedRef.current;
    const keep = current !== null && idsRef.current.includes(current) ? current : null;
    if (keep === null) clearSelection(services.tab, game.gameId, round);
    else writeSelection(services.tab, slot, keep);
    selectedRef.current = keep;
    setSelected(keep);
    setNotice("stale");
  };
  return { selected, select, clear, stale, notice, dismissNotice: () => setNotice(null) };
}
