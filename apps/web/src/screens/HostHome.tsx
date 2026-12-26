import { TEXT_LIMITS, type PackId } from "@dc/contracts";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useHostUser } from "../app/hostUser";
import { useServices, type HostUser } from "../app/services";
import { errorCopy } from "../commands/errorCopy";
import { CallError, type CallResponse } from "../firebase/callable";
import type { MessageKey } from "../i18n/en";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { keys } from "../lib/storage";
import { openSheet } from "../lib/uiStore";
import { authErrorKey, recordSend, sendWaitSec, type AuthErrorKey } from "../session/emailLink";
import { isOutdated } from "../session/redeem";
import { blockApp } from "../session/sessionStore";
import { Loading } from "../ui/kit";
import { BackLink, Button, ErrorText, Field, LinkButton, ListRow, Note, Panel, PIXEL_ROW, Screen, Section, Select, Title, useLocation } from "../ui/pixel";
import { hostGameLabel, isFinalPhase } from "./gameLabels";

/** `/host` (LLD 7 section 7.2): sign in by email link, or the host's games and a new one. There is no sign-out yet. */
export function HostHome() {
  const user = useHostUser();
  return (
    <Screen id="host-home">
      {user === undefined ? <Loading /> : user === null ? <SignIn /> : <HostGames user={user} />}
      <BackLink href="/">{t("home.back")}</BackLink>
    </Screen>
  );
}

function SignIn() {
  const services = useServices();
  const [mode, setMode] = useState<"form" | "sent" | "paste">("form");
  const [email, setEmail] = useState(() => services.local.get(keys.hostEmail) ?? "");
  const [link, setLink] = useState("");
  const [error, setError] = useState<{ key: AuthErrorKey | "host.wait" | "host.notALink"; sec?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const wait = sendWaitSec(services.local, services.now());
  useEffect(() => {
    if (mode !== "sent") return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [mode]);

  const attempt = async (op: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await op();
    } catch (e) {
      setError({ key: authErrorKey(e) });
    }
    setBusy(false);
  };

  const send = () => {
    const sec = sendWaitSec(services.local, services.now());
    if (sec > 0) return setError({ key: "host.wait", sec });
    void attempt(async () => {
      await services.auth.sendLink(email.trim());
      services.local.set(keys.hostEmail, email.trim());
      recordSend(services.local, services.now());
      setMode("sent");
    });
  };

  const signInWithPasted = (e: FormEvent) => {
    e.preventDefault();
    if (!services.auth.isSignInLink(link.trim())) return setError({ key: "host.notALink" });
    void attempt(async () => {
      await services.auth.signIn(email.trim(), link.trim());
      services.local.remove(keys.hostEmail);
      // A game opened before this sign-in is still cached as needsLink or invite; resolve it again without a reload.
      await services.restartSessions().catch(() => {});
    });
  };

  const alert = error && <ErrorText>{error.key === "error.generic" ? t("error.generic") : h(error.key, { sec: error.sec ?? 0 })}</ErrorText>;
  const emailField = <Field label={h("host.email")} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />;

  if (mode === "sent") {
    return (
      <>
        <Title>{h("host.sentTitle")}</Title>
        <p>{h("host.sentBody", { email: email.trim() })}</p>
        {alert}
        <Button look="ghost" disabled={busy || wait > 0} onClick={send}>{wait > 0 ? h("host.resendIn", { sec: wait }) : h("host.resend")}</Button>
        <Button look="ghost" onClick={() => (setError(null), setMode("paste"))}>{h("host.paste")}</Button>
        <Button look="ghost" onClick={() => (setError(null), setMode("form"))}>{h("host.otherEmail")}</Button>
      </>
    );
  }
  if (mode === "paste") {
    return (
      <form className="flex flex-col gap-3" onSubmit={signInWithPasted}>
        <Title>{h("host.paste")}</Title>
        {emailField}
        <Field label={h("host.link")} value={link} onChange={(e) => setLink(e.target.value)} />
        {alert}
        <Button type="submit" disabled={busy || !email.trim() || !link.trim()}>{h("host.signIn")}</Button>
        <Button look="ghost" onClick={() => (setError(null), setMode("form"))}>{h("cancel")}</Button>
      </form>
    );
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), send())}>
      <Title>{h("host.title")}</Title>
      <p>{h("host.intro")}</p>
      {emailField}
      {alert}
      <Button type="submit" disabled={busy || !email.trim()}>{h("host.send")}</Button>
      <Button look="ghost" onClick={() => (setError(null), setMode("paste"))}>{h("host.paste")}</Button>
    </form>
  );
}

/** `hostProfile` bootstraps the profile once per signed-in user (LLD 5 section 3.1). */
const profiled = new Set<string>();
type Page = Extract<CallResponse<"listGamesByHost">, { ok: true }>;

function HostGames({ user }: { user: HostUser }) {
  const services = useServices();
  const [games, setGames] = useState<Page["games"] | null>(null);
  const [next, setNext] = useState<Page["next"]>(null);
  const [failed, setFailed] = useState(false);
  /** A double tap on Show more must not append the same page twice. */
  const loading = useRef(false);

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
        setGames((have) => (after && have ? [...have, ...res.games] : res.games));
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
    if (!profiled.has(user.uid)) {
      profiled.add(user.uid);
      // Idempotent and also done server-side by the other host calls: a failure is retried on the next visit.
      services.host.profile().catch((e) => {
        profiled.delete(user.uid);
        if (isOutdated(e)) blockApp("outdated");
      });
    }
    void load();
  }, [services, user.uid, load]);

  const open = (games ?? []).filter((g) => !isFinalPhase(g.phase));
  const hasPast = (games ?? []).some((g) => isFinalPhase(g.phase));

  return (
    <>
      <Title>{h("host.games")}</Title>
      <CreateGame />
      {failed && (
        <>
          <ErrorText>{h("host.listError")}</ErrorText>
          <Button look="ghost" onClick={() => void load(next ?? undefined)}>{t("blocked.retry")}</Button>
        </>
      )}
      {games === null ? (
        !failed && <Loading />
      ) : (
        <>
          {open.length > 0 && (
            <Panel>
              {open.map((g) => (
                <ListRow key={g.gameId} href={`/g/${g.gameId}`}>{hostGameLabel(g)}</ListRow>
              ))}
            </Panel>
          )}
          {open.length === 0 && !next && !failed && <Note>{h("host.noGames")}</Note>}
          {next && <Button look="ghost" onClick={() => void load(next)}>{h("host.more")}</Button>}
          {hasPast && <LinkButton href="/games">{h("past.title")}</LinkButton>}
        </>
      )}
    </>
  );
}

const TARGETS = [2, 3, 4, 5, 6, 7, 8, 9, 10];

/** Host name, score target, profanity filter and content pack; variants and spectators are not offered yet. */
function CreateGame() {
  const services = useServices();
  const [, navigate] = useLocation();
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [filter, setFilter] = useState(true);
  const [pack, setPack] = useState<PackId>("family");
  const [error, setError] = useState<{ key: MessageKey; seconds?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  /** One idempotency key per intent (LLD 7 section 7.4): kept while the request is unchanged and unanswered. */
  const intent = useRef<{ request: string; key: string } | null>(null);
  const length = [...name].length;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const body = { hostName: name.trim(), settings: { targetOverride: target ? Number(target) : null, profanity: filter ? ("on" as const) : ("off" as const), pack } };
    const request = JSON.stringify(body);
    if (intent.current?.request !== request) intent.current = { request, key: services.uuid() };
    setError(null);
    setBusy(true);
    try {
      const res = await services.host.create({ idempotencyKey: intent.current.key, ...body });
      if (res.ok) {
        intent.current = null;
        await services.rememberHost(res.gameId, body.hostName).catch(() => {});
        openSheet({ kind: "share", gameId: res.gameId, roomCode: res.roomCode });
        return navigate(`/g/${res.gameId}`);
      }
      if (res.reason !== "RATE_LIMITED") intent.current = null;
      if (res.reason === "CLIENT_OUTDATED") blockApp("outdated");
      else setError({ key: errorCopy(res.reason, res.detail), ...(res.reason === "RATE_LIMITED" && { seconds: Math.ceil((res.retryAfterMs ?? 1000) / 1000) }) });
    } catch (e) {
      if (isOutdated(e)) blockApp("outdated");
      else if (e instanceof CallError && e.code === "functions/invalid-argument") setError({ key: "reject.invalidArgument" });
      else setError({ key: "command.unconfirmed" });
    }
    setBusy(false);
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void create(e)}>
      <Section>{h("create.title")}</Section>
      <Field label={t("name.label")} value={name} onChange={(e) => setName(e.target.value)} hint={t("name.count", { n: length, max: TEXT_LIMITS.name })} />
      <label className={`${PIXEL_ROW} justify-between`}>
        <span>{t("settings.target")}</span>
        <Select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{t("settings.targetAuto")}</option>
          {TARGETS.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <label className={`${PIXEL_ROW} justify-between`}>
        <span>{t("settings.profanity")}</span>
        <input
          type="checkbox"
          className="size-6"
          checked={filter}
          onChange={(e) => {
            const on = e.target.checked;
            setFilter(on);
            // The adult pack is only offered with the filter off; turning the filter on resets the pick to Family.
            if (on) setPack("family");
          }}
        />
      </label>
      <div
        role="radiogroup"
        aria-labelledby="pack-label"
        // The reason tells AT why Adult is disabled even though a disabled radio is skipped by keyboard navigation.
        aria-describedby={filter ? "pack-reason pack-help" : "pack-help"}
        className="flex flex-col gap-2"
      >
        <span id="pack-label" className="font-mono text-sm font-bold uppercase">{h("settings.pack")}</span>
        {(["family", "adult"] as const).map((value) => (
          <label key={value} className={PIXEL_ROW}>
            <input
              type="radio"
              name="pack"
              value={value}
              className="size-6"
              checked={pack === value}
              // Family is always offered; Adult only while the profanity filter is off.
              disabled={value === "adult" && filter}
              onChange={() => setPack(value)}
            />
            <span>{h(value === "family" ? "settings.packFamily" : "settings.packAdult")}</span>
          </label>
        ))}
        {filter && <p id="pack-reason" className="font-mono text-sm text-muted">{h("settings.packAdultNeedsOff")}</p>}
        <p id="pack-help" className="font-mono text-sm text-muted">{h("settings.packHelp")}</p>
      </div>
      {error && <ErrorText>{t(error.key, { seconds: error.seconds ?? 0 })}</ErrorText>}
      <Button type="submit" disabled={busy || !name.trim() || length > TEXT_LIMITS.name}>{busy ? t("command.sending") : h("create.submit")}</Button>
    </form>
  );
}
