import { TALK_EMOTES, type TalkEmoteId } from "@dc/contracts";
import { useEffect, useState } from "react";
import { useGame } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Button } from "../ui/kit";
import { Dialog } from "../ui/dialog";
import { SlotStatus, useLocked, useSend } from "./commandUi";

/**
 * The table-talk picker (#168; LLD 7 sections 7.1a and 7.2): one 44 px trigger for a seated player in WRITING/PLAYING,
 * opening the existing Dialog sheet of the eight TALK_EMOTES buttons (plus Cancel). No text field; players[].talk is
 * the live state and disables the trigger after one emote. A paused game keeps the trigger visible but disabled and closes
 * the sheet, since the engine rejects setTableTalk with PAUSED. #204: a compact ghost control in the table header, after the
 * standings strip (`GameBody` mounts it there), so it shares the strip's row and the header's motion exemption (pointer and key). The wrapper is
 * `display: contents`: the trigger is a flex item of the header row, and the slot status and error take a full-width line
 * under it. The modal dialog sits in the top layer and owns the active live region while open (section 9.2).
 */
export function TalkPicker() {
  const view = useGame((s) => s.view);
  const { send, error } = useSend();
  const locked = useLocked("talk");
  const [open, setOpen] = useState(false);
  const live = view !== null && view.kind === "live" && view.audience === "player" && (view.phase === "WRITING" || view.phase === "PLAYING") ? view : null;
  const seat = live === null ? undefined : live.players.find((p) => p.id === live.you.playerId);
  const seated = seat !== undefined && seat.status !== "left" && seat.status !== "removed" && seat.departure === null;
  const own = seat !== undefined && seated ? seat.talk ?? null : null;
  const canOpen = live !== null && seated && !live.paused && own === null;
  // Close the sheet (and keep it closed) when the viewer's talk is set, the game pauses, or the picker becomes ineligible.
  useEffect(() => {
    if (!canOpen) setOpen(false);
  }, [canOpen]);
  if (live === null || !seated) return null;
  const choose = (emote: TalkEmoteId) => {
    setOpen(false);
    void send("setTableTalk", { emote });
  };
  return (
    <div data-talk-picker className="contents">
      <Button data-talk-trigger look="ghost" disabled={!canOpen || locked} onClick={() => canOpen && setOpen(true)}>
        {own === null ? h("talk.trigger") : h("talk.said", { emote: own })}
      </Button>
      <div className="w-full">
        <SlotStatus slot="talk" />
        {error}
      </div>
      {open && canOpen && (
        <Dialog title={h("talk.trigger")} onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            {TALK_EMOTES.map((emote) => (
              <Button key={emote} data-talk-emote={emote} onClick={() => choose(emote)}>{emote}</Button>
            ))}
          </div>
          <Button look="ghost" onClick={() => setOpen(false)}>{t("cancel")}</Button>
        </Dialog>
      )}
    </div>
  );
}
