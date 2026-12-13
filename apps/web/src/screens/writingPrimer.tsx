// The static writing primer (#150, LLD 7 section 7.2): how a round works and three illustrative green/red pairs, above the
// red list. Props-free and static on purpose: it reads no view, round, draft or seat, so nothing private can reach it. It
// lives on the M5 Write screen; the 6.4 table scene carries it forward (LLD 7 section 7.1a).
import { t } from "../i18n/t";

const PAIRS = ["write.primerPair1", "write.primerPair2", "write.primerPair3"] as const;

export function WritingPrimer() {
  return (
    <section data-writing-primer className="flex flex-col gap-2">
      <h2 className="text-lg font-medium">{t("write.primerTitle")}</h2>
      <p className="text-sm text-muted">{t("write.primerJudge")}</p>
      <p className="text-sm text-muted">{t("write.primerPlay")}</p>
      <p className="text-sm text-muted">{t("write.primerPick")}</p>
      <ul aria-label={t("write.primerSamples")} className="flex flex-col gap-1">
        {PAIRS.map((key) => (
          <li key={key} className="text-sm">{t(key)}</li>
        ))}
      </ul>
    </section>
  );
}
