// Over (LLD 7 sections 4.1 and 7.2): the screen header, ENDED/FINISHED copy, People's Choice and podium awards. The winner
// line, final standings, podium visual and winning card are the table scene's ResultScene (#192); podium card texts come from
// Over's all-rounds query, a missing round doc omits only that row's text. History is 5.7's.
import { useEffect } from "react";
import { Link } from "wouter";
import { useServices } from "../app/services";
import { useGame, useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { playerName, useLiveView } from "./roundUi";

export function Over() {
  const game = useGameSession();
  const view = useLiveView();
  const allRounds = useGame((s) => s.allRounds);
  useEffect(() => game.followAllRounds(), [game]);
  // This device remembers the game as finished, so Home can leave it out (#178); cosmetic, so a failed write is dropped.
  const services = useServices();
  const phase = view?.phase;
  useEffect(() => {
    if (phase === "FINISHED" || phase === "ENDED") void services.registry.markFinished(game.gameId, phase).catch(() => {});
  }, [services, game, phase]);
  const player = view?.audience === "player" ? view : null;
  if (!view || !player) return null;
  const ended = view.phase === "ENDED";
  const choice = view.awards?.peoplesChoice.flatMap((id) => {
    const name = playerName(view, id);
    return name === null ? [] : [{ id, name }];
  }) ?? [];

  return (
    <Screen id="over">
      <SceneHeading screen="over" title={h("over.title")} subtitle={h(ended ? "over.ended" : "over.finished")} />
      <div className="flex items-center gap-2">
        <Link href="/" data-over-home="" aria-label={h("over.home")} className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-6">
            <path d="M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6" />
          </svg>
        </Link>
        <Link href={`/g/${game.gameId}/history`} className="inline-flex min-h-11 items-center self-start underline">{h("history.link")}</Link>
      </div>
      {ended && <p>{h("over.endedBody")}</p>}
      {choice.length > 0 && (
        <>
          <h3 className="font-medium">{h("over.peoplesChoice")}</h3>
          <ul aria-label={h("over.peoplesChoice")} className="flex flex-col gap-1">
            {choice.map((player) => <li key={player.id}>{player.name}</li>)}
          </ul>
        </>
      )}
      {view.awards && view.awards.podium.length > 0 && (
        <section aria-label={h("over.podium")} className="flex flex-col gap-2">
          <h3 className="font-medium">{h("over.podium")}</h3>
          <ol data-podium className="flex flex-col gap-3">
            {view.awards.podium.map((row) => {
              const text = allRounds.get(row.round)?.plays.find((p) => p.cardId === row.cardId)?.text ?? null;
              const name = playerName(view, row.playerId);
              return (
                <li key={`${row.round}-${row.cardId}`} className="flex flex-col gap-1">
                  <p>{h("over.rank", { rank: row.rank })} · {h("over.round", { round: row.round })} · {name ?? ""} · {h("over.votes", { n: row.votes })}</p>
                  {text !== null && <Card kind="red" text={text} />}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </Screen>
  );
}
