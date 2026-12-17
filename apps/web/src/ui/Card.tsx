// The red and green card of LLD 7 section 9.1. Structural only: colours, shapes, chip, glyph and states. It takes plain
// strings and knows nothing about ownership. 5.8 owns the contrast, focus and motion audit.
import type { KeyboardEventHandler, Ref } from "react";
import { t } from "../i18n/t";

export type CardKind = "red" | "green";
export type CardProps = {
  kind: CardKind;
  text: string;
  /** A hand or judge-reveal card: a real button with `role="radio"` and `aria-checked`. */
  interactive?: boolean;
  selected?: boolean;
  disabled?: boolean;
  /** The viewer's own card; a label, not an owner identity. */
  you?: boolean;
  onSelect?: () => void;
  submissionId?: string;
  /** The hand card's id, as a hook for the motion stage (6.6): an id only, never text. */
  cardId?: string;
  className?: string;
  /** A judge-reveal row (#201): a 44 px floor, one line of chrome inline with the text, and the pitch inside the card. */
  compact?: boolean;
  /** The play's pitch, drawn inside a compact row (and so inside the radio); null or absent draws none. */
  pitch?: string | null;
  /** Roving tabindex (`ui/roving.ts`): only meaningful on an interactive card. */
  tabIndex?: number;
  onKeyDown?: KeyboardEventHandler;
  ref?: Ref<HTMLButtonElement>;
};

const KIND_CLASS = {
  red: "rounded-lg bg-card-red text-card-red-text",
  green: "rounded-t-[26px] rounded-b-lg bg-card-green text-card-green-text",
} as const;

export function Card({ kind, text, interactive = false, selected = false, disabled = false, you = false, onSelect, submissionId, cardId, className = "", compact = false, pitch = null, tabIndex, onKeyDown, ref }: CardProps) {
  const state = disabled ? "disabled" : selected ? "selected" : "default";
  const classes = [
    // The compact reveal row (#201) keeps the card's wrap rules with a 44 px floor and a tighter box.
    `flex ${compact ? "min-h-11 gap-px px-3 py-1 text-lg leading-tight" : "min-h-[88px] gap-1 p-4 text-lg leading-snug"} w-full flex-col text-left whitespace-normal [overflow-wrap:anywhere]`,
    KIND_CLASS[kind],
    selected ? "-translate-y-1 outline outline-[3px] outline-offset-2 outline-focus" : "",
    disabled ? "opacity-50" : "",
    className,
  ].filter(Boolean).join(" ");
  // Compact: the text takes the chip label's place on the first line (every reveal row is red; the glyph marks the kind) and
  // the pitch, if any, is the second line, inside the card and so inside the radio.
  const body = (
    <>
      <span className={compact ? "flex items-start gap-2" : "flex items-center gap-2 text-sm font-semibold tracking-wide"}>
        <span data-glyph aria-hidden>{kind === "red" ? "■" : "●"}</span>
        {compact ? <span data-card-text>{text}</span> : <span>{t(kind === "red" ? "card.red" : "card.green")}</span>}
        {you && <span data-you className="rounded-full bg-white/20 px-2 py-0.5">{t("card.yours")}</span>}
        {selected && <span aria-hidden className="ml-auto">✓</span>}
      </span>
      {compact ? pitch !== null && <span data-pitch className="text-sm">{pitch}</span> : <span data-card-text className="text-lg">{text}</span>}
    </>
  );
  const attrs = { "data-card": true, ...(compact ? { "data-compact": "" } : {}), "data-kind": kind, "data-shape": kind === "red" ? "rounded" : "pill", "data-state": state, ...(submissionId === undefined ? {} : { "data-submission-id": submissionId }), ...(cardId === undefined ? {} : { "data-card-id": cardId }) };
  if (!interactive) return <div {...attrs} className={classes}>{body}</div>;
  return (
    <button ref={ref} type="button" role="radio" aria-checked={selected} disabled={disabled} tabIndex={tabIndex} onKeyDown={onKeyDown} onClick={onSelect} {...attrs} className={classes}>
      {body}
    </button>
  );
}
