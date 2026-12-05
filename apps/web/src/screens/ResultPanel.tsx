// The resolved-round panel (LLD 7 sections 4.1 and 7.1): hidden until the registry read settles and until
// `rounds/{resolved}` arrives, then the green card, winner, other plays and absentees. Dismissal advances the registry's
// `lastSeenResolved`; it is never a sessionStorage flag.
import { useEffect, useState } from "react";
import { useServices } from "../app/services";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button } from "../ui/kit";
import { playerName } from "./roundUi";

export function ResultPanel() {
  const game = useGameSession();
  const services = useServices();
  const resolved = useGame((s) => (s.view !== null && s.view.kind === "live" ? s.view.resolved : 0));
  const round = useGame((s) => (resolved === 0 ? undefined : s.rounds.get(resolved)));
  const view = useGame((s) => s.view);
  const [seen, setSeen] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(0);

  useEffect(() => {
    let stale = false;
    setSeen(null);
    void services.registry.getGame(game.gameId).then(
      (record) => !stale && setSeen(record?.lastSeenResolved ?? 0),
      () => !stale && setSeen(0),
    );
    return () => void (stale = true);
  }, [services, game.gameId]);

  if (seen === null || resolved === 0 || resolved <= Math.max(seen, dismissed)) return null;
  if (!round) {
    return (
      <section data-result-skeleton aria-label={t("result.loading")} className="flex flex-col gap-2 rounded-lg border border-muted p-4">
        <span className="sr-only">{t("result.loading")}</span>
        <div className="h-5 w-2/3 rounded bg-muted/20 motion-safe:animate-pulse" />
        <div className="h-11 rounded-lg bg-muted/20 motion-safe:animate-pulse" />
        <div className="h-4 w-1/2 rounded bg-muted/20 motion-safe:animate-pulse" />
      </section>
    );
  }

  const live = view !== null && view.kind === "live" ? view : null;
  const name = (id: string | null) => (live === null ? null : playerName(live, id));
  const winner = name(round.winnerId);
  const winningPlay = round.plays.find((p) => p.cardId === round.winnerCardId);
  const winningText = winningPlay?.text ?? t("result.cardRemoved");
  const greenText = round.green.text ?? t("result.cardRemoved");
  const also = round.plays.filter((p) => p.cardId !== round.winnerCardId);
  const absent = round.absent.flatMap((id) => {
    const found = name(id);
    return found === null ? [] : [found];
  });

  const dismiss = () => {
    setDismissed(resolved);
    void services.registry.markSeenResolved(game.gameId, resolved).catch(() => {});
  };

  return (
    <section data-result aria-label={t("result.title", { n: round.round, text: greenText })} className="flex flex-col gap-2 rounded-lg border border-muted p-4">
      <h2 className="text-xl font-semibold">{t("result.title", { n: round.round, text: greenText })}</h2>
      <p>{t("result.winner", { name: winner ?? "", card: winningText })}</p>
      {also.length > 0 && (
        <>
          <h3 className="font-medium">{t("result.alsoPlayed")}</h3>
          <ul className="flex flex-col gap-1">
            {also.flatMap((play) => {
              const owner = name(play.playerId);
              return owner === null ? [] : [
                <li key={play.cardId}>{t("result.play", { name: owner, text: play.text ?? t("result.cardRemoved") })}</li>,
              ];
            })}
          </ul>
        </>
      )}
      {absent.length > 0 && <p>{t("result.satOut")}: {absent.join(", ")}</p>}
      <Button look="ghost" onClick={dismiss}>{t("result.dismiss")}</Button>
    </section>
  );
}
