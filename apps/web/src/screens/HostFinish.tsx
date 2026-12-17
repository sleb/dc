import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useServices } from "../app/services";
import { isSafeNext } from "../app/safeNext";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { keys } from "../lib/storage";
import { authErrorKey, type AuthErrorKey } from "../session/emailLink";
import { Button, ErrorText, Field, Screen, Title } from "../ui/kit";

/** `/host/finish`: completes an email-link sign-in, then goes to `next` (LLD 7 section 2.2). */
export function HostFinish() {
  const services = useServices();
  const [, navigate] = useLocation();
  const [url] = useState(() => services.location());
  const [isLink] = useState(() => services.auth.isSignInLink(url));
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AuthErrorKey | null>(null);

  const signIn = useCallback(
    async (address: string) => {
      setError(null);
      setBusy(true);
      try {
        await services.auth.signIn(address, url);
        services.local.remove(keys.hostEmail);
        await services.restartSessions().catch(() => {});
        const next = new URL(url).searchParams.get("next");
        navigate(isSafeNext(next) ? next! : "/host", { replace: true }); // replace: the one-time code leaves the history
      } catch (e) {
        setError(authErrorKey(e));
        setBusy(false);
      }
    },
    [services, url, navigate],
  );

  // Once: the code is single-use, and a StrictMode double effect would spend it twice.
  const tried = useRef(false);
  useEffect(() => {
    const stored = services.local.get(keys.hostEmail);
    if (!isLink || !stored || tried.current) return;
    tried.current = true;
    void signIn(stored);
  }, [isLink, services, signIn]);

  return (
    <Screen id="host-finish">
      <Title>{h(busy ? "host.signingIn" : "screen.hostFinish")}</Title>
      {!isLink && <p>{h("host.notThisPage")}</p>}
      {error && <ErrorText>{error === "error.generic" ? t("error.generic") : h(error)}</ErrorText>}
      {isLink && !busy && (
        <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), void signIn(email.trim()))}>
          <p>{h("host.confirmEmail")}</p>
          <Field label={h("host.email")} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" disabled={!email.trim()}>{h("host.signIn")}</Button>
        </form>
      )}
      <Link href="/host" className="underline">{h(error ? "host.newLink" : "host.backToHost")}</Link>
    </Screen>
  );
}
