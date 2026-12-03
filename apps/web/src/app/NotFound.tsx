import { Link } from "wouter";
import { t } from "../i18n/t";

export function NotFound() {
  return (
    <main data-screen="not-found" className="p-4">
      <h1 className="text-2xl font-semibold">{t("notFound.title")}</h1>
      <Link href="/">{t("notFound.home")}</Link>
    </main>
  );
}
