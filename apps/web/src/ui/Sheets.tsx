import { useEffect, useState } from "react";
import { useServices } from "../app/services";
import { t } from "../i18n/t";
import { closeSheet, useSheet } from "../lib/uiStore";
import { Button, Dialog, Note } from "./kit";

/** The share and save-your-link sheets of one game (LLD 7 sections 6.1 and 7.4). */
export function GameSheets({ gameId }: { gameId: string }) {
  const sheet = useSheet();
  if (sheet?.gameId !== gameId) return null;
  return sheet.kind === "share" ? <ShareSheet gameId={gameId} roomCode={sheet.roomCode} /> : <SaveLinkSheet gameId={gameId} {...(sheet.link !== undefined && { link: sheet.link })} />;
}

export function ShareSheet({ gameId, roomCode, onClose = closeSheet }: { gameId: string; roomCode: string; onClose?: () => void }) {
  const services = useServices();
  const url = `${services.origin}/g/${gameId}`;
  const copy = (text: string) => void services.copy(text).catch(() => {});
  return (
    <Dialog title={t("share.title")} onClose={onClose}>
      <p>{t("share.code")} <strong className="text-2xl tracking-widest">{roomCode}</strong></p>
      <Note>{t("share.codeLife")}</Note>
      <Button look="ghost" onClick={() => copy(roomCode)}>{t("share.copyCode")}</Button>
      <p>{t("share.link")} <span className="break-all">{url}</span></p>
      <Note>{t("share.linkLife")}</Note>
      <Button look="ghost" onClick={() => copy(url)}>{t("share.copyLink")}</Button>
      {services.share && <Button onClick={() => void services.share?.({ url }).catch(() => {})}>{t("share.share")}</Button>}
      <Button look="ghost" onClick={onClose}>{t("share.close")}</Button>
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
    <Dialog title={t("saveLink.title")} onClose={closeSheet}>
      <p>{t("saveLink.body")}</p>
      <Button onClick={() => void services.copy(link).catch(() => {})}>{t("link.copy")}</Button>
      {services.share && <Button look="ghost" onClick={() => void services.share?.({ url: link }).catch(() => {})}>{t("link.share")}</Button>}
      <Button look="ghost" onClick={closeSheet}>{t("saveLink.continue")}</Button>
    </Dialog>
  );
}
