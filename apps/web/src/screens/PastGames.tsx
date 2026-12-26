import { useCallback, useEffect, useRef, useState } from "react";
import { useHostUser } from "../app/hostUser";
import { useServices } from "../app/services";
import type { CallResponse } from "../firebase/callable";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { isOutdated } from "../session/redeem";
import type { GameRecord } from "../session/registry";
import { blockApp } from "../session/sessionStore";
import { Loading } from "../ui/kit";
import { BackLink, Button, ErrorText, GamesSwitch, ListLink, Note, Screen, Title } from "../ui/pixel";
import { hostGameLabel, isFinalPhase, rememberedLabel } from "./gameLabels";

type Page = Extract<CallResponse<"listGamesByHost">, { ok: true }>;
type Row = { gameId: string; label: string; at: number };
const date = (ms: number): string => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(ms);

/** `/games` (LLD 7 section 7.2): the finished games this device remembers plus the signed-in host's, newest first. */
export function PastGames() {
  const services = useServices();
  const user = useHostUser();
  const [remembered, setRemembered] = useState<(GameRecord & { gameId: string })[] | null>(null);
  const [hosted, setHosted] = useState<Page["games"] | null>(null);
  const [next, setNext] = useState<Page["next"]>(null);
  const [failed, setFailed] = useState(false);
  /** A double tap on Show more must not append the same page twice. */
  const loading = useRef(false);

  useEffect(() => {
    let stale = false;
    // Blocked or broken storage reads as "nothing remembered" (LLD 7 section 6.1).
    void services.registry.listGames().then(
      (games) => stale || setRemembered(games),
      () => stale || setRemembered([]),
    );
    return () => void (stale = true);
  }, [services]);

  const load = useCallback(
    async (after?: NonNullable<Page["next"]>) => {
      if (loading.current) return;
      loading.current = true;
      setFailed(false);
      try {
        const res = await services.host.games(after);
        if (!res.ok) {
          if (res.reason === "CLIENT_OUTDATED") blockApp("outdated");
          else setFailed(true);
          return;
        }
        setHosted((have) => (after && have ? [...have, ...res.games] : res.games));
        setNext(res.next);
      } catch (e) {
        if (isOutdated(e)) blockApp("outdated");
        else setFailed(true);
      } finally {
        loading.current = false;
      }
    },
    [services],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (remembered === null || user === undefined || (user && hosted === null && !failed)) {
    return (
      <Screen id="past-games">
        <Title>{h("past.title")}</Title>
        <GamesSwitch current="past" />
        <Loading />
      </Screen>
    );
  }

  const rows = new Map<string, Row>();
  for (const g of remembered) {
    if (g.finalPhase) rows.set(g.gameId, { gameId: g.gameId, label: [rememberedLabel(g), h(g.finalPhase === "ENDED" ? "phase.ended" : "phase.finished")].join(" · "), at: g.lastOpenedAt });
  }
  for (const g of hosted ?? []) {
    // The host list knows more about a hosted game than the registry does; a seat entry keeps the player's name.
    if (isFinalPhase(g.phase) && !(rows.has(g.gameId) && remembered.find((r) => r.gameId === g.gameId)?.role === "seat")) rows.set(g.gameId, { gameId: g.gameId, label: hostGameLabel(g), at: g.createdAt });
  }
  const sorted = [...rows.values()].sort((a, b) => b.at - a.at);
  return (
    <Screen id="past-games">
      <Title>{h("past.title")}</Title>
      <GamesSwitch current="past" />
      {failed && (
        <>
          <ErrorText>{h("host.listError")}</ErrorText>
          <Button look="ghost" onClick={() => void load(next ?? undefined)}>{t("blocked.retry")}</Button>
        </>
      )}
      {sorted.length === 0 ? (
        !failed && <Note>{h("past.empty")}</Note>
      ) : (
        <ul className="flex flex-col gap-2">
          {sorted.map((row) => (
            <li key={row.gameId}>
              <ListLink href={`/g/${row.gameId}`}>
                <span>{row.label}</span>
                <span className="shrink-0 text-muted">{date(row.at)}</span>
              </ListLink>
            </li>
          ))}
        </ul>
      )}
      {next && <Button look="ghost" onClick={() => void load(next)}>{h("host.more")}</Button>}
      <BackLink href="/">{t("home.back")}</BackLink>
    </Screen>
  );
}
