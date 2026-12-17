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
import { PauseReason, WritingList, stillWriting, type LivePlayer } from "./roundUi";

// The primer and its copy ride the lazy Sheets chunk (LLD 7 section 10.1); its null fallback leaves the red list's layout.
const WritingPrimer = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.WritingPrimer })));

export type WriteProps = {
  /** The clock and mirror; the screens pass none, a test passes a manual clock. */
  draft?: DraftRuntime;
};

const STATUS = { saved: "write.saved", saving: "write.saving", notSaved: "write.notSaved" } as const;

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
  const [loadingExamples, setLoadingExamples] = useState(false);
  const seeded = useRef(false);
  const live = view !== null && view.kind === "live" && view.audience === "player" ? (view as LivePlayer) : null;
  const target = live?.you.writeTarget?.red ?? 0;
  const rows = state.local.red;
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

  const others = stillWriting(live, live.you.playerId);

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
      <header className="flex items-start justify-between gap-2">
        <Title>{t("write.title")}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      {live.phase === "PLAYING" && <p role="status">{t("write.lateJoiner")}</p>}
      <PauseReason view={live} writer />
      <p>{t("write.stillToGo", { red: left })}</p>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-medium">{t("write.redCount", { n: written, max: target })}</h2>
        <Suspense fallback={null}><WritingPrimer /></Suspense>
        <p className="text-sm text-muted">{t("write.redWhat")}</p>
        <p className="text-sm text-muted">{t("write.greenWhat")}</p>
        {written === 0 && <p className="text-sm text-muted">{t("write.empty")}</p>}
        <ul className="flex flex-col gap-2">
          {rows.map((text, index) => {
            const id = `red-${index}`;
            const flagged = state.flagged.red.includes(index);
            return (
              <li key={id} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <input
                    aria-label={t("write.redRow", { n: index + 1 })}
                    aria-describedby={`${id}-count`}
                    value={text}
                    onChange={(e) => store.edit("red", index, e.target.value)}
                    onBlur={() => store.flush()}
                    className="min-h-11 grow rounded-lg border border-muted bg-bg px-3"
                  />
                  <Button
                    look="ghost"
                    aria-label={t("write.removeRed", { n: index + 1 })}
                    onClick={() => store.remove("red", index)}
                  >
                    ✕
                  </Button>
                </div>
                <span id={`${id}-count`} className="text-sm text-muted">{t("write.charCount", { n: [...text].length, max: TEXT_LIMITS.card })}</span>
                {flagged && <p role="alert" className="text-danger">{t("reject.profanity")}</p>}
              </li>
            );
          })}
        </ul>
        <Button look="ghost" disabled={rows.length >= target} onClick={() => store.add("red")}>{t("write.add")}</Button>
        <Button look="ghost" disabled={loadingExamples} onClick={() => void showExamples()}>{t("write.examples")}</Button>
        {examples !== null && (
          <ul aria-label={t("write.examplesTitle")} className="flex flex-col gap-1">
            {examples.map((text) => (
              <li key={text}>
                <Button look="ghost" aria-label={t("write.useExample", { text })} onClick={() => useExample(text)}>{text}</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* #132: how far along everyone else is, counts only (players[].progress); absent when nobody else is writing. */}
      {others.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="text-lg font-medium">{t("write.othersTitle")}</h2>
          <WritingList label={t("write.othersTitle")} writers={others} />
        </section>
      )}
      {state.error !== null && !(state.error.key === "reject.profanity" && flaggedActive) && (
        <p role="alert" className="text-danger">{t(state.error.key, state.error.params)}</p>
      )}
      <p role="status" data-save>{t(STATUS[draftStatus(state)])}</p>
      {/* A full draft does not finish writing (LLD 7 section 6.3): say so plainly and name the next step. Shown only when
          Finish is actually available, so a dirty local edit cannot be told the draft is done. A plain paragraph, not a live
          region, so the save state's `role="status"` is not disturbed (a late joiner banner has one too). */}
      {canFinish && <p>{t("write.allWritten")}</p>}
      <Button disabled={!canFinish} onClick={() => void store.finish()}>{t("write.finish")}</Button>
    </Screen>
  );
}
