// Judge reveal (LLD 7 sections 7.4, E10 and WC5): exactly `round.reveal` order, keyed by submissionId, no owner anywhere.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { useRovingRadios } from "../ui/roving";
import { Button, Loading, Screen, Title } from "../ui/kit";
import { Toast } from "../ui/Toast";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { GreenCard, JudgeLine, useLiveView } from "./roundUi";
import { useSelection } from "./selection";

export function JudgeReveal() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  const reveal = round?.reveal ?? [];
  const ids = reveal.map((c) => c.submissionId);
  const selection = useSelection(round?.number ?? 0, round?.phase ?? "", ids);
  // Roving tabindex (`ui/roving.ts`): one tab stop, arrows move focus only, Space and Enter select (LLD 7 sections 7.1a and 9.2).
  const roving = useRovingRadios(ids.length, ids.indexOf(selection.selected ?? ""));
  const { send, error } = useSend();
  const locked = useLocked("pick");

  if (!player) return <Screen id="judgeReveal"><Loading /></Screen>;
  if (!round) return <Screen id="judgeReveal"><Loading rows={3} /></Screen>;
  const selected = reveal.find((c) => c.submissionId === selection.selected) ?? null;

  const pick = async () => {
    if (!selected) return;
    const outcome = await send("pickWinner", { submissionId: selected.submissionId });
    if (outcome.kind === "rejected" && outcome.reason === "STALE") selection.stale();
  };

  return (
    <Screen id="judgeReveal" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.judging", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <p>{t("round.cardsIn", { n: reveal.length })}</p>
      {/* Compact rows (#201, #239): each pitch quote sits outside its 44 px radio and describes it. */}
      <div role="radiogroup" aria-label={t("round.cardsIn", { n: reveal.length })} className="flex flex-col gap-3">
        {reveal.map((card, i) => {
          const pitch = player.settings.variants.pitch ? card.pitch : null;
          return (
            <div key={card.submissionId} className="flex flex-wrap items-center gap-2">
              <Card
                kind="red"
                compact
                text={card.text}
                describedBy={pitch === null ? undefined : card.submissionId}
                submissionId={card.submissionId}
                interactive
                selected={selection.selected === card.submissionId}
                disabled={locked}
                onSelect={() => selection.select(card.submissionId)}
                className="!w-36 shrink-0"
                {...roving.item(i)}
              />
              {pitch !== null && <q id={card.submissionId} data-pitch className="w-36 grow text-sm text-muted [overflow-wrap:anywhere]"><em>{pitch}</em></q>}
            </div>
          );
        })}
      </div>
      {selection.notice && <Toast onDismiss={selection.dismissNotice}>{t(selection.notice === "stale" ? "round.stale" : "round.withdrawn")}</Toast>}
      {error}
      <div data-confirm-bar className="sticky bottom-0 mt-auto flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        <Button className="[overflow-wrap:anywhere]" disabled={selected === null || locked} onClick={() => void pick()}>
          {selected ? t("round.confirmPick", { text: selected.text }) : t("round.pickPrompt")}
        </Button>
        <SlotStatus slot="pick" />
      </div>
    </Screen>
  );
}
