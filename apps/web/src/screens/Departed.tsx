import { Link } from "wouter";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Screen, Title } from "../ui/kit";

/** A departed view's reason (LLD 7 section 7.2). An unknown reason falls back to the ended copy. */
export const departedText = (reason: string): string =>
  h(reason === "left" ? "departed.left" : reason === "removed" ? "departed.removed" : "departed.gone");

/** Departed (LLD 7 sections 7.2, WC11): the reason and Home. Watch and Join are unowned, so neither is offered. */
export function Departed({ reason }: { reason: string }) {
  return (
    <Screen id="departed">
      <Title>{departedText(reason)}</Title>
      <Link href="/" className="underline">{t("notFound.home")}</Link>
    </Screen>
  );
}
