import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "wouter";
import { useServices } from "../app/services";
import { t } from "../i18n/t";
import { Note, Screen, Title } from "../ui/kit";
import { JoinForm } from "./JoinForm";
import { useJoinSwitch } from "./SwitchSeat";
const PasteLink = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.PasteLink }))); // rare, after a tap: rides the Sheets chunk (#203 entry budget)

/** The invite screen: `/g/:id` with nothing known about the game (LLD 7 section 7.2). There is no "Watch" yet. */
export function Join({ gameId }: { gameId: string }) {
  const services = useServices();
  const [hint, setHint] = useState<string | null>(null);
  const { ask, question } = useJoinSwitch();
  useEffect(() => {
    let stale = false;
    // Only a hint (LLD 7 conflict 15): a failed peek says nothing, and joining is still offered.
    void services.lobbyInfo(gameId).then(
      (res) => {
        if (stale || !res.ok) return;
        setHint("playerCount" in res ? t(res.playerCount === 1 ? "join.soFar.one" : "join.soFar.other", { n: res.playerCount as number }) : t("join.closed"));
      },
      () => {},
    );
    return () => void (stale = true);
  }, [services, gameId]);
  if (question) return <Screen id="invite">{question}</Screen>;
  return (
    <Screen id="invite">
      <Title>{t("join.title")}</Title>
      {hint && <Note>{hint}</Note>}
      <JoinForm gameId={gameId} onSwitch={ask} />
      <details>
        <summary className="min-h-11 cursor-pointer py-2">{t("paste.open")}</summary>
        <Suspense fallback={null}><PasteLink gameId={gameId} /></Suspense>
      </details>
      <Link href="/" className="underline">{t("home.back")}</Link>
    </Screen>
  );
}
