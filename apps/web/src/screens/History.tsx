// History (LLD 7 sections 4.1 and 7.2): every round document from the session-scoped all-rounds query. It calls
// `followAllRounds()` (idempotent) so a direct visit works; there is no second listener. Owners appear only here, after
// resolution, and the host may remove a card the table can see.
import type { GameViewLoose } from "@dc/contracts";
import { useContext, useEffect, useState } from "react";
import { Link, Redirect } from "wouter";
import { GameContext, useGame, useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Button, Confirm, Loading, Note, Screen, Title } from "../ui/kit";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { useOpenSession } from "./useOpenSession";

type LiveView = Extract<GameViewLoose, { kind: "live" }>;
const playerName = (view: LiveView, id: string): string | null => view.players.find((p) => p.id === id)?.name ?? null;

export function History({ gameId }: { gameId: string }) {
  const session = useOpenSession(gameId);
  const game = useContext(GameContext);
  if (!session || session.status === "resolving" || session.status === "redeeming") {
    return <Screen id="history"><Title>{t("history.title")}</Title><Loading /></Screen>;
  }
  if (session.status !== "live") return <Redirect to={`/g/${gameId}`} replace />;
  if (!game) return <Screen id="history"><Title>{t("history.title")}</Title><Loading /></Screen>;
  return <HistoryLive gameId={gameId} />;
}

function HistoryLive({ gameId }: { gameId: string }) {
  const game = useContext(GameContext);
  const view = useGame((s) => s.view);
  const rounds = useGame((s) => s.allRounds);
  const { send, error } = useSend();
  const locked = useLocked("host");
  const [removing, setRemoving] = useState<{ cardId: string; text: string } | null>(null);
  useEffect(() => game?.followAllRounds(), [game]);

  const live = view?.kind === "live" ? view : null;
  if (!live || !game) return <Screen id="history"><Title>{t("history.title")}</Title><Loading /></Screen>;

  const host = live.audience === "host" || (live.audience === "player" && live.you.isHost);
  const removable = host && live.phase !== "FINISHED" && live.phase !== "ENDED";
  const docs = [...rounds.values()].sort((a, b) => a.round - b.round);

  return (
    <Screen id="history">
      <header className="flex items-start justify-between gap-2">
        <Title>{t("history.title")}</Title>
        <Link href={`/g/${gameId}`} className="underline">{t("me.back")}</Link>
      </header>
      {docs.length === 0 ? (
        <Note>{t("history.empty")}</Note>
      ) : (
        <ol aria-label={t("history.title")} className="flex flex-col gap-6">
          {docs.map((round) => (
            <li key={round.round} data-history-round={round.round} className="flex flex-col gap-2">
              <h2 className="text-xl font-semibold">{t("history.round", { n: round.round })}</h2>
              <p>{t("history.green", { text: round.green.text ?? t("result.cardRemoved") })}</p>
              <p>{t("history.winner", { name: playerName(live, round.winnerId) ?? "" })}</p>
              <ul aria-label={t("history.title")} className="flex flex-col gap-1">
                {round.plays.map((play) => (
                  <li key={play.cardId} className="flex min-h-11 items-center justify-between gap-2">
                    <span>{t("history.play", { name: playerName(live, play.playerId) ?? "", text: play.text ?? t("result.cardRemoved") })}</span>
                    {removable && play.text !== null && (
                      <Button look="danger" disabled={locked} aria-label={h("host.removeCard", { text: play.text })} onClick={() => setRemoving({ cardId: play.cardId, text: play.text! })}>
                        {h("host.removeCardAction")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {round.absent.length > 0 && (
                <p>{t("history.sitOut", { names: round.absent.flatMap((id) => playerName(live, id) ?? []).join(", ") })}</p>
              )}
            </li>
          ))}
        </ol>
      )}
      <SlotStatus slot="host" />
      {error}
      {removing && (
        <Confirm
          title={h("host.removeCardTitle", { text: removing.text })}
          body={h("host.removeCardBody")}
          action={h("host.removeCardAction")}
          onConfirm={() => (setRemoving(null), void send("removeCard", { cardId: removing.cardId }))}
          onClose={() => setRemoving(null)}
        />
      )}
    </Screen>
  );
}
