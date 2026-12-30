// The hand (LLD 7 sections 7.2, 7.4 and 9.2): pick then confirm, one `confirmSubmission`, no optimistic game state. The pitch
// lives in its dock after the hand row; the compact media rule makes the Play-only bar sticky below it (#206).
import { TEXT_LIMITS } from "@dc/contracts";
import { lazy, Suspense, useEffect, useId, useState } from "react";
import { t } from "../i18n/t";
import { fitFontPx, HAND_CARD_FIT_K } from "../table/slots";
import { Card } from "../ui/Card";
import { useRovingRadios } from "../ui/roving";
import { Button, Loading, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { Toast } from "../ui/Toast";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { GreenCard, JudgeLine, judgeSubtitle, useLiveView } from "./roundUi";
import { useSelection } from "./selection";

const Bookmark = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.Bookmark })));

export function Hand() {
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  const ids = player?.you.hand.map((c) => c.id) ?? [];
  const selection = useSelection(round?.number ?? 0, round?.phase ?? "", ids);
  const { send, error } = useSend();
  const locked = useLocked("submit");
  const [pitch, setPitch] = useState("");
  const pitchId = useId();
  const hand = player?.you.hand ?? [];
  const roving = useRovingRadios(hand.length, hand.findIndex((c) => c.id === selection.selected));
  const roundNumber = round?.number ?? null;
  // The pitch draft belongs to one round (#151): a new round starts blank, and it is never persisted.
  useEffect(() => setPitch(""), [roundNumber]);

  if (!player) return <Screen id="hand"><Loading /></Screen>;
  if (!round) return <Screen id="hand"><Loading rows={7} /></Screen>;
  const selected = player.you.hand.find((c) => c.id === selection.selected) ?? null;

  const pitchOn = player.settings.variants.pitch;
  // Code points of the cleaned text, as the server counts them (LLD 7 OQ5; engine `clean`: NFC, trim, collapsed whitespace), never UTF-16 units and never maxLength. The trimmed text is what is sent.
  const pitchText = pitch.trim();
  const pitchLength = [...pitch.normalize("NFC").trim().replace(/\s+/gu, " ")].length;
  const pitchOver = pitchOn && pitchLength > TEXT_LIMITS.pitch;

  const play = async () => {
    if (!selected || pitchOver) return;
    const outcome = await send("confirmSubmission", pitchOn && pitchText !== "" ? { cardId: selected.id, pitch: pitchText } : { cardId: selected.id });
    if (outcome.kind === "rejected" && outcome.reason === "STALE") selection.stale();
    // The card is not in the server's hand (LLD 7 section 9.4): drop the pick, show the copy, never resend.
    if (outcome.kind === "rejected" && outcome.reason === "NOT_IN_HAND") selection.clear();
  };

  return (
    <Screen id="hand" round={round.number}>
      <SceneHeading screen="hand" title={t("round.heading", { n: round.number })} subtitle={judgeSubtitle(player)} />
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <h2 className="text-lg font-medium">{t("round.hand", { n: player.you.hand.length })}</h2>
      {/* Compact 144 px cards wrap into rows with no sideways scroll (#221, LLD 7 section 7.3): the hand grows vertically and the
          page scrolls vertically. The 12 px row gap, 8 px column gap and padding keep the selected card's 4 px raise and 5 px
          focus outline clear of the row above, the sides and the top/bottom. `Card` always emits `w-full`, which the built
          CSS orders after `w-36`, so the width needs `!`. Each cell reserves the 44 px bookmark in the bottom-right (!pr-12),
          leaving 84 px text at 0.6 em; the fit uses k=140 for that width. The radio group stays one roving tab stop; the bookmark
          in each cell is a separate native tab stop (LLD 7 sections 7.1a and 7.2). */}
      <div role="radiogroup" aria-label={t("round.hand", { n: player.you.hand.length })} className="flex flex-wrap gap-x-2 gap-y-3 px-1.5 pt-3 pb-2">
        {player.you.hand.map((card, i) => (
          <div key={card.id} data-hand-cell="" className="grid !w-36 shrink-0">
            <Card cardId={card.id} kind="red" text={card.text} compact style={{ fontSize: fitFontPx(card.text, HAND_CARD_FIT_K, 18, 11) }} className="col-start-1 row-start-1 !w-36 shrink-0 !pr-12" interactive selected={selection.selected === card.id} disabled={locked} onSelect={() => selection.select(card.id)} {...roving.item(i)} />
            {card.text.trim() !== "" && <Suspense fallback={null}><Bookmark text={card.text} className="col-start-1 row-start-1 justify-self-end self-end" /></Suspense>}
          </div>
        ))}
      </div>
      {selection.notice && <Toast onDismiss={selection.dismissNotice}>{t(selection.notice === "stale" ? "round.stale" : "round.withdrawn")}</Toast>}
      {error}
      <div data-confirm-region className="sticky bottom-0 mt-auto flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
        {pitchOn && (
          <div data-pitch-dock className="flex flex-col gap-1">
            <label htmlFor={pitchId} className="text-sm font-medium">{t("round.pitchLabel")}</label>
            <input
              id={pitchId}
              value={pitch}
              disabled={locked}
              autoComplete="off"
              placeholder={t("round.pitchHint")}
              aria-invalid={pitchOver ? true : undefined}
              aria-describedby={`${pitchId}-hint ${pitchId}-count`}
              onChange={(e) => setPitch(e.target.value)}
              className="min-h-11 rounded-lg border border-muted bg-bg px-3 placeholder:text-muted"
            />
            <span id={`${pitchId}-hint`} data-pitch-hint className="text-sm text-muted">{t("round.pitchHint")}</span>
            <span id={`${pitchId}-count`} data-pitch-count className={`text-sm ${pitchOver ? "text-danger" : "text-muted"}`}>{t("round.pitchCount", { n: pitchLength, max: TEXT_LIMITS.pitch })}</span>
          </div>
        )}
        <div data-confirm-bar className="flex flex-col gap-2">
          <Button className="[overflow-wrap:anywhere]" disabled={selected === null || locked || pitchOver} onClick={() => void play()}>
            {selected ? t("round.confirmPlay", { text: selected.text }) : t("round.playPrompt")}
          </Button>
          <SlotStatus slot="submit" />
        </div>
      </div>
    </Screen>
  );
}
