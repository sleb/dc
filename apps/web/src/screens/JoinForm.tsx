import { TEXT_LIMITS, type JoinTarget } from "@dc/contracts";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useServices } from "../app/services";
import { errorCopy } from "../commands/errorCopy";
import type { MessageKey } from "../i18n/en";
import { t } from "../i18n/t";
import { openSheet } from "../lib/uiStore";
import { joinGame, readPending, type JoinDeps } from "../session/join";
import { blockApp } from "../session/sessionStore";
import { Button, ErrorText, Field, Note } from "../ui/kit";
import { SwitchSeat } from "./SwitchSeat";

type Problem = { key: MessageKey; reason?: string };

/** Seconds left until `until`, re-rendering each second while there are any. */
function useCountdown(until: number, now: () => number): number {
  const [, tick] = useState(0);
  const left = Math.max(0, Math.ceil((until - now()) / 1000));
  useEffect(() => {
    if (left === 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), 1000);
    return () => clearTimeout(timer);
  });
  return left;
}

/** Name, and the room code when the game is not already known (`gameId`). The code and name are sent together. */
export function JoinForm({ gameId, onJoined }: { gameId?: string; onJoined?: (gameId: string) => void }) {
  const services = useServices();
  // After a reload mid-join, the held attempt comes back, so the next tap sends the same key (LLD 7 section 6.1).
  const [held] = useState(() => {
    const p = readPending(services.join.session);
    if (!p) return null;
    if (gameId) return "gameId" in p.target && p.target.gameId === gameId ? p : null;
    return "code" in p.target ? p : null;
  });
  const [code, setCode] = useState(held && "code" in held.target ? held.target.code : "");
  const [name, setName] = useState(held?.displayName ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [asking, setAsking] = useState<{ gameId: string; name: string | null; answer: (yes: boolean) => void } | null>(null);
  const locked = useCountdown(lockedUntil, services.now);
  const length = [...name].length;
  const ready = !busy && locked === 0 && name.trim() !== "" && length <= TEXT_LIMITS.name && (gameId !== undefined || code.trim().length === 4);
  // The same question a rejoin link asks; the form owns it because Home is not a game route (LLD 7 section 2.4).
  const deps = useMemo<JoinDeps>(
    () => ({
      ...services.join,
      confirmSwitch: (switchGameId, switchName) => new Promise<boolean>((answer) => setAsking({ gameId: switchGameId, name: switchName, answer })),
    }),
    [services],
  );

  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const target: JoinTarget = gameId === undefined ? { code: code.trim().toUpperCase() } : { gameId };
    setProblem(null);
    setBusy(true);
    const result = await joinGame(target, name.trim(), deps);
    setBusy(false);
    if (result.kind === "joined") {
      openSheet({ kind: "saveLink", gameId: result.gameId, ...(result.stored ? {} : { link: result.rejoinUrl }) });
      return onJoined?.(result.gameId);
    }
    if (result.kind === "kept") return onJoined?.(result.gameId);
    if (result.kind === "blocked") return blockApp(result.reason);
    if (result.kind !== "rejected") return setProblem({ key: result.kind === "unconfirmed" ? "command.unconfirmed" : "error.generic" });
    if (result.reason === "RATE_LIMITED") return setLockedUntil(services.now() + (result.retryAfterMs ?? 1000));
    setProblem({ key: errorCopy(result.reason, result.detail, "join"), reason: result.reason });
  };

  if (asking) {
    return (
      <SwitchSeat
        gameId={asking.gameId}
        name={asking.name}
        onAnswer={(yes) => {
          const pending = asking;
          setAsking(null);
          pending.answer(yes);
        }}
      />
    );
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void join(e)}>
      {gameId === undefined && (
        <Field label={t("home.code")} value={code} maxLength={8} autoCapitalize="characters" autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      )}
      <Field label={t("name.label")} value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} hint={t("name.count", { n: length, max: TEXT_LIMITS.name })} />
      {locked > 0 && <ErrorText>{t("reject.rateLimited", { seconds: locked })}</ErrorText>}
      {problem && <ErrorText>{t(problem.key)}</ErrorText>}
      {problem?.reason === "NOT_FOUND" && <Note>{t("join.ownLink")}</Note>}
      <Button type="submit" disabled={!ready}>
        {busy ? t("command.sending") : gameId !== undefined && name.trim() ? t("join.as", { name: name.trim() }) : t("home.join")}
      </Button>
    </form>
  );
}
