// The `/g/:id*` routes' screens by session status, then by view (LLD 7 sections 3.2 and 7.1).
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "wouter";
import type { GameViewLoose } from "@dc/contracts";
import { announcement } from "../game/announce";
import { focusScreenHeading, shouldMoveFocus } from "../game/focus";
import { GameContext, useGame, useOwnPending } from "../game/GameSession";
import { SCREEN_MAP, screenFor } from "../game/screenFor";
import { t } from "../i18n/t";
import { TableScene } from "../table/TableScene";
import { AnnounceContext, ClearContext, useAnnounce, useAnnouncer } from "../ui/announce";
import { ConnectionChip } from "../ui/ConnectionChip";
import { Loading, Screen, Title } from "../ui/kit";
import { LiveRegion } from "../ui/LiveRegion";
import { Board } from "./Board";
import { Departed } from "./Departed";
import { Gone } from "./Gone";
import { Hand } from "./Hand";
import { Join } from "./Join";
import { JudgeReveal } from "./JudgeReveal";
import { JudgeWait } from "./JudgeWait";
import { JudgingWait } from "./JudgingWait";
import { Lobby } from "./Lobby";
import { Over } from "./Over";
import { Paused } from "./Paused";
import { Ready } from "./Ready";
import { SitOut } from "./SitOut";
import { Submitted } from "./Submitted";
import { CommandNotice } from "./commandUi";
import { SwitchSeat } from "./SwitchSeat";
import { Standings } from "./standings";
import { useOpenSession } from "./useOpenSession";
import { Write } from "./Write";

function GameStatus({ showHostConsole = true }: { showHostConsole?: boolean }) {
  const conn = useGame((s) => s.conn);
  const updateNeeded = useGame((s) => s.updateNeeded);
  const view = useGame((s) => s.view);
  const game = useContext(GameContext);
  const host = view?.kind === "live" && (view.audience === "host" || (view.audience === "player" && view.you.isHost));
  return (
    <div data-game-status className="mx-auto flex w-full max-w-xl items-center justify-between gap-2 px-4">
      <ConnectionChip conn={conn} />
      {host && showHostConsole && game && <Link href={`/g/${game.gameId}/host`} className="inline-flex min-h-11 items-center underline">{t("screen.hostConsole")}</Link>}
      {updateNeeded && <p role="alert">{t("update.needed")}</p>}
    </div>
  );
}

/** The screens that also mount the result panel (LLD 7 section 7.1); the table is `SCREEN_MAP`'s decision (6.8). */
const PANEL_KEYS = new Set(["hand", "submitted", "judgeWait", "judgeReveal", "judgingWait", "sitOut", "paused", "board"]);
/** #206: on compact phone/landscape layouts the Play-only bar is the sticky bottom region; desktop keeps the stacked region. */
const COMPACT_BAR_QUERY = "(max-width: 639px), (orientation: landscape) and (max-height: 500px)";
const activeConfirmBar = (root: HTMLElement, compact: boolean): HTMLElement | null => {
  if (compact) return root.querySelector<HTMLElement>("[data-confirm-bar]");
  return root.querySelector<HTMLElement>("[data-confirm-region]") ?? root.querySelector<HTMLElement>("[data-confirm-bar]");
};

/** An open game by its latest view (LLD 7 section 7.1). 5.6 built the round screens and the Board. */
export function GameBody({ gameId, slowAfterMs }: { gameId: string; slowAfterMs?: number }) {
  const view = useGame((s) => s.view);
  const cause = useGame((s) => s.cause);
  const ownPending = useOwnPending();
  const unavailable = useGame((s) => s.spectatorUnavailable);
  const key = view ? screenFor(view) : null;
  const mode = key === null ? null : SCREEN_MAP[key];
  // A new screen, round or pause state remounts the talk picker so its command error and open sheet cannot go stale.
  const talkKey = view?.kind === "live" ? `${view.round?.number ?? 0}:${Number(view.paused)}` : "0";
  const previous = useRef<{ key: string | null; view: GameViewLoose | null } | null>(null);
  const announce = useAnnounce();
  // The result toast's inset is the confirm bar's real height, measured rather than assumed (#115 cross-step review).
  const [barInset, setBarInset] = useState(0);
  const barAnchor = useRef<HTMLDivElement | null>(null);
  // LLD 7 section 7.1 (#179, #202 fix): once the result toast shows on a screen, the page keeps room for the toast's height
  // until the screen or round changes, so anything the toast covers can be scrolled clear of it, even on a short page. Once
  // the toast goes, the room goes too unless the viewport is inside it (#216 review), so the room never moves the screen.
  const roomKey = `${key}:${view?.kind === "live" ? (view.round?.number ?? 0) : 0}`;
  const [roomFor, setRoomFor] = useState<string | null>(null);
  const room = roomFor === roomKey;
  // The page's height without the room, read as the toast shows.
  const plain = useRef(0);
  const onShown = (shown: boolean) => {
    if (shown && !room) {
      plain.current = document.documentElement.scrollHeight;
      setRoomFor(roomKey);
    } else if (!shown && scrollY + innerHeight <= plain.current) setRoomFor(null);
  };

  // LLD 7 section 9.2: an own action's screen change moves focus to the new heading; a remote change never does, and a
  // remote transition into a waited-on state or a new result is announced once.
  useEffect(() => {
    const before = previous.current;
    // A snapshot that beats our own command response is not remote: wait for the response, which carries the own cause.
    if (before !== null && ownPending > 0 && cause !== "own") return;
    previous.current = { key, view };
    if (!before) return;
    if (shouldMoveFocus(before.key, key, cause)) focusScreenHeading(key!);
    const message = announcement(before.view, view, cause);
    // Always write the region (empty included): a repeat of the same line after a pause must still be a DOM change.
    announce(message ?? "");
  }, [key, view, cause, ownPending]);

  // LLD 7 section 7.1 / 7.1a (#206): re-query on the screen key and when the compact media query changes, then follow the
  // active sticky bar (the desktop stacked confirm region or the compact Play-only bar) with a ResizeObserver and on scroll
  // so a wrapped label, a slot status or a moving bar moves the toast's inset. No bar means 0 and the safe-area edge does the
  // rest; layout effect so the inset is right before the new screen paints.
  useLayoutEffect(() => {
    const anchor = barAnchor.current?.parentElement ?? null;
    if (anchor === null) {
      setBarInset(0);
      return;
    }
    const media = typeof window.matchMedia === "function" ? window.matchMedia(COMPACT_BAR_QUERY) : null;
    let observer: ResizeObserver | null = null;
    let measure = () => {};
    const bind = () => {
      observer?.disconnect();
      observer = null;
      removeEventListener("scroll", measure);
      measure = () => {};
      const bar = activeConfirmBar(anchor, media?.matches ?? false);
      if (bar === null) {
        setBarInset(0);
        return;
      }
      // The inset is the distance from the viewport's bottom edge to the bar's real top (#216 review): that covers the
      // screen's bottom padding under a short screen's bar and the in-flow bar of a plays-first screen, which is not on the
      // bottom edge and moves on scroll. A bar scrolled into the top half leaves the toast on the bottom edge (its cap is
      // under half).
      measure = () => {
        const box = bar.getBoundingClientRect();
        setBarInset(box.bottom < innerHeight / 2 ? 0 : Math.ceil(innerHeight - box.top));
      };
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(bar);
      // No resize listener: a width change resizes the bar, and a height-only change leaves a sticky bar's inset as it was.
      // Crossing the compact breakpoint swaps which element is active, so that media query's change event re-binds.
      addEventListener("scroll", measure);
    };
    bind();
    const onMediaChange = () => bind();
    media?.addEventListener("change", onMediaChange);
    return () => {
      media?.removeEventListener("change", onMediaChange);
      observer?.disconnect();
      removeEventListener("scroll", measure);
    };
  }, [key]);

  const loading = (
    <Screen id="game">
      <Loading {...(slowAfterMs !== undefined && { slowAfterMs })} />
    </Screen>
  );
  const body = key === null ? (
    unavailable ? <Board /> : loading
  ) : key === "lobby" ? (
    <Lobby />
  ) : key === "write" ? (
    <Write />
  ) : key === "ready" ? (
    <Ready />
  ) : key === "hand" ? (
    <Hand />
  ) : key === "submitted" ? (
    <Submitted />
  ) : key === "judgeWait" ? (
    <JudgeWait />
  ) : key === "judgeReveal" ? (
    <JudgeReveal />
  ) : key === "judgingWait" ? (
    <JudgingWait />
  ) : key === "sitOut" ? (
    <SitOut />
  ) : key === "paused" ? (
    <Paused />
  ) : key === "board" ? (
    <Board />
  ) : key === "over" ? (
    <Over />
  ) : key === "unknown" ? (
    <Screen id="unknown">
      <p role="alert">{t("update.needed")}</p>
    </Screen>
  ) : (
    <Screen id={key}>
      <Title>{t("game.started")}</Title>
      <p>{t("game.notBuilt")}</p>
      {view?.audience === "player" && <Link href={`/g/${gameId}/me`} className="underline">{t("screen.me")}</Link>}
    </Screen>
  );
  // The standings strip is the table's header (#159, #171, #192): one mount for every live scene (strip only; Over's
  // ranked list is in the table scene's ResultScene). A view with no live record (loading, departed, unknown) gets none.
  // #204: the talk trigger shares the strip's row, after it in DOM and Tab order; TalkPicker renders nothing where talk is off.
  const header = view?.kind === "live" ? (
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <Standings view={view} className="flex-1 min-w-0" />
      <Suspense fallback={null}><TalkPicker key={`${key}:${talkKey}`} /></Suspense>
    </div>
  ) : undefined;
  const table = mode === "table" || (mode === "board-if-view" && view !== null);
  // With a table, the game body is at least the viewport tall and the scene fills it, so the screen's sticky confirm bar sits
  // on the viewport's bottom edge even when the screen is short (#202 fix).
  const fill = table && view?.kind === "live";
  // #206: on table live screens the status row and notices ride the scene's top-chrome slot (inside the header cell);
  // non-table screens keep them standalone before the scene wrapper.
  const chrome = (
    <>
      <GameStatus showHostConsole={key !== "lobby"} />
      <CommandNotice gameId={gameId} />
      <Suspense fallback={null}><DepartureNotice gameId={gameId} /></Suspense>
    </>
  );
  return (
    <div className={fill ? `flex flex-col ${room ? "min-h-[calc(100dvh+min(45dvh,22rem))]" : "min-h-dvh"}` : undefined}>
      {!table && chrome}
      <div hidden ref={barAnchor} />
      <TableScene header={header} chrome={table ? chrome : undefined} table={table} playsFirst={key === "judgeReveal" || key === "judgingWait"}>{body}</TableScene>
      {key !== null && PANEL_KEYS.has(key) && <Suspense fallback={null}><ResultPanel bottomInset={barInset} onShown={onShown} /></Suspense>}
    </div>
  );
}

export function Game({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  const game = useContext(GameContext);
  const { message, announce, clear } = useAnnouncer();
  const body = () => {
    if (!s || s.status === "resolving" || s.status === "redeeming")
      return (
        <Screen id="loading">
          <Loading />
        </Screen>
      );
    if (s.status === "confirmSwitch") return <SwitchSeat gameId={gameId} name={s.name} />;
    if (s.status === "needsLink") return <Suspense fallback={<Screen id="loading"><Loading /></Screen>}><NeedsLink gameId={gameId} reason={s.reason} {...(s.retryAfterSec !== undefined && { retryAfterSec: s.retryAfterSec })} {...(s.name !== undefined && { name: s.name })} /></Suspense>;
    if (s.status === "invite") return <Join gameId={gameId} />;
    if (s.status === "gone") return <Gone />;
    if (s.status === "departed") return <Departed reason={s.reason} />;
    return game ? (
      <GameBody gameId={gameId} />
    ) : (
      <Screen id="game">
        <Loading />
      </Screen>
    );
  };
  const terminal = s?.status === "gone" || s?.status === "departed";
  return (
    <ClearContext value={clear}>
      <AnnounceContext value={announce}>
        {body()}
        {!terminal && <Suspense fallback={null}><GameSheets gameId={gameId} /></Suspense>}
        <LiveRegion>{message}</LiveRegion>
      </AnnounceContext>
    </ClearContext>
  );
}

// The Me screen (its route wrapper is in `./Me` too), its result toast (Me exports ResultPanel), the game sheets and the
// table-talk picker (Sheets exports both) are their own chunks, like History and the host screens: no first paint needs them
// (LLD 7 section 10.1). The toast's and picker's null fallbacks hold their layout slots until the chunk resolves.
const GameSheets = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.GameSheets })));
const ResultPanel = lazy(() => import("./Me").then((m) => ({ default: m.ResultPanel })));
// The leave toast (null fallback) and the needs-link screen (the Loading screen as fallback) are rare and after first paint, so they ride the same chunk (#203, entry budget).
const DepartureNotice = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.DepartureNotice })));
const NeedsLink = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.NeedsLink })));
// The table-talk trigger rides the existing lazy Sheets chunk (no new dynamic entry), mounted with a null fallback like the
// result toast: the header holds its place and the trigger appears once the chunk resolves.
const TalkPicker = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.TalkPicker })));
