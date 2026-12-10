// The shared pieces of the round screens (LLD 7 sections 7.2, 7.4 and 9): the green card, the judge line, progress and
// scores. Owners only ever come from `players[]`; a round's cards never carry one.
import type { GameViewLoose } from "@dc/contracts";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";

export type LiveView = Extract<GameViewLoose, { kind: "live" }>;
export type LivePlayer = Extract<GameViewLoose, { kind: "live"; audience: "player" }>;

/** The screen renders only from an applied live view; a null or wrong-audience view is the caller's guard. */
export function useLiveView(): LiveView | null {
  const view = useGame((s) => s.view);
  return view !== null && view.kind === "live" ? view : null;
}

export const playerName = (view: LiveView, id: string | null): string | null => (id === null ? null : view.players.find((p) => p.id === id)?.name ?? null);

/** Why the game is paused and what happens next (#129, LLD 7 section 7.2), from `pause` alone: counts, no person. Nothing when it is null.
 * Separate keys for one and for more, rather than string surgery; an unknown cause from a newer server still gets the count. */
export function PauseReason({ view }: { view: LiveView }) {
  const pause = view.pause;
  if (pause === null) return null;
  const resume = pause.cause === "too_few_active" ? "pause.resumeActive" : pause.cause === "too_few_seated" ? "pause.resumeSeated" : null;
  return (
    <>
      <p>{pause.needed === 1 ? t("pause.needOne") : t("pause.needMany", { n: pause.needed })}</p>
      {resume !== null && <p>{t(resume)}</p>}
    </>
  );
}

export function JudgeLine({ view }: { view: LiveView }) {
  const name = playerName(view, view.round?.judgeId ?? null);
  return name === null ? null : <p data-judge={name}>{t("round.judge", { name })}</p>;
}

export function GreenCard({ view }: { view: LiveView }) {
  const green = view.round?.green;
  if (!green) return null;
  return (
    <section aria-label={t("round.greenCard")}>
      <Card kind="green" text={green.text} />
    </section>
  );
}

/** "N of M have played", then who has and who we wait on, in `expected` order. */
export function Progress({ view }: { view: LiveView }) {
  const round = view.round;
  if (!round) return null;
  const submitted = new Set(round.submittedBy);
  const played = round.expected.filter((id) => submitted.has(id));
  const waiting = round.expected.filter((id) => !submitted.has(id));
  const names = (ids: string[]) => ids.flatMap((id) => {
    const name = playerName(view, id);
    return name === null ? [] : [name];
  });
  return (
    <div className="flex flex-col gap-1">
      <p>{t("round.playedCount", { n: played.length, m: round.expected.length })}</p>
      <p className="text-sm text-muted">
        {t("round.progress", { played: names(played).join(", ") || t("round.nobody"), waiting: names(waiting).join(", ") || t("round.nobody") })}
      </p>
    </div>
  );
}

export function Scores({ view }: { view: LiveView }) {
  const sorted = [...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);
  return (
    <ol aria-label={t("round.scores")} data-scores className="flex flex-col gap-1">
      {sorted.map((p) => (
        <li key={p.id} className="flex min-h-11 items-center justify-between gap-3">
          <span data-name className="break-all">{p.name}</span>
          <span className="font-semibold">{p.score}</span>
        </li>
      ))}
    </ol>
  );
}
