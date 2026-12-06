// Judge waiting (LLD 7 section 7.2): the judge sees the green card and who has played, and may reveal early (5.7).
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Loading, Screen, Title } from "../ui/kit";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";

export function JudgeWait() {
  const game = useGameSession();
  const view = useLiveView();
  const { send, error } = useSend();
  const locked = useLocked("host");
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgeWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgeWait"><Loading rows={3} /></Screen>;
  return (
    <Screen id="judgeWait" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <p>{t("round.judgeWait", { text: round.green.text })}</p>
      <GreenCard view={player} />
      <Progress view={player} />
      {error}
      <Button look="ghost" disabled={locked || round.submittedBy.length === 0} onClick={() => void send("closeSubmissions", {})}>
        {t("host.reveal")}
      </Button>
      <SlotStatus slot="host" />
    </Screen>
  );
}
