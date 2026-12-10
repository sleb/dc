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

/** "Sam", "Sam and Kim", "Sam, Kim and Lee": names from `players[]` only. */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return t("pause.namesTwo", { a: names[0]!, b: names[1]! });
  return t("pause.namesMany", { rest: names.slice(0, -1).join(", "), last: names[names.length - 1]! });
}

/**
 * Why the game is paused and what happens next (#129, LLD 7 section 7.2), from `pause` and `players[]`: counts and names, no ids. Nothing when it is null.
 * Separate keys for one and for more, rather than string surgery; an unknown cause from a newer server still gets the count.
 * `writer` comes from the screen: true on Write only. Ready (after finishWriting), Paused and the Board (spectators, the unseated host) pass false, so a WRITING pause
 * never tells them to keep writing (reviews 4867772643, 4868049119).
 * In a PLAYING pause, seats still writing are late joiners; when they cover `needed`, the table is waiting for them, not for someone new, so they are named
 * instead of the count (review 4867772748); otherwise the count stays and each is named. The viewer's own seat is never one of them (cross-step review
 * 4868049283): if the viewer is the only one writing and that covers `needed`, the line is "Waiting for you to finish writing".
 */
export function PauseReason({ view, writer }: { view: LiveView; writer: boolean }) {
  const pause = view.pause;
  if (pause === null) return null;
  const self = view.audience === "player" ? view.you.playerId : null;
  const writing = pause.cause === "too_few_active" ? view.players.filter((p) => p.status === "writing") : [];
  const writers = writing.filter((p) => p.id !== self).map((p) => p.name);
  const onlyYou = writers.length === 0 && writing.length > 0 && pause.needed <= 1;
  const covered = writers.length > 0 && writers.length >= pause.needed;
  const resume = pause.cause === "too_few_active" ? "pause.resumeActive" : pause.cause === "too_few_seated" ? (writer ? "pause.resumeSeated" : "pause.resumeSeatedWatch") : null;
  return (
    <>
      {onlyYou ? (
        <p>{t("pause.waitingYou")}</p>
      ) : covered ? (
        <p>{t("pause.waitingWriters", { names: nameList(writers) })}</p>
      ) : (
        <>
          <p>{pause.needed === 1 ? t("pause.needOne") : t("pause.needMany", { n: pause.needed })}</p>
          {writers.map((name) => <p key={name}>{t("pause.writing", { name })}</p>)}
        </>
      )}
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

type Seat = LiveView["players"][number];
type Writer = Seat & { cardsLeft: NonNullable<Seat["cardsLeft"]> };

/** The seats still writing: non-null `players[].cardsLeft`, in join order, optionally without the viewer. Never derived from waitingOn.
 *  On rev 6 this is exactly the seats with `progress` (#132); a doc stored at rev 5 has `cardsLeft` but no `progress` (review 4867879739). */
export function stillWriting(view: LiveView, exclude: string | null = null): Writer[] {
  return view.players.filter((p): p is Writer => p.cardsLeft !== null && p.id !== exclude);
}

/** One row per writer: "Name: n of m red" from `progress` (#132), or "Name: n red to go" from `cardsLeft` on a rev-5 doc. Red only (red-only writing since 5.11). */
export function WritingList({ label, writers }: { label: string; writers: readonly Writer[] }) {
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {writers.map((p) => (
        <li key={p.id} className="break-all">
          {p.progress === null
            ? t("progress.left", { name: p.name, red: p.cardsLeft.red })
            : t("progress.line", { name: p.name, saved: p.progress.saved.red, target: p.progress.target.red })}
        </li>
      ))}
    </ul>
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
