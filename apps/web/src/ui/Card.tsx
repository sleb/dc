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
  /** Roving tabindex (`ui/roving.ts`): only meaningful on an interactive card. */
  tabIndex?: number;
  onKeyDown?: KeyboardEventHandler;
  ref?: Ref<HTMLButtonElement>;
};

const KIND_CLASS = {
  red: "rounded-lg bg-card-red text-card-red-text",
  green: "rounded-t-[26px] rounded-b-lg bg-card-green text-card-green-text",
} as const;

export function Card({ kind, text, interactive = false, selected = false, disabled = false, you = false, onSelect, submissionId, cardId, className = "", tabIndex, onKeyDown, ref }: CardProps) {
  const state = disabled ? "disabled" : selected ? "selected" : "default";
  const classes = [
    "flex min-h-[88px] w-full flex-col gap-1 p-4 text-left text-lg leading-snug whitespace-normal break-words [overflow-wrap:anywhere]",
    KIND_CLASS[kind],
    selected ? "-translate-y-1 outline outline-[3px] outline-offset-2 outline-focus" : "",
    disabled ? "opacity-50" : "",
    className,
  ].filter(Boolean).join(" ");
  const body = (
    <>
      <span className="flex items-center gap-2 text-sm font-semibold tracking-wide">
        <span data-glyph aria-hidden>{kind === "red" ? "■" : "●"}</span>
        <span>{t(kind === "red" ? "card.red" : "card.green")}</span>
        {you && <span data-you className="rounded-full bg-white/20 px-2 py-0.5">{t("card.yours")}</span>}
        {selected && <span aria-hidden className="ml-auto">✓</span>}
      </span>
      <span className="text-lg">{text}</span>
    </>
  );
  const attrs = { "data-card": true, "data-kind": kind, "data-shape": kind === "red" ? "rounded" : "pill", "data-state": state, ...(submissionId === undefined ? {} : { "data-submission-id": submissionId }), ...(cardId === undefined ? {} : { "data-card-id": cardId }) };
  if (!interactive) return <div {...attrs} className={classes}>{body}</div>;
  return (
    <button ref={ref} type="button" role="radio" aria-checked={selected} disabled={disabled} tabIndex={tabIndex} onKeyDown={onKeyDown} onClick={onSelect} {...attrs} className={classes}>
      {body}
    </button>
  );
}
