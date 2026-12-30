// A static primer above the red list (#150, #234, LLD 7 section 7.2): how a turn works as a numbered panel and three
// illustrative green-to-red chip pairs. Props-free and state-free by design: it shows static copy only, so nothing live
// or private can reach it. Its utilities and card tokens reuse existing emitted classes and CSS only.
import { h, type LazyKey } from "../i18n/lazyCopy";
import { t } from "../i18n/t";

const STEPS: LazyKey[] = ["write.primerJudge", "write.primerPlay", "write.primerPick"] as const;
const PAIRS: readonly (readonly [LazyKey, LazyKey])[] = [
  ["write.primerGreen1", "write.primerRed1"],
  ["write.primerGreen2", "write.primerRed2"],
  ["write.primerGreen3", "write.primerRed3"],
] as const;

const CHIP = {
  green: "inline-flex min-w-0 items-center gap-1 rounded-t-[26px] rounded-b-lg bg-card-green px-2 py-1 text-sm font-semibold text-card-green-text",
  red: "inline-flex min-w-0 items-center gap-1 rounded-lg bg-card-red px-2 py-1 text-sm font-semibold text-card-red-text",
} as const;

export function WritingPrimer() {
  return (
    <section data-part="writing-primer" className="flex flex-col gap-1 rounded-xl border border-muted bg-seat p-3">
      <h2 className="text-base font-medium">{h("write.primerTitle")}</h2>
      <ol className="flex flex-col gap-1 text-sm text-muted" style={{ listStyleType: "decimal", paddingInlineStart: "1.25rem" }}>
        {STEPS.map((key) => (
          <li key={key}>{h(key)}</li>
        ))}
      </ol>
      <ul aria-label={h("write.primerSamples")} className="flex flex-col gap-2 text-sm">
        {PAIRS.map(([greenKey, redKey]) => (
          <li key={greenKey} className="flex flex-wrap items-center gap-2">
            <span data-kind="green" className={CHIP.green}>
              <span className="font-semibold">{t("card.green")}</span>{" "}
              <span>{h(greenKey)}</span>
            </span>
            <span aria-hidden="true" className="text-muted">{"→"}</span>
            <span data-kind="red" className={CHIP.red}>
              <span className="font-semibold">{t("card.red")}</span>{" "}
              <span>{h(redKey)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted">{h("write.primerExamplesOnly")}</p>
    </section>
  );
}

/** The writing screen's primer and static explainer/empty note (#267 ruling A): all copy and markup stay in lazy Sheets. */
export function WriteIntro({ empty }: { empty: boolean }) {
  return (
    <>
      <WritingPrimer />
      <p className="text-sm text-muted">{h("write.redWhat")}</p>
      <p className="text-sm text-muted">{h("write.greenWhat")}</p>
      {empty && <p className="text-sm text-muted">{h("write.empty")}</p>}
    </>
  );
}
