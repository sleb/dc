import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useServices } from "../app/services";
import { t } from "../i18n/t";
import type { NeedsLinkReason } from "../session/sessionStore";
import { Screen, Title } from "../ui/kit";
import { PasteLink } from "./PasteLink";

/** The recovery screen (LLD 7 section 3.2). */
export function NeedsLink({ gameId, reason, retryAfterSec, name }: { gameId: string; reason: NeedsLinkReason; retryAfterSec?: number; name?: string }) {
  const services = useServices();
  const [remembered, setRemembered] = useState<string | null>(null);
  useEffect(() => {
    if (name !== undefined) return;
    let stale = false;
    void services.registry.getGame(gameId).then(
      (g) => stale || setRemembered(g?.name ?? null),
      () => {},
    );
    return () => void (stale = true);
  }, [services, gameId, name]);
  const detail =
    reason === "notFound" ? t("needsLink.notFound") : reason === "revoked" ? t("needsLink.revoked") : reason === "failed" ? t("needsLink.failed") : reason === "rateLimited" ? t("needsLink.rateLimited", { sec: retryAfterSec ?? 0 }) : null;
  const shown = name ?? remembered;
  return (
    <Screen id="needs-link">
      <Title>{t("needsLink.title")}</Title>
      {detail && <p>{detail}</p>}
      {shown && <p>{t("needsLink.playingAs", { name: shown })}</p>}
      <p>{t("needsLink.body")}</p>
      <PasteLink gameId={gameId} />
      <Link href="/host" className="underline">{t("needsLink.host")}</Link>
      <Link href="/" className="underline">{t("home.back")}</Link>
    </Screen>
  );
}
