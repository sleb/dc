import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useHostUser } from "../app/hostUser";
import { useServices } from "../app/services";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import type { GameRecord } from "../session/registry";
import { isOutdated } from "../session/redeem";
import { blockApp } from "../session/sessionStore";
import { Button, ErrorText, Loading, Screen, Title } from "../ui/kit";
import { hostGameLabel, isFinalPhase, rememberedLabel } from "./gameLabels";
import { JoinForm } from "./JoinForm";
import { useJoinSwitch } from "./SwitchSeat";
const PasteLink = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.PasteLink }))); // rare, after a tap: rides the Sheets chunk (#203 entry budget)

/** `/` (LLD 7 section 7.2). */
export function Home() {
  const [, navigate] = useLocation();
  const [pasting, setPasting] = useState(false);
  const { ask, question } = useJoinSwitch();
  // The join question is this screen's content while it is open, not a second screen inside Home (LLD 7 section 2.4).
  if (question) return <Screen id="home">{question}</Screen>;
  return (
    <Screen id="home">
      <Title>{h("app.name")}</Title>
      <JoinForm onSwitch={ask} onJoined={(gameId) => navigate(`/g/${gameId}`)} />
      {pasting ? <Suspense fallback={null}><PasteLink /></Suspense> : <Button look="ghost" onClick={() => setPasting(true)}>{t("paste.open")}</Button>}
      <YourGames />
      <Link href="/host" className="underline">{h("home.host")}</Link>
    </Screen>
  );
}

type HostRow = Parameters<typeof hostGameLabel>[0] & { gameId: string };

/** The games this device remembers, then any others the signed-in host owns; each once. */
function YourGames() {
  const services = useServices();
  const user = useHostUser();
  const [remembered, setRemembered] = useState<(GameRecord & { gameId: string })[] | null>(null);
  const [hosted, setHosted] = useState<HostRow[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stale = false;
    // Blocked or broken storage reads as "nothing remembered" (LLD 7 section 6.1).
    void services.registry.listGames().then(
      (games) => stale || setRemembered(games),
      () => stale || setRemembered([]),
    );
    return () => void (stale = true);
  }, [services]);

  useEffect(() => {
    if (!user) return;
    let stale = false;
    const fail = (e?: unknown) => {
      if (isOutdated(e)) blockApp("outdated");
      else if (!stale) setFailed(true);
    };
    void services.host.games().then((res) => {
      if (res.ok) {
        if (!stale) setHosted(res.games);
      } else if (res.reason === "CLIENT_OUTDATED") blockApp("outdated");
      else fail();
    }, fail);
    return () => void (stale = true);
  }, [services, user]);

  const rows = new Map<string, string>((remembered ?? []).map((g) => [g.gameId, rememberedLabel(g)]));
  // Finished games live on /games (#178): this device saw Over (finalPhase) or the host list says so.
  const done = new Set((remembered ?? []).filter((g) => g.finalPhase).map((g) => g.gameId));
  for (const g of hosted) {
    // The host list knows more about a hosted game than the registry does; a seat entry keeps the player's name.
    if (remembered?.find((r) => r.gameId === g.gameId)?.role !== "seat") rows.set(g.gameId, hostGameLabel(g));
    if (isFinalPhase(g.phase)) done.add(g.gameId);
  }
  if (remembered === null) return <Loading rows={1} />;
  const open = [...rows].filter(([gameId]) => !done.has(gameId));
  if (rows.size === 0 && !failed) return null;
  return (
    <section className="flex flex-col gap-2">
      {(open.length > 0 || failed) && <h2 className="text-xl font-semibold">{h("home.games")}</h2>}
      {failed && <ErrorText>{h("host.listError")}</ErrorText>}
      <ul className="flex flex-col gap-2">
        {open.map(([gameId, label]) => (
          <li key={gameId}>
            <Link href={`/g/${gameId}`} className="block min-h-11 rounded-lg border border-muted p-3">{label}</Link>
          </li>
        ))}
      </ul>
      {done.size > 0 && <Link href="/games" className="underline">{h("past.title")}</Link>}
    </section>
  );
}
