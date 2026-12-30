import { useContext, useState, useSyncExternalStore } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { useServices } from "../app/services";
import { GameContext, useGame, useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { readReduceMotion, setReduceMotion, subscribeReduceMotion } from "../lib/reduceMotion";
import { applyTheme, readTheme, type ThemeChoice } from "../lib/theme";
import { AnnounceContext, ClearContext, useAnnouncer } from "../ui/announce";
import { CopyButton } from "../ui/CopyButton";
import { Button, Loading, Note, Screen, Title } from "../ui/kit";
import { Confirm } from "../ui/Sheets";
import { LiveRegion } from "../ui/LiveRegion";
import { usePersonalLink } from "../ui/Sheets";
import { useSavedCards } from "../ui/Sheets";
import { Standings } from "./standings";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { useOpenSession } from "./useOpenSession";

/** The lazy `/g/:id/me` chunk's route gate: loading while the session resolves, then MeLive, or back to the game (LLD 7
 * sections 2.2, 7.2 and 10.1). */
export function Me({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  const game = useContext(GameContext);
  if (!s || s.status === "resolving" || s.status === "redeeming" || (s.status === "live" && !game)) return <Screen id="me"><Loading /></Screen>;
  return s.status === "live" ? <MeLive gameId={gameId} /> : <Redirect to={`/g/${gameId}`} replace />;
}

export function MeLive({ gameId }: { gameId: string }) {
  const view = useGame((s) => s.view);
  const game = useGameSession();
  const [, navigate] = useLocation();
  const [asking, setAsking] = useState(false);
  const { send, error } = useSend();
  const locked = useLocked("lifecycle");
  const host = game.kind === "host";
  const saved = useSavedCards(game.kind === "seat");
  const leaveWarning = game.kind === "seat" && saved.loaded && saved.count > 0 ? h("me.leaveSaved") : null;
  const you = view?.audience === "player" ? view.you : null;
  const seated = view !== null && view.kind === "live" && view.audience === "player" ? view : null;
  const name = view && view.audience !== "departed" && you ? view.players.find((p) => p.id === you.playerId)?.name : null;

  const leave = async () => {
    const outcome = await send("leave", {});
    if (outcome.kind === "applied") navigate(`/g/${gameId}`);
  };

  const { message, announce, clear } = useAnnouncer();

  const screen = (
    <Screen id="me">
      <Title>{t("screen.me")}</Title>
      {!view ? (
        <Loading />
      ) : (
        <>
          {name && <p className="break-all text-xl">{name}</p>}
          {seated && <Standings view={seated} />}
          {host ? <p>{h("me.hostNote")}</p> : <PersonalLink gameId={gameId} />}
          <ThemeControl />
          <ReduceMotionControl />
          <SlotStatus slot="lifecycle" />
          {error}
          {you && <Button look="danger" disabled={locked} onClick={() => setAsking(true)}>{h("me.leave")}</Button>}
        </>
      )}
      <Link href={`/g/${gameId}`} className="underline">{h("me.back")}</Link>
      {asking && (
        <Confirm title={h("me.leaveTitle")} body={`${h(host ? "me.leaveHost" : "me.leaveSeat")}${leaveWarning === null ? "" : ` ${leaveWarning}`}`} action={h("me.leaveConfirm")} onConfirm={() => void leave()} onClose={() => setAsking(false)} />
      )}
    </Screen>
  );

  return (
    <ClearContext value={clear}>
      <AnnounceContext value={announce}>
        {screen}
        <LiveRegion>{message}</LiveRegion>
      </AnnounceContext>
    </ClearContext>
  );
}

function PersonalLink({ gameId }: { gameId: string }) {
  const link = usePersonalLink(gameId);
  if (link === undefined) return <Loading rows={1} />;
  if (link === null) return <Note>{h("me.noLink")}</Note>;
  return (
    <>
      <Note>{h("saveLink.body")}</Note>
      <CopyButton text={link} label={h("link.copy")} />
    </>
  );
}

const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

/** T1 (LLD 7 sections 1 and 9.1): System / Light / Dark, stored in `dc.theme` and applied without a reload. */
function ThemeControl() {
  const services = useServices();
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme(services.local));
  const choose = (choice: ThemeChoice) => {
    applyTheme(choice, {
      local: services.local,
      root: document.documentElement,
      metas: [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')],
      systemDark: window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
    });
    setTheme(choice);
  };
  return (
    <div role="group" aria-label={h("theme.label")} className="flex flex-col gap-2">
      <p className="text-sm font-medium">{h("theme.label")}</p>
      <div className="flex gap-2">
        {THEME_CHOICES.map((choice) => (
          <Button key={choice} look={theme === choice ? "primary" : "ghost"} aria-pressed={theme === choice} onClick={() => choose(choice)}>
            {h(choice === "system" ? "theme.system" : choice === "light" ? "theme.light" : "theme.dark")}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** #158 (LLD 7 sections 6.1 and 7.2): `dc.reduceMotion`. The table's motion reads it through `useReducedMotion`, with the system setting. */
function ReduceMotionControl() {
  // The same storage the hook reads (`safeLocal`), and the pressed state follows the stored value, never a copy of it.
  const on = useSyncExternalStore(subscribeReduceMotion, () => readReduceMotion());
  const toggle = () => setReduceMotion(!on);
  return (
    <div className="flex flex-col gap-2">
      <Button look={on ? "primary" : "ghost"} aria-pressed={on} onClick={toggle}>{h("motion.label")}</Button>
      <Note>{h("motion.hint")}</Note>
    </div>
  );
}

/** The result toast rides this lazy chunk like Me (LLD 7 section 10.1); GameBody mounts it through Suspense. */
export { ResultPanel } from "./ResultPanel";
