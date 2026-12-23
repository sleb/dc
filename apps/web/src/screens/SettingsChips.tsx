import type { GameViewLoose } from "@dc/contracts";
import { t } from "../i18n/t";

type LiveView = Extract<GameViewLoose, { kind: "live" }>;
const CHIP = "rounded-full bg-tile px-2 py-0.5 text-sm text-fg";
const packLabel = (pack: string): string => (pack === "family" ? t("settings.chipFamily") : pack === "adult" ? t("settings.chipAdult") : t("settings.packUnknown"));

/** The one static pack chip (#233): the host's lobby shows this alone beside the editable controls, never the full chip row. */
export function PackChip({ view }: { view: LiveView }) {
  return <span data-pack-chip className={CHIP}>{packLabel(view.settings.pack)}</span>;
}

/** The shared read-only settings chip row on a seated player's Lobby and the lobby spectator Board (LLD 7 sections 7.2 and 7.4):
 * static text spans on the pinned fg/tile pair, with no control, picker or tab stop. */
export function SettingsChips({ view }: { view: LiveView }) {
  const settings = view.settings;
  return (
    <div data-chips className="flex flex-wrap gap-2">
      <span className={CHIP}>{t("settings.chipTarget", { n: view.target })}</span>
      <span className={CHIP}>{t(settings.profanity === "on" ? "settings.filterOn" : "settings.filterOff")}</span>
      <span className={CHIP}>{t(settings.variants.pitch ? "settings.pitchOn" : "settings.pitchOff")}</span>
      <PackChip view={view} />
    </div>
  );
}
