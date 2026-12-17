// A static primer above the red list (#150, LLD 7 section 7.2): how a turn works and three illustrative pairings.
// Props-free and state-free by design: it shows static copy only, so nothing live or private can reach it.
import { h } from "../i18n/lazyCopy";

const PAIRS = ["write.primerPair1", "write.primerPair2", "write.primerPair3"] as const;

export function WritingPrimer() {
  return (
    <section data-part="writing-primer" className="flex flex-col gap-1">
      <h2 className="text-base font-medium">{h("write.primerTitle")}</h2>
      <p className="text-sm text-muted">{h("write.primerJudge")}</p>
      <p className="text-sm text-muted">{h("write.primerPlay")}</p>
      <p className="text-sm text-muted">{h("write.primerPick")}</p>
      <ul aria-label={h("write.primerSamples")} className="text-sm text-muted">
        {PAIRS.map((key) => (
          <li key={key}>{h(key)}</li>
        ))}
      </ul>
    </section>
  );
}
