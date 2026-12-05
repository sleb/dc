// The ready screen (LLD 7 section 7.2): counts only, who we wait on, and the WRITING/PLAYING copy difference. Draft text is
// never shown back to the player who finished writing (LLD 2 section 5.3).
import type { GameViewLoose } from "@dc/contracts";
import { Link } from "wouter";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Note, Screen, Title } from "../ui/kit";

type LivePlayer = Extract<GameViewLoose, { kind: "live"; audience: "player" }>;

export function Ready() {
  const game = useGameSession();
  const view = useGame((s) => s.view);
  if (view === null || view.kind !== "live" || view.audience !== "player") return null;
  const live = view as LivePlayer;
  const waiting = live.waitingOn.flatMap((id) => {
    const player = live.players.find((p) => p.id === id);
    return player === undefined ? [] : [player];
  });

  return (
    <Screen id="ready">
      <header className="flex items-start justify-between gap-2">
        <Title>{t("ready.title")}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <p>{t(live.phase === "WRITING" ? "ready.waiting" : "ready.playing")}</p>
      {waiting.length === 0 ? (
        <Note>{t("ready.everyone")}</Note>
      ) : (
        <>
          <h2 className="text-lg font-medium">{t("ready.stillToWrite")}</h2>
          <ul aria-label={t("ready.stillToWrite")} className="flex flex-col gap-1">
            {waiting.map((player) => (
              <li key={player.id}>
                {t("ready.left", {
                  name: player.name,
                  red: player.cardsLeft?.red ?? 0,
                  green: player.cardsLeft?.green ?? 0,
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </Screen>
  );
}
