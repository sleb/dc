import { Link } from "wouter";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Screen, Title } from "../ui/kit";

/** Gone (LLD 7 sections 7.2, WC11): the deleted game. No share, no Me link, no game state. */
export function Gone() {
  return (
    <Screen id="gone">
      <Title>{h("gone.title")}</Title>
      <Link href="/" className="underline">{t("notFound.home")}</Link>
    </Screen>
  );
}
