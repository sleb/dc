import { useEffect, useState } from "react";
import { useServices } from "../app/services";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { useStore } from "../lib/store";
import { uiStore } from "../lib/uiStore";
import { CopyButton } from "./CopyButton";
import { Dialog } from "./dialog";
import { Button, Note } from "./kit";

// The close/read helpers live in this lazy chunk so the entry keeps only the shared store and openSheet (LLD 7 section 10.1).
const closeSheet = (): void => uiStore.set({ sheet: null });
const useSheet = () => useStore(uiStore, (s) => s.sheet);

/** The share and save-your-link sheets of one game (LLD 7 sections 6.1 and 7.4). */
export function GameSheets({ gameId }: { gameId: string }) {
  const sheet = useSheet();
  if (sheet?.gameId !== gameId) return null;
  return sheet.kind === "share" ? <ShareSheet gameId={gameId} roomCode={sheet.roomCode} /> : <SaveLinkSheet gameId={gameId} {...(sheet.link !== undefined && { link: sheet.link })} />;
}

export function ShareSheet({ gameId, roomCode, onClose = closeSheet }: { gameId: string; roomCode: string; onClose?: () => void }) {
  const services = useServices();
  const url = `${services.origin}/g/${gameId}`;
  return (
    <Dialog title={h("share.title")} onClose={onClose}>
      <p>{h("share.code")} <strong className="text-2xl tracking-widest">{roomCode}</strong></p>
      <Note>{h("share.codeLife")}</Note>
      <CopyButton text={roomCode} label={h("share.copyCode")} />
      <p>{h("share.link")} <span className="break-all">{url}</span></p>
      <Note>{h("share.linkLife")}</Note>
      <CopyButton text={url} label={h("share.copyLink")} />
      {services.share && <Button onClick={() => void services.share?.({ url }).catch(() => {})}>{h("share.share")}</Button>}
      <Button look="ghost" onClick={onClose}>{h("share.close")}</Button>
    </Dialog>
  );
}

/** The personal link, built from the stored secret; the link itself is never put on screen. */
export function usePersonalLink(gameId: string): string | null | undefined {
  const services = useServices();
  const [link, setLink] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    void services.registry.getSeat(gameId).then(
      (seat) => stale || setLink(seat ? `${services.origin}/g/${gameId}#k=${seat.secret}` : null),
      () => stale || setLink(null),
    );
    return () => void (stale = true);
  }, [services, gameId]);
  return link;
}

/** The link from the join response covers the device whose seat could not be stored (LLD 7 section 6.1). */
function SaveLinkSheet({ gameId, link: fromJoin }: { gameId: string; link?: string }) {
  const services = useServices();
  const stored = usePersonalLink(gameId);
  const link = fromJoin ?? stored;
  if (!link) return null;
  return (
    <Dialog title={h("saveLink.title")} onClose={closeSheet}>
      <p>{h("saveLink.body")}</p>
      <CopyButton text={link} label={h("link.copy")} look="primary" />
      {services.share && <Button look="ghost" onClick={() => void services.share?.({ url: link }).catch(() => {})}>{h("link.share")}</Button>}
      <Button look="ghost" onClick={closeSheet}>{h("saveLink.continue")}</Button>
    </Dialog>
  );
}

/** The writing primer and the table-talk picker ride this lazy chunk like the sheets (LLD 7 section 10.1); Write and
 * GameBody mount them through null Suspense fallbacks. */
export { WritingPrimer, WriteIntro } from "../screens/writingPrimer";
export { WriteExamples, WriteLegacy } from "../screens/writeExtras";
export { TalkPicker } from "../screens/TalkPicker";
export { JudgeReveal } from "../screens/JudgeReveal";
export { JudgeWait } from "../screens/JudgeWait";
export { JudgingWait } from "../screens/JudgingWait";
export { CommandNotice } from "../screens/CommandNotice";
export { Board } from "../screens/Board";
export { Paused } from "../screens/Paused";
export { SitOut } from "../screens/SitOut";
export { Departed } from "../screens/Departed";
export { Gone } from "../screens/Gone";
export { Over } from "../screens/Over";
export { DepartureNotice } from "../screens/DepartureNotice";
export { NeedsLink } from "../screens/NeedsLink";
export { PasteLink } from "../screens/PasteLink";
export { TalkBubbles } from "../table/TalkBubbles";
export { Confirm, Dialog } from "./dialog";
export { ResultFrame } from "../table/ResultFrame";
export { feltGreenRadius, RESULT_SPARKLES, type ResultSparkleColour } from "../table/resultLayout";
export { ResultScene } from "../table/ResultScene";
export { UpdateBanner } from "../app/UpdateBanner";
export { Bookmark } from "../bookmarks/Bookmark";
export { useSavedCards } from "../bookmarks/state";
