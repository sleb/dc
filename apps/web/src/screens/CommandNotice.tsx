import { useEffect } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { useStore } from "../lib/store";
import { Toast } from "../ui/Toast";
import { noticeStore } from "./commandUi";

export const resetCommandNotice = (): void => noticeStore.set({ notice: null });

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
