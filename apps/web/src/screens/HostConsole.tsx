// The host console (LLD 7 sections 7.2, 7.4 and 7.5): players with reissue/remove, the live round's reveal/pass controls,
// lobby settings, remove a table-visible card, End game and the typed Delete game. A seated host reaches it through the
// lobby and round headers; everyone else is sent back to the game. Its lobby pack line and pack labels come from lazyCopy.
import type { GameViewLoose } from "@dc/contracts";
import { useContext, useEffect, useRef, useState } from "react";
import { Link, Redirect } from "wouter";
import { useServices } from "../app/services";
import type { Message } from "../commands/client";
import { deleteGame, reissueLink, type HostDeps, type HostMessage } from "../commands/host";
import type { Phase } from "../commands/retry";
import { GameContext, useGame } from "../game/GameSession";
import { h, packLabel } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { CopyButton } from "../ui/CopyButton";
import { Button, ErrorText, Field, Loading, Screen, Title } from "../ui/kit";
import { Confirm, Dialog } from "../ui/Sheets";
import { PitchSwitch } from "../ui/PitchSwitch";
import { ShareSheet } from "../ui/Sheets";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { useOpenSession } from "./useOpenSession";

type LiveView = Extract<GameViewLoose, { kind: "live" }>;
type Player = LiveView["players"][number];
type Card = { id: string; text: string };
const TARGETS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
type ConfirmState =
  | { kind: "remove"; player: Player }
  | { kind: "reissue"; player: Player }
  | { kind: "pass" }
  | { kind: "end" }
  | { kind: "card"; card: Card }
  | { kind: "delete" }
  | { kind: "newLink"; player: Player; url: string };

const playerName = (view: LiveView, id: string): string | null => view.players.find((p) => p.id === id)?.name ?? null;

/** The browser's real clock and connectivity for the delete retry; reissue never retries. */
const hostDeps = (services: ReturnType<typeof useServices>): HostDeps => ({
  uuid: () => services.uuid(),
  after: (ms, cb) => {
    const timer = setTimeout(cb, ms);
    return () => clearTimeout(timer);
  },
  random: Math.random,
  online: () => navigator.onLine,
  deleteGame: (req) => services.host.deleteGame(req),
  reissueRejoinLink: (req) => services.host.reissueRejoinLink(req),
});

export function HostConsole({ gameId }: { gameId: string }) {
  const session = useOpenSession(gameId);
  const game = useContext(GameContext);
  if (!session || session.status === "resolving" || session.status === "redeeming") {
    return <Screen id="host-console"><Title>{t("screen.hostConsole")}</Title><Loading /></Screen>;
  }
  if (session.status !== "live") return <Redirect to={`/g/${gameId}`} replace />;
  if (!game) return <Screen id="host-console"><Title>{t("screen.hostConsole")}</Title><Loading /></Screen>;
  return <HostConsoleLive gameId={gameId} />;
}

function HostConsoleLive({ gameId }: { gameId: string }) {
  const game = useContext(GameContext);
  const services = useServices();
  const view = useGame((s) => s.view);
  const { send, error } = useSend();
  const hostLocked = useLocked("host");
  const lifecycleLocked = useLocked("lifecycle");
  const [sharing, setSharing] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [code, setCode] = useState("");
  const [reissuing, setReissuing] = useState<string | null>(null);
  const [reissueError, setReissueError] = useState<HostMessage | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<HostMessage | null>(null);
  const [deletePhase, setDeletePhase] = useState<Phase>("pending");
  const [deleteLimitedUntil, setDeleteLimitedUntil] = useState(0);
  const [reissueLimitedUntil, setReissueLimitedUntil] = useState(0);
  const deleteRef = useRef<{ cancel(): void; kick(): void } | null>(null);
  useEffect(() => () => deleteRef.current?.cancel(), []);
  useEffect(() => {
    const online = () => deleteRef.current?.kick();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);
  const cooldown = (until: number, clear: (n: number) => void) => {
    const wait = until - services.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => clear(0), wait);
    return () => clearTimeout(timer);
  };
  useEffect(() => cooldown(deleteLimitedUntil, setDeleteLimitedUntil), [deleteLimitedUntil, services]);
  useEffect(() => cooldown(reissueLimitedUntil, setReissueLimitedUntil), [reissueLimitedUntil, services]);

  if (!game) return null;
  const live = view?.kind === "live" ? view : null;
  if (!live) return <Screen id="host-console"><Title>{t("screen.hostConsole")}</Title><Loading /></Screen>;
  if (live.audience === "spectator" || (live.audience === "player" && !live.you.isHost)) return <Redirect to={`/g/${gameId}`} replace />;

  const me = live.audience === "player" ? live.you.playerId : null;
  const players = live.players.filter((p) => p.status !== "left" && p.status !== "removed");
  const panel = live.host;
  const roomCode = live.audience === "player" ? live.you.roomCode : live.host.roomCode;
  const round = live.round;
  const green: Card | null = round ? { id: round.green.id, text: round.green.text } : null;
  const reveal: Card[] = (round?.reveal ?? []).map((c) => ({ id: c.submissionId, text: c.text }));
  const waiting = live.waitingOn;
  const waitingNames = waiting.flatMap((id) => {
    const name = playerName(live, id);
    return name === null ? [] : [name];
  });

  const reissue = async (player: Player) => {
    setReissuing(player.id);
    setReissueError(null);
    const outcome = await reissueLink(gameId, player.id, hostDeps(services));
    setReissuing(null);
    if (outcome.kind === "applied") setConfirm({ kind: "newLink", player, url: outcome.rejoinUrl ?? "" });
    else if ("message" in outcome) {
      setReissueError(outcome.message);
      if (outcome.kind === "rejected" && outcome.retryAfterMs !== undefined) setReissueLimitedUntil(services.now() + outcome.retryAfterMs);
    }
  };

  const remove = () => {
    setDeleting(true);
    setDeleteError(null);
    setDeletePhase("pending");
    const command = deleteGame(gameId, hostDeps(services), setDeletePhase);
    deleteRef.current = command;
    void command.promise.then((outcome) => {
      if (outcome.kind === "applied") return; // "Deleting..." stays until the view doc disappears
      setDeleting(false);
      if ("message" in outcome) setDeleteError(outcome.message);
      if (outcome.kind === "rejected" && outcome.retryAfterMs !== undefined) setDeleteLimitedUntil(services.now() + outcome.retryAfterMs);
    });
  };

  const close = () => {
    if (confirm?.kind === "delete") setCode("");
    setConfirm(null);
  };

  const screen = (
    <Screen id="host-console">
      <header className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <Title>{t("screen.hostConsole")}</Title>
          <Link href={`/g/${gameId}`} className="inline-flex min-h-11 items-center underline">{h("me.back")}</Link>
        </div>
        <Button look="ghost" onClick={() => setSharing(true)}>{t("lobby.share")}</Button>
      </header>
      <p>{h("share.code")} <strong className="tracking-widest">{roomCode}</strong></p>
      <section aria-label={t("lobby.players")}>
        <h2 className="font-medium">{t("lobby.players")}</h2>
        <ul aria-label={t("lobby.players")} className="flex flex-col gap-2">
          {players.map((p) => (
            <li key={p.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span data-name className="[overflow-wrap:anywhere]">{p.name}</span>
                {p.id === me && <span className="text-sm text-muted">{t("lobby.you")}</span>}
                {p.isHost && <span className="text-sm text-muted">{t("lobby.host")}</span>}
              </div>
              {p.id !== me && (
                <div className="flex flex-wrap gap-2">
                  <Button look="ghost" aria-label={h("host.reissueLink", { name: p.name })} disabled={hostLocked || reissuing !== null || reissueLimitedUntil > services.now()} onClick={() => (setReissueError(null), setConfirm({ kind: "reissue", player: p }))}>
                    {h("host.reissueAction")}
                  </Button>
                  <Button look="danger" aria-label={t("lobby.removeName", { name: p.name })} disabled={hostLocked} onClick={() => setConfirm({ kind: "remove", player: p })}>
                    {t("lobby.remove")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      {panel && (
        <p>
          {h("host.playability", { n: panel.playability.n, red: panel.playability.totals.red, green: panel.playability.totals.green, target: panel.playability.target })}
        </p>
      )}
      {live.phase === "LOBBY" ? (
        <section className="flex flex-col gap-2">
          <p>{h("settings.packLine", { pack: packLabel(live.settings.pack) })}</p>
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span>{t("settings.target")}</span>
            <select
              value={live.settings.targetOverride ?? ""}
              disabled={hostLocked || live.targetFrozen}
              onChange={(e) => void send("updateSettings", { patch: { targetOverride: e.target.value ? Number(e.target.value) : null } })}
              className="min-h-11 rounded-lg border border-muted bg-bg px-3"
            >
              <option value="">{t("settings.targetAuto")}</option>
              {TARGETS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span>{t("settings.profanity")}</span>
            <input type="checkbox" className="size-6" checked={live.settings.profanity === "on"} disabled={hostLocked} onChange={(e) => void send("updateSettings", { patch: e.target.checked ? { profanity: "on", pack: "family" } : { profanity: "off" } })} />
          </label>
          <PitchSwitch variants={live.settings.variants} disabled={hostLocked} send={send} />
        </section>
      ) : (
        live.targetFrozen && <p>{h("host.targetFixed", { n: live.target })}</p>
      )}
      {round && (
        <section className="flex flex-col gap-2">
          <h2 className="font-medium">{t("round.heading", { n: round.number })}</h2>
          <p>{h("host.waiting", { names: waitingNames.join(", ") || h("round.nobody") })}</p>
          <ul aria-label={h("host.cardsOnTable")} className="flex flex-col gap-2">
            {[green, ...reveal].flatMap((card) =>
              card === null ? [] : [
                <li key={card.id} className="flex min-h-11 items-center justify-between gap-2">
                  <span>{card.text}</span>
                  <Button look="danger" disabled={hostLocked} aria-label={h("host.removeCard", { text: card.text })} onClick={() => setConfirm({ kind: "card", card })}>
                    {h("host.removeCardAction")}
                  </Button>
                </li>,
              ],
            )}
          </ul>
          {round.reveal === null && (
            <Button look="ghost" disabled={hostLocked || round.submittedBy.length === 0} onClick={() => void send("closeSubmissions", {})}>
              {h("host.reveal")}
            </Button>
          )}
          <Button look="ghost" disabled={hostLocked} onClick={() => setConfirm({ kind: "pass" })}>{h("host.passJudging")}</Button>
        </section>
      )}
      <SlotStatus slot="host" />
      {error}
      {reissueError && <ErrorText>{reissueError.key === "host.reissueRetry" ? h("host.reissueRetry", reissueError.params) : t(reissueError.key, reissueError.params)}</ErrorText>}
      <SlotStatus slot="lifecycle" />
      {deleteError && <ErrorText>{deleteError.key === "host.reissueRetry" ? h("host.reissueRetry", deleteError.params) : t(deleteError.key, deleteError.params)}</ErrorText>}
      <div className="flex flex-col gap-2">
        {live.phase !== "ENDED" && (
          <Button look="danger" disabled={lifecycleLocked} onClick={() => setConfirm({ kind: "end" })}>{h("host.endGame")}</Button>
        )}
        <Button look="danger" disabled={deleting || deleteLimitedUntil > services.now()} onClick={() => setConfirm({ kind: "delete" })}>{h("host.deleteGame")}</Button>
        {deleting && (deletePhase === "still_trying"
          ? <Button look="ghost" onClick={() => deleteRef.current?.kick()}>{t("command.unconfirmed")}</Button>
          : <p role="status">{h("host.deleting")}</p>)}
      </div>
      {sharing && <ShareSheet gameId={gameId} roomCode={roomCode} onClose={() => setSharing(false)} />}
      {confirm?.kind === "remove" && (
        <Confirm title={t("lobby.removeName", { name: confirm.player.name })} body={t("lobby.removeBody")} action={t("lobby.remove")}
          onConfirm={() => (close(), void send("removePlayer", { playerId: confirm.player.id }))} onClose={close} />
      )}
      {confirm?.kind === "reissue" && (
        <Confirm title={h("host.reissueTitle", { name: confirm.player.name })} body={h("host.reissueBody")} action={h("host.reissueAction")}
          onConfirm={() => (close(), void reissue(confirm.player))} onClose={close} />
      )}
      {confirm?.kind === "pass" && (
        <Confirm title={h("host.passTitle")} body={h("host.passBody")} action={h("host.passJudging")}
          onConfirm={() => (close(), void send("passJudging", {}))} onClose={close} />
      )}
      {confirm?.kind === "end" && (
        <Confirm title={h("host.endTitle")} body={h("host.endBody")} action={h("host.endGame")}
          onConfirm={() => (close(), void send("endGame", {}))} onClose={close} />
      )}
      {confirm?.kind === "card" && (
        <Confirm title={h("host.removeCardTitle", { text: confirm.card.text })} body={h("host.removeCardBody")} action={h("host.removeCardAction")}
          onConfirm={() => (close(), void send("removeCard", { cardId: confirm.card.id }))} onClose={close} />
      )}
      {confirm?.kind === "newLink" && (
        <Dialog title={h("host.reissueNew", { name: confirm.player.name })} onClose={close}>
          <p data-new-link className="break-all">{confirm.url}</p>
          <CopyButton text={confirm.url} label={h("host.copyLink")} />
          <Button look="ghost" onClick={close}>{h("share.close")}</Button>
        </Dialog>
      )}
      {confirm?.kind === "delete" && (
        <Dialog title={h("host.deleteTitle")} onClose={close}>
          <p>{h("host.deleteBody")}</p>
          <Field label={t("home.code")} hint={h("host.deleteCode")} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
          <Button look="danger" disabled={code.trim().toUpperCase() !== roomCode || deleting} onClick={() => (close(), remove())}>{h("host.deleteAction")}</Button>
          <Button look="ghost" onClick={close}>{t("cancel")}</Button>
        </Dialog>
      )}
    </Screen>
  );

  return screen;
}
