// What a screen shows around a command (LLD 7 section 5.2): the slot's state and the last refusal.
import type { ClientCommandType } from "@dc/contracts";
import { useEffect, useState } from "react";
import type { Message, Outcome } from "../commands/client";
import type { PayloadOf, Slot } from "../commands/intent";
import { useCommand, useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { createStore, useStore } from "../lib/store";
import { Toast } from "../ui/Toast";
import { Button, ErrorText } from "../ui/kit";

type Notice = { gameId: string; round: number | null; message: Message };
/** The rejection that must survive a screen change: tab B's ALREADY_SUBMITTED is information shown alongside the view. */
const noticeStore = createStore<{ notice: Notice | null }>({ notice: null });
export const resetCommandNotice = (): void => noticeStore.set({ notice: null });

export function useSend() {
  const game = useGameSession();
  const view = useGame((s) => s.view);
  const round = view?.kind === "live" ? view.round?.number ?? null : null;
  const [error, setError] = useState<Message | null>(null);
  const send = async <T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Promise<Outcome> => {
    setError(null);
    const outcome = await game.send(type, payload);
    if (outcome.kind === "rejected" || outcome.kind === "failed") {
      if (outcome.kind === "rejected" && outcome.reason === "ALREADY_SUBMITTED") {
        // Information, not a second copy of the sending screen's error (the review found it rendered twice).
        noticeStore.set({ notice: { gameId: game.gameId, round, message: outcome.message } });
      } else {
        setError(outcome.message);
      }
    }
    return outcome;
  };
  return { send, error: error && <ErrorText>{t(error.key, error.params)}</ErrorText> };
}

/** Game-level so the losing tab's "already played" information is still on screen once the view shows Submitted. */
export function CommandNotice({ gameId }: { gameId: string }) {
  const notice = useStore(noticeStore, (s) => s.notice);
  const view = useGame((s) => s.view);
  const round = view?.kind === "live" ? view.round?.number ?? null : null;
  // The notice describes one round only, and leaving the game must not bring it back on return.
  useEffect(() => {
    if (notice !== null && notice.round !== round) resetCommandNotice();
  }, [notice, round]);
  useEffect(() => resetCommandNotice, []);
  if (!notice || notice.gameId !== gameId || notice.round !== round) return null;
  return (
    <div data-command-notice className="mx-auto w-full max-w-xl px-4">
      <Toast onDismiss={resetCommandNotice}>{t(notice.message.key, notice.message.params)}</Toast>
    </div>
  );
}

/** True while the slot takes no new tap: nothing confirmed yet (WC14), or a command on its way. */
export function useLocked(slot: Slot): boolean {
  const confirmed = useGame((s) => s.confirmed);
  const state = useCommand(slot);
  return !confirmed || (state !== undefined && state.phase !== "still_trying");
}

export function SlotStatus({ slot }: { slot: Slot }) {
  const game = useGameSession();
  const state = useCommand(slot);
  const offline = useGame((s) => s.conn === "offline");
  // A rate limit is already on screen as the refusal that caused it.
  if (!state || state.phase === "limited") return null;
  if (offline) return <p role="status">{t("command.offline")}</p>;
  if (state.phase === "still_trying") return <Button look="ghost" onClick={() => game.retry(slot)}>{t("command.unconfirmed")}</Button>;
  return <p role="status">{t(state.phase === "pending" ? "command.sending" : "command.retrying")}</p>;
}
