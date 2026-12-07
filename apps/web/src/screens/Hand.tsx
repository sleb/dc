// The hand (LLD 7 sections 7.2, 7.4 and 9.2): pick then confirm, one `confirmSubmission`, no optimistic game state.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Button, Loading, Screen, Title } from "../ui/kit";
import { Toast } from "../ui/Toast";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";
import { useSelection } from "./selection";

export function Hand() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  const ids = player?.you.hand.map((c) => c.id) ?? [];
  const selection = useSelection(round?.number ?? 0, round?.phase ?? "", ids);
  const { send, error } = useSend();
  const locked = useLocked("submit");

  if (!player) return <Screen id="hand"><Loading /></Screen>;
  if (!round) return <Screen id="hand"><Loading rows={7} /></Screen>;
  const selected = player.you.hand.find((c) => c.id === selection.selected) ?? null;

  const play = async () => {
    if (!selected) return;
    const outcome = await send("confirmSubmission", { cardId: selected.id });
    if (outcome.kind === "rejected" && outcome.reason === "STALE") selection.stale();
  };

  return (
    <Screen id="hand" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <Progress view={player} />
      <h2 className="text-lg font-medium">{t("round.hand", { n: player.you.hand.length })}</h2>
      <div role="radiogroup" aria-label={t("round.hand", { n: player.you.hand.length })} className="flex flex-col gap-3">
        {player.you.hand.map((card) => (
          <Card key={card.id} kind="red" text={card.text} interactive selected={selection.selected === card.id} disabled={locked} onSelect={() => selection.select(card.id)} />
        ))}
      </div>
      {selection.notice && <Toast onDismiss={selection.dismissNotice}>{t(selection.notice === "stale" ? "round.stale" : "round.withdrawn")}</Toast>}
      {error}
      {/* The status is variable height, so it stays out of `[data-confirm-bar]`; the result toast's inset assumes the bar's base height (#115). */}
      <SlotStatus slot="submit" />
      <div data-confirm-bar className="sticky bottom-0 flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        <Button disabled={selected === null || locked} onClick={() => void play()}>
          {selected ? t("round.confirmPlay", { text: selected.text }) : t("round.playPrompt")}
        </Button>
      </div>
    </Screen>
  );
}
