// The hand (LLD 7 sections 7.2, 7.4 and 9.2): pick then confirm, one `confirmSubmission`, no optimistic game state.
// #151: the optional pitch is component state (reset on a new round), counted in code points and omitted when blank.
import { TEXT_LIMITS } from "@dc/contracts";
import { useEffect, useId, useState } from "react";
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Button, Loading, Screen, Title } from "../ui/kit";
import { Toast } from "../ui/Toast";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";
import { Standings } from "./standings";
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
  const [pitch, setPitch] = useState("");
  const pitchId = useId();
  const roundNumber = round?.number ?? 0;

  // #151: the draft is component state only; a new round starts the field empty (no storage, no draft store).
  useEffect(() => {
    setPitch("");
  }, [roundNumber]);

  if (!player) return <Screen id="hand"><Loading /></Screen>;
  if (!round) return <Screen id="hand"><Loading rows={7} /></Screen>;
  const selected = player.you.hand.find((c) => c.id === selection.selected) ?? null;
  const pitchOn = player.settings.variants.pitch;
  const trimmedPitch = pitch.trim();
  const pitchCount = [...trimmedPitch].length;
  const pitchOver = pitchCount > TEXT_LIMITS.pitch;

  const play = async () => {
    if (!selected) return;
    const outcome = await send("confirmSubmission", trimmedPitch === "" ? { cardId: selected.id } : { cardId: selected.id, pitch: trimmedPitch });
    if (outcome.kind === "rejected" && outcome.reason === "STALE") selection.stale();
  };

  return (
    <Screen id="hand" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={player} />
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
      <div data-confirm-bar className="sticky bottom-0 flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        {pitchOn && (
          <div className="flex flex-col gap-1">
            <label htmlFor={pitchId} className="text-sm font-medium">{t("round.pitchLabel")}</label>
            <input
              id={pitchId}
              type="text"
              value={pitch}
              disabled={locked}
              aria-invalid={pitchOver}
              aria-describedby={`${pitchId}-hint ${pitchId}-counter`}
              onChange={(e) => setPitch(e.target.value)}
              className={`min-h-11 rounded-lg border bg-bg px-3 ${pitchOver ? "border-danger" : "border-muted"}`}
            />
            <span id={`${pitchId}-hint`} className="text-sm text-muted">{t("round.pitchHint")}</span>
            <span id={`${pitchId}-counter`} className={pitchOver ? "text-sm text-danger" : "text-sm text-muted"}>
              {t("round.pitchCount", { n: pitchCount, max: TEXT_LIMITS.pitch })}
            </span>
          </div>
        )}
        <Button disabled={selected === null || locked || (pitchOn && pitchOver)} onClick={() => void play()}>
          {selected ? t("round.confirmPlay", { text: selected.text }) : t("round.playPrompt")}
        </Button>
        <SlotStatus slot="submit" />
      </div>
    </Screen>
  );
}
