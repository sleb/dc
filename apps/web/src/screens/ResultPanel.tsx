// The resolved-round result (LLD 7 sections 4.1, 7.1 and 9.2): hidden until the registry read settles and until
// `rounds/{resolved}` arrives. The default is a fixed, non-modal bottom toast over the next round screen, so it cannot
// move the screen; `over` has no next screen and uses the inline variant. A loaded toast auto-dismisses after 3 s through
// the same Dismiss path (`markSeenResolved`, no replay); hover, keyboard focus within and an open disclosure pause it and
// resume the remaining time. The one polite `LiveRegion` announces it; this is `role="region"`, never a second live
// region. Dismissal advances the registry's `lastSeenResolved`; never a sessionStorage flag.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from "react";
import { useServices } from "../app/services";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button } from "../ui/kit";
import { playerName } from "./roundUi";

/** A loaded result toast's auto-dismiss delay in milliseconds (LLD 7 section 7.1). */
export const RESULT_TOAST_MS = 3000;

/**
 * `toast` is the default; `over` passes `inline` because there is no next screen to cover. `bottomInset` is the measured
 * height of the confirm bar, passed by `GameBody` (0 when the screen has none).
 */
export function ResultPanel({ variant = "toast", bottomInset = 0 }: { variant?: "toast" | "inline"; bottomInset?: number }) {
  const game = useGameSession();
  const services = useServices();
  const resolved = useGame((s) => (s.view !== null && s.view.kind === "live" ? s.view.resolved : 0));
  const round = useGame((s) => (resolved === 0 ? undefined : s.rounds.get(resolved)));
  const view = useGame((s) => s.view);
  const [seen, setSeen] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [prevResolved, setPrevResolved] = useState(resolved);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;
  const dismissRef = useRef<(target: number) => void>(() => {});
  const markedRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remaining = useRef<{ resolved: number; ms: number }>({ resolved: -1, ms: RESULT_TOAST_MS });

  // A newer resolved closes the disclosure by state, not by remounting <details>, so focus is not dropped. Adjusting during
  // render (React's derived-state pattern) means no frame ever paints the old open state (#115).
  if (resolved !== prevResolved) {
    setPrevResolved(resolved);
    setExpanded(false);
  }

  useEffect(() => {
    let stale = false;
    setSeen(null);
    void services.registry.getGame(game.gameId).then(
      (record) => !stale && setSeen(record?.lastSeenResolved ?? 0),
      () => !stale && setSeen(0),
    );
    return () => void (stale = true);
  }, [services, game.gameId]);

  const shown = seen !== null && resolved !== 0 && resolved > Math.max(seen, dismissed);
  const active = shown && variant === "toast" && round !== undefined;
  const held = hovered || focused || expanded;

  const clearTimer = () => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  // Dismiss only the result it targets, and write lastSeenResolved at most once for that game/result, so a timer already
  // due at a newer-resolved commit or a Dismiss/timer boundary race can never hide a newer result or double-write.
  const dismissTarget = (target: number) => {
    const key = `${game.gameId}:${target}`;
    if (markedRef.current === key) return;
    markedRef.current = key;
    clearTimer();
    if (remaining.current.resolved === target) remaining.current.ms = 0;
    setDismissed((d) => Math.max(d, target));
    void services.registry.markSeenResolved(game.gameId, target).catch(() => {});
  };
  dismissRef.current = (target) => {
    if (target !== resolvedRef.current) return;
    dismissTarget(target);
  };

  // Hover, keyboard focus within and an open disclosure pause the countdown; leaving resumes the remaining time. A newer
  // resolved resets to the full 3 s once its doc is loaded; cleanup is synchronous at commit, and the captured target
  // guard above keeps an old timer harmless even if it was already due.
  useLayoutEffect(() => {
    if (!active || held) return;
    if (remaining.current.resolved !== resolved) remaining.current = { resolved, ms: RESULT_TOAST_MS };
    const entry = remaining.current;
    const left = entry.ms;
    if (left <= 0) return void dismissRef.current(resolved);
    const start = services.now();
    const timer = setTimeout(() => {
      if (timerRef.current === timer) timerRef.current = null;
      entry.ms = 0;
      dismissRef.current(resolved);
    }, left);
    timerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
      if (remaining.current === entry) entry.ms = Math.max(0, left - (services.now() - start));
    };
  }, [active, resolved, held, services]);

  useEffect(() => {
    if (active) return;
    setHovered(false);
    setFocused(false);
  }, [active]);

  if (!shown) return null;

  // The fixed layer is pointer-events-none; only the panel takes taps (LLD 7 section 7.1). Its bottom padding is the max
  // of the safe area and the measured distance from the viewport edge to the confirm bar's top (its height, a wrapped
  // label or the slot status included, plus the screen's bottom padding), so the result never covers the primary action
  // (§9.1); with no bar the safe area still holds the panel off the edge.
  const inset = Math.max(0, Math.ceil(bottomInset));
  const frame = (panel: ReactNode) =>
    variant === "inline" ? panel : (
      <div
        data-result-layer
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(env(safe-area-inset-bottom),12px,var(--result-inset,0px))]"
        style={{ "--result-inset": `${inset}px` } as CSSProperties}
      >
        {panel}
      </div>
    );
  const toast = variant === "toast";
  const panelClass = toast
    ? "pointer-events-auto w-full max-w-xl bg-bg"
    : "";
  // The skeleton has no controls, so it never intercepts a tap from the screen it covers (#115 review 4821445465).
  const skeletonClass = toast
    ? "pointer-events-none w-full max-w-xl bg-bg"
    : "";

  if (!round) {
    return frame(
      <section data-result-skeleton aria-label={t("result.loading")} className={`${skeletonClass} flex flex-col gap-2 rounded-lg border border-muted p-4`}>
        <span className="sr-only">{t("result.loading")}</span>
        <div className="h-5 w-2/3 rounded bg-muted/20 motion-safe:animate-pulse" />
        <div className="h-11 rounded-lg bg-muted/20 motion-safe:animate-pulse" />
        <div className="h-4 w-1/2 rounded bg-muted/20 motion-safe:animate-pulse" />
      </section>,
    );
  }

  const live = view !== null && view.kind === "live" ? view : null;
  const name = (id: string | null) => (live === null ? null : playerName(live, id));
  const winner = name(round.winnerId);
  const winningPlay = round.plays.find((p) => p.cardId === round.winnerCardId);
  const winningText = winningPlay?.text ?? t("result.cardRemoved");
  const greenText = round.green.text ?? t("result.cardRemoved");
  const also = round.plays.filter((p) => p.cardId !== round.winnerCardId);
  const absent = round.absent.flatMap((id) => {
    const found = name(id);
    return found === null ? [] : [found];
  });
  const more = also.length > 0 || absent.length > 0;

  // The winner always shows; "Also played" and "Sat out" share one native disclosure so nine entries stay compact. Its
  // content is capped and scrolls, and controlled `open` state closes it again for a newer result without a remount.
  const extra = (
    <>
      {also.length > 0 && (
        <>
          <h3 className="font-medium">{t("result.alsoPlayed")}</h3>
          <ul className="flex flex-col gap-1">
            {also.flatMap((play) => {
              const owner = name(play.playerId);
              return owner === null ? [] : [
                <li key={play.cardId}>{t("result.play", { name: owner, text: play.text ?? t("result.cardRemoved") })}</li>,
              ];
            })}
          </ul>
        </>
      )}
      {absent.length > 0 && <p>{t("result.satOut")}: {absent.join(", ")}</p>}
    </>
  );

  return frame(
    <section
      data-result
      role="region"
      // Neutral: card text and ids never appear in an aria-label (section 7.4). The visible heading carries the text.
      aria-label={t("result.label")}
      {...(toast && {
        onPointerEnter: () => {
          clearTimer();
          setHovered(true);
        },
        onPointerLeave: () => setHovered(false),
        onFocus: () => {
          clearTimer();
          setFocused(true);
        },
        onBlur: (e: FocusEvent<HTMLElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
        },
      })}
      className={toast
        ? `${panelClass} flex max-h-[min(45dvh,22rem)] flex-col gap-2 overflow-y-auto rounded-lg border border-muted p-4 shadow-lg`
        : "flex flex-col gap-2 rounded-lg border border-muted p-4"}
    >
      <h2 className="text-xl font-semibold">{t("result.title", { n: round.round, text: greenText })}</h2>
      <p>{t("result.winner", { name: winner ?? "", card: winningText })}</p>
      {!more ? null : toast ? (
        <details open={expanded} onToggle={(e) => {
            if (e.currentTarget.open) clearTimer();
            setExpanded(e.currentTarget.open);
          }} className="flex flex-col gap-1">
          <summary className="min-h-11 cursor-pointer py-3 font-medium">{t("result.more")}</summary>
          <div data-result-more className="flex max-h-[min(30dvh,14rem)] flex-col gap-1 overflow-y-auto">{extra}</div>
        </details>
      ) : extra}
      {/* The panel scrolls; the action must not scroll away below the fold (#115 review 4821445433). */}
      <div data-result-footer className="sticky bottom-0 flex flex-col bg-bg pt-2">
        <Button look="ghost" onClick={() => dismissRef.current(resolved)}>{t("result.dismiss")}</Button>
      </div>
    </section>,
  );
}
