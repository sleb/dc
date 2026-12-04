import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useServices } from "../app/services";
import { t } from "../i18n/t";
import type { NeedsLinkReason } from "../session/sessionStore";
import { Screen, Title } from "../ui/kit";
import { PasteLink } from "./PasteLink";

/** The recovery screen (LLD 7 section 3.2). */
export function NeedsLink({ gameId, reason, retryAfterSec }: { gameId: string; reason: NeedsLinkReason; retryAfterSec?: number }) {
  const services = useServices();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    void services.registry.getGame(gameId).then(
      (g) => stale || setName(g?.name ?? null),
      () => {},
    );
    return () => void (stale = true);
  }, [services, gameId]);
  const detail =
    reason === "notFound" ? t("needsLink.notFound") : reason === "revoked" ? t("needsLink.revoked") : reason === "failed" ? t("needsLink.failed") : reason === "rateLimited" ? t("needsLink.rateLimited", { sec: retryAfterSec ?? 0 }) : null;
  return (
    <Screen id="needs-link">
      <Title>{t("needsLink.title")}</Title>
      {detail && <p>{detail}</p>}
      {name && <p>{t("needsLink.playingAs", { name })}</p>}
      <p>{t("needsLink.body")}</p>
      <PasteLink gameId={gameId} />
      <Link href="/host" className="underline">{t("needsLink.host")}</Link>
      <Link href="/" className="underline">{t("home.back")}</Link>
    </Screen>
  );
}
