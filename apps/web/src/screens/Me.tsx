import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useServices } from "../app/services";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Confirm, Loading, Note, Screen, Title } from "../ui/kit";
import { usePersonalLink } from "../ui/Sheets";
import { SlotStatus, useLocked, useSend } from "./commandUi";

/** `/g/:id/me` of an open game (LLD 7 section 7.2). Notifications and diagnostics come later (M6). */
export function MeLive({ gameId }: { gameId: string }) {
  const view = useGame((s) => s.view);
  const game = useGameSession();
  const [, navigate] = useLocation();
  const [asking, setAsking] = useState(false);
  const { send, error } = useSend();
  const locked = useLocked("lifecycle");
  const host = game.kind === "host";
  const you = view?.audience === "player" ? view.you : null;
  const name = view && view.audience !== "departed" && you ? view.players.find((p) => p.id === you.playerId)?.name : null;

  const leave = async () => {
    const outcome = await send("leave", {});
    if (outcome.kind === "applied") navigate(`/g/${gameId}`);
  };

  return (
    <Screen id="me">
      <Title>{t("screen.me")}</Title>
      {!view ? (
        <Loading />
      ) : (
        <>
          {name && <p className="break-all text-xl">{name}</p>}
          {host ? <p>{t("me.hostNote")}</p> : <PersonalLink gameId={gameId} />}
          <SlotStatus slot="lifecycle" />
          {error}
          {you && <Button look="danger" disabled={locked} onClick={() => setAsking(true)}>{t("me.leave")}</Button>}
        </>
      )}
      <Link href={`/g/${gameId}`} className="underline">{t("me.back")}</Link>
      {asking && (
        <Confirm title={t("me.leaveTitle")} body={t(host ? "me.leaveHost" : "me.leaveSeat")} action={t("me.leaveConfirm")} onConfirm={() => void leave()} onClose={() => setAsking(false)} />
      )}
    </Screen>
  );
}

function PersonalLink({ gameId }: { gameId: string }) {
  const services = useServices();
  const link = usePersonalLink(gameId);
  if (link === undefined) return <Loading rows={1} />;
  if (link === null) return <Note>{t("me.noLink")}</Note>;
  return (
    <>
      <Note>{t("saveLink.body")}</Note>
      <Button look="ghost" onClick={() => void services.copy(link).catch(() => {})}>{t("link.copy")}</Button>
    </>
  );
}
