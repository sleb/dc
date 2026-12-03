import { Redirect } from "wouter";
import { useEffect, type ReactNode } from "react";
import { t } from "../i18n/t";
import { ROUTES } from "../app/routes";
import { realSessionDeps } from "../session/live";
import { startSession, useSession } from "../session/sessionStore";

// Placeholders: 5.4 swaps the bodies (the `data-screen` attribute is what its tests find) without touching routing.
const Screen = ({ id, children }: { id: string; children: ReactNode }) => (
  <main data-screen={id} className="p-4">
    {children}
  </main>
);
const title = (id: string, text: string) => (
  <Screen id={id}>
    <h1 className="text-2xl font-semibold">{text}</h1>
  </Screen>
);

export const Home = () => (
  <Screen id="home">
    <h1 className="text-2xl font-semibold">{t("app.name")}</h1>
  </Screen>
);
export const HostHome = () => title("host-home", t("screen.host"));
export const HostFinish = () => title("host-finish", t("screen.hostFinish"));
export const History = () => title("history", t("screen.history"));
export const Me = () => title("me", t("screen.me"));

function useOpenSession(gameId: string) {
  useEffect(() => void startSession(gameId, realSessionDeps()), [gameId]);
  return useSession(gameId);
}

/** The real NeedsLink screen is 5.4's; this one already carries the recovery copy and the reason. */
export function NeedsLink({ reason, retryAfterSec }: { reason: "missing" | "notFound" | "rateLimited" | "revoked" | "failed"; retryAfterSec?: number }) {
  const detail = reason === "notFound" ? t("needsLink.notFound") : reason === "revoked" ? t("needsLink.revoked") : reason === "failed" ? t("needsLink.failed") : reason === "rateLimited" ? t("needsLink.rateLimited", { sec: retryAfterSec ?? 0 }) : null;
  return (
    <Screen id="needs-link">
      <h1 className="text-2xl font-semibold">{t("needsLink.title")}</h1>
      {detail && <p>{detail}</p>}
      <p>{t("needsLink.body")}</p>
    </Screen>
  );
}

export function Game({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  if (!s || s.status === "resolving" || s.status === "redeeming") return title("loading", t("loading"));
  if (s.status === "needsLink") return <NeedsLink reason={s.reason} {...(s.retryAfterSec === undefined ? {} : { retryAfterSec: s.retryAfterSec })} />;
  if (s.status === "invite") return title("invite", t("screen.invite"));
  if (s.status === "gone" || s.status === "departed") return null; // placeholder screens follow
  return title("game", t("screen.live", { kind: s.kind }));
}

export function HostConsole({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  if (!s || s.status === "resolving" || s.status === "redeeming") return title("loading", t("loading"));
  if (s.status === "live" && s.kind === "host") return title("host-console", t("screen.hostConsole"));
  return <Redirect to={ROUTES.game(gameId)} replace />;
}
