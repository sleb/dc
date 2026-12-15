import { TALK_EMOTES, type TalkEmoteId } from "@dc/contracts";
import { useState } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Dialog } from "../ui/kit";
import { useLocked, useSend } from "./commandUi";

/**
 * The table-talk picker (#168; LLD 7 sections 7.1a and 7.2): one 44 px trigger for a seated player in WRITING/PLAYING,
 * opening the existing Dialog sheet of the eight TALK_EMOTES buttons. No text field; players[].talk is the live state and
 * disables the trigger after one emote. Mounted outside TableScene so the dialog owns the active live region (section 9.2).
 */
export function TalkPicker() {
  const view = useGame((s) => s.view);
  const { send, error } = useSend();
  const locked = useLocked("lifecycle");
  const [open, setOpen] = useState(false);
  if (view === null || view.kind !== "live" || view.audience !== "player" || (view.phase !== "WRITING" && view.phase !== "PLAYING")) return null;
  const seat = view.players.find((p) => p.id === view.you.playerId);
  if (seat === undefined || seat.status === "left" || seat.status === "removed" || seat.departure !== null) return null;
  const own = seat.talk ?? null;
  const choose = (emote: TalkEmoteId) => {
    setOpen(false);
    void send("setTableTalk", { emote });
  };
  return (
    <div data-talk-picker className="mx-auto w-full max-w-xl px-4">
      <Button data-talk-trigger disabled={own !== null || locked} onClick={() => own === null && setOpen(true)}>
        {own === null ? t("talk.trigger") : t("talk.said", { emote: own })}
      </Button>
      {error}
      {open && own === null && (
        <Dialog title={t("talk.trigger")} onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            {TALK_EMOTES.map((emote) => (
              <Button key={emote} data-talk-emote={emote} onClick={() => choose(emote)}>{emote}</Button>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
