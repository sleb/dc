// The writing screen (LLD 7 sections 6.3, 7.1 and 7.2): local editor text, the draft store and its save state.
import { TEXT_LIMITS } from "@dc/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { createDraftStore, draftStatus, type DraftRuntime, type DraftStore } from "../drafts/draftStore";
import { realDraftRuntime } from "../drafts/live";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { useStore } from "../lib/store";
import { sessionStore } from "../session/sessionStore";
import { Button, Screen, Title } from "../ui/kit";
import type { LivePlayer } from "./roundUi";

type Colour = "red" | "green";

export type WriteProps = {
  /** The clock and mirror; the screens pass none, a test passes a manual clock. */
  draft?: DraftRuntime;
};

const STATUS = { saved: "write.saved", saving: "write.saving", notSaved: "write.notSaved" } as const;

/** The editor rows of both colours; the tab only chooses what is visible. */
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
  const [tab, setTab] = useState<Colour>("red");
  const [examples, setExamples] = useState<{ colour: Colour; items: string[] } | null>(null);
  const [loadingExamples, setLoadingExamples] = useState(false);
  const seeded = useRef(false);
  const live = view !== null && view.kind === "live" && view.audience === "player" ? (view as LivePlayer) : null;
  const target = live?.you.writeTarget ?? { red: 0, green: 0 };
  const max = target[tab] ?? 0;
  const rows = state.local[tab];
  const written = rows.filter((text) => text.trim() !== "").length;
  const left = live?.you.cardsLeft ?? { red: 0, green: 0 };
  const canFinish = store.canFinish(live?.you.cardsLeft ?? null);
  const flaggedActive = state.flagged[tab].length > 0;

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

  // One empty row per colour, so the editor is usable before the first keystroke.
  useEffect(() => {
    if (seeded.current || live === null) return;
    seeded.current = true;
    const s = store.get();
    if (s.local.red.length === 0 && (live?.you.writeTarget?.red ?? 0) > 0) store.add("red");
    if (s.local.green.length === 0 && (live?.you.writeTarget?.green ?? 0) > 0) store.add("green");
  }, [store, live?.you.writeTarget?.red, live?.you.writeTarget?.green]);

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

  const showExamples = async () => {
    if (examples?.colour === tab) {
      setExamples(null);
      return;
    }
    setLoadingExamples(true);
    const { pickPrompts } = await import("../i18n/prompts");
    setExamples({ colour: tab, items: pickPrompts(tab) });
    setLoadingExamples(false);
  };

  const useExample = (text: string) => {
    const pool = store.get().local[tab];
    let index = pool.findIndex((value) => value.trim() === "");
    if (index < 0) {
      if (pool.length >= max) return;
      index = store.add(tab);
    }
    store.edit(tab, index, text);
  };

  return (
    <Screen id="write">
      <header className="flex items-start justify-between gap-2">
        <Title>{t("write.title")}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      {live.phase === "PLAYING" && <p role="status">{t("write.lateJoiner")}</p>}
      <p>{t("write.stillToGo", { red: left.red, green: left.green })}</p>
      <div role="tablist" aria-label={t("write.tabs")} className="flex gap-2">
        {(["red", "green"] as const).map((colour) => (
          <button
            key={colour}
            type="button"
            role="tab"
            id={`write-tab-${colour}`}
            aria-selected={tab === colour}
            aria-controls={tab === colour ? `write-panel-${colour}` : undefined}
            onClick={() => setTab(colour)}
            className={`min-h-11 rounded-lg border px-3 font-medium ${tab === colour ? "border-fg bg-fg text-bg" : "border-muted"}`}
          >
            {t("write.tab", {
              label: t(colour === "red" ? "write.redCards" : "write.greenCards"),
              n: state.local[colour].filter((text) => text.trim() !== "").length,
              max: target[colour] ?? 0,
            })}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`write-panel-${tab}`} aria-labelledby={`write-tab-${tab}`} className="flex flex-col gap-2">
        {written === 0 && <p className="text-sm text-muted">{t("write.empty")}</p>}
        <ul className="flex flex-col gap-2">
          {rows.map((text, index) => {
            const id = `${tab}-${index}`;
            const flagged = state.flagged[tab].includes(index);
            return (
              <li key={id} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <input
                    aria-label={t(tab === "red" ? "write.redRow" : "write.greenRow", { n: index + 1 })}
                    aria-describedby={`${id}-count`}
                    value={text}
                    onChange={(e) => store.edit(tab, index, e.target.value)}
                    onBlur={() => store.flush()}
                    className="min-h-11 grow rounded-lg border border-muted bg-bg px-3"
                  />
                  <Button
                    look="ghost"
                    aria-label={t(tab === "red" ? "write.removeRed" : "write.removeGreen", { n: index + 1 })}
                    onClick={() => store.remove(tab, index)}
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
        <Button look="ghost" disabled={rows.length >= max} onClick={() => store.add(tab)}>{t("write.add")}</Button>
        <Button look="ghost" disabled={loadingExamples} onClick={() => void showExamples()}>{t("write.examples")}</Button>
        {examples?.colour === tab && (
          <ul aria-label={t("write.examplesTitle")} className="flex flex-col gap-1">
            {examples.items.map((text) => (
              <li key={text}>
                <Button look="ghost" aria-label={t("write.useExample", { text })} onClick={() => useExample(text)}>{text}</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {state.error !== null && !(state.error.key === "reject.profanity" && flaggedActive) && (
        <p role="alert" className="text-danger">{t(state.error.key, state.error.params)}</p>
      )}
      <p role="status">{t(STATUS[draftStatus(state)])}</p>
      <Button disabled={!canFinish} onClick={() => void store.finish()}>{t("write.finish")}</Button>
    </Screen>
  );
}
