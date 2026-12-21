// The writing screen (LLD 7 sections 6.3, 7.1 and 7.2): local editor text, the draft store and its save state.
import { TEXT_LIMITS } from "@dc/contracts";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { createDraftStore, draftStatus, type DraftRuntime, type DraftStore } from "../drafts/draftStore";
import { realDraftRuntime } from "../drafts/live";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { useStore } from "../lib/store";
import { sessionStore } from "../session/sessionStore";
import { Button, Screen, Title } from "../ui/kit";
import { PauseReason, type LivePlayer } from "./roundUi";

// The primer and its copy ride the lazy Sheets chunk (LLD 7 section 10.1); its null fallback leaves the red list's layout.
const WritingPrimer = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.WritingPrimer })));

export type WriteProps = {
  /** The clock and mirror; the screens pass none, a test passes a manual clock. */
  draft?: DraftRuntime;
};

const STATUS = { saved: "write.saved", saving: "write.saving", notSaved: "write.notSaved" } as const;
// Keep focus on a row while a nearby control is pressed, so hiding its count does not shift the button out from under the pointer.
const keepFocus = (e: { preventDefault(): void }): void => e.preventDefault();
let rowSeq = 0;

/** The editor rows. A pack supplies every green card, so the screen writes red only (LLD 7 sections 6.3 and 7.2). */
export function Write({ draft }: WriteProps = {}) {
  const game = useGameSession();
  const view = useGame((s) => s.view);
  const region = useGame((s) => s.draftRegion);
  const confirmed = useGame((s) => s.confirmed);
  const runtime = useMemo<DraftRuntime>(() => draft ?? realDraftRuntime(), [draft]);
  const boot = useRef(region);
  const store = useMemo(
    () =>
      createDraftStore(
        {
          ...runtime,
          gameId: game.gameId,
          save: (payload) => game.send("saveDraft", payload),
          finish: () => game.send("finishWriting", {}),
        },
        boot.current,
      ),
    [game, runtime],
  );
  const state = useStore(store, (s) => s);
  const [examples, setExamples] = useState<string[] | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [loadingExamples, setLoadingExamples] = useState(false);
  const seeded = useRef(false);
  const live = view !== null && view.kind === "live" && view.audience === "player" ? (view as LivePlayer) : null;
  const target = live?.you.writeTarget?.red ?? 0;
  const rows = state.local.red;
  const rowKeys = useRef<number[]>([]);
  while (rowKeys.current.length < rows.length) rowKeys.current.push(rowSeq++);
  rowKeys.current.length = rows.length;
  const written = rows.filter((text) => text.trim() !== "").length;
  const left = live?.you.cardsLeft?.red ?? 0;
  const canFinish = store.canFinish(live?.you.cardsLeft ?? null);
  const flaggedActive = state.flagged.red.length > 0;

  // Keep the view listener's draft region flowing into the store; it ignores older and equal sequences.
  useEffect(() => {
    store.applyRegion(region);
  }, [store, region]);

  // A dirty mirror restored at boot is saved only after a server view confirms the client (WC14).
  useEffect(() => {
    if (confirmed) store.resume();
  }, [store, confirmed]);

  // O1 (LLD 7 section 6.4): reconnect flushes a dirty, idle draft with the same debounce path and key. The store's own
  // one-in-flight guard makes a second online event a no-op.
  useEffect(() => runtime.online?.(() => store.flush()), [runtime, store]);

  // One empty red row, so the editor is usable before the first keystroke. Green is never written: the pack supplies it.
  useEffect(() => {
    if (seeded.current || live === null) return;
    seeded.current = true;
    const s = store.get();
    if (s.local.red.length === 0 && (live?.you.writeTarget?.red ?? 0) > 0) store.add("red");
  }, [store, live?.you.writeTarget?.red]);

  // Flush on hidden and pagehide; persist on every unmount (LLD 7 section 6.3). StrictMode's mount-cleanup-mount must not
  // leave the second mount with a disposed store, hence the deferred, reference-counted dispose. A game that is already
  // `gone` or `departed` is final: WC15 has cleared the mirror, so neither the unmount nor the deferred dispose rewrites it.
  const alive = useRef(0);
  useEffect(() => {
    alive.current++;
    const final = () => sessionStore.get().sessions[game.gameId]?.status !== "live";
    const flush = () => {
      if (final()) return;
      store.flush();
      store.persistNow();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      alive.current--;
      const ended = final();
      if (!ended) {
        store.flush();
        store.persistNow();
      }
      queueMicrotask(() => {
        if (alive.current === 0) store.dispose({ persist: !final() });
      });
    };
  }, [store, game]);

  if (live === null) return null;

  // A game started before 5.11 still owes green cards this screen cannot offer (5.13, #137). It cannot be finished
  // here: the player would need a green field, so the only safe path is the host ending it. No migration; staging only.
  if ((live.you.writeTarget?.green ?? 0) > 0) {
    return (
      <Screen id="write">
        <header className="flex items-start justify-between gap-2">
          <Title>{t("write.title")}</Title>
          <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
        </header>
        <p role="status">{t("write.legacy")}</p>
      </Screen>
    );
  }

  const showExamples = async () => {
    if (examples !== null) {
      setExamples(null);
      return;
    }
    setLoadingExamples(true);
    const { pickPrompts } = await import("../i18n/prompts");
    setExamples(pickPrompts());
    setLoadingExamples(false);
  };

  const useExample = (text: string) => {
    const pool = store.get().local.red;
    let index = pool.findIndex((value) => value.trim() === "");
    if (index < 0) {
      if (pool.length >= target) return;
      index = store.add("red");
    }
    store.edit("red", index, text);
  };

  return (
    <Screen id="write">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <Title>{t("write.title")}</Title>
        <div className="flex items-center gap-2">
          <span role="status" data-save className="inline-block rounded-full border border-muted px-2 py-0.5 text-sm text-muted">{t(STATUS[draftStatus(state)])}</span>
          <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
        </div>
      </header>
      {live.phase === "PLAYING" && <p role="status">{t("write.lateJoiner")}</p>}
      <PauseReason view={live} writer />
      <section className="flex flex-col gap-2">
        <Suspense fallback={null}><WritingPrimer /></Suspense>
        <p className="text-sm text-muted">{t("write.redWhat")}</p>
        <p className="text-sm text-muted">{t("write.greenWhat")}</p>
        {written === 0 && <p className="text-sm text-muted">{t("write.empty")}</p>}
        <ul className="flex flex-col gap-2">
          {rows.map((text, index) => {
            const id = `red-${index}`;
            const flagged = state.flagged.red.includes(index);
            const length = [...text].length;
            const showCount = focused === index || length >= TEXT_LIMITS.card - 10;
            return (
              <li key={rowKeys.current[index]} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="w-6 shrink-0 text-sm text-muted">{index + 1}</span>
                  <input
                    aria-label={t("write.redRow", { n: index + 1 })}
                    aria-describedby={showCount ? `${id}-count` : undefined}
                    value={text}
                    onChange={(e) => store.edit("red", index, e.target.value)}
                    onFocus={() => setFocused(index)}
                    onBlur={() => {
                      setFocused((current) => (current === index ? null : current));
                      store.flush();
                    }}
                    className="min-h-11 grow rounded-lg border border-muted bg-bg px-3"
                  />
                  <Button
                    look="ghost"
                    aria-label={t("write.removeRed", { n: index + 1 })}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      rowKeys.current.splice(index, 1);
                      setFocused((current) => (current === null || current === index ? null : current > index ? current - 1 : current));
                      store.remove("red", index);
                    }}
                  >
                    ✕
                  </Button>
                </div>
                {showCount && <span id={`${id}-count`} className="text-sm text-muted">{t("write.charCount", { n: length, max: TEXT_LIMITS.card })}</span>}
                {flagged && <p role="alert" className="text-danger">{t("reject.profanity")}</p>}
              </li>
            );
          })}
        </ul>
        <Button look="ghost" disabled={rows.length >= target} onMouseDown={keepFocus} onClick={() => store.add("red")}>{t("write.add")}</Button>
        <Button look="ghost" disabled={loadingExamples} onMouseDown={keepFocus} onClick={() => void showExamples()}>{t("write.examples")}</Button>
        {examples !== null && (
          <ul aria-label={t("write.examplesTitle")} className="flex flex-col gap-1">
            {examples.map((text) => (
              <li key={text}>
                <Button look="ghost" aria-label={t("write.useExample", { text })} onMouseDown={keepFocus} onClick={() => useExample(text)}>{text}</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div data-confirm-region className="sticky bottom-0 mt-auto flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        {state.error !== null && !(state.error.key === "reject.profanity" && flaggedActive) && (
          <p role="alert" className="text-danger">{t(state.error.key, state.error.params)}</p>
        )}
        {/* A full draft does not finish writing (LLD 7 section 6.3): say so plainly and name the next step. Shown only when
            Finish is actually available, so a dirty local edit cannot be told the draft is done. A plain paragraph, not a live
            region, so the save state's `role="status"` is not disturbed (a late joiner banner has one too). */}
        {canFinish && <p>{t("write.allWritten")}</p>}
        <div data-confirm-bar className="flex flex-col gap-2">
          <Button disabled={!canFinish} onMouseDown={keepFocus} onClick={() => void store.finish()}>{t("write.finish")}</Button>
          <p className="text-sm text-muted">{t("write.stillToGo", { red: left })}</p>
        </div>
      </div>
    </Screen>
  );
}
