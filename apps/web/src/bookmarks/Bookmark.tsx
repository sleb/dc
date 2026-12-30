// The bookmark control (LLD 8 section 7; 10.6): its own aria-pressed 44x44 button, separate from card selection, mounted
// lazily through the Sheets chunk. Empty or whitespace text has no active control.
import { cardKey } from "@dc/contracts";
import { useGame, useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { useStore } from "../lib/store";
import { canBookmark, useSaves } from "./state";

export type BookmarkProps = { text: string; className?: string };

export function Bookmark({ text, className = "" }: BookmarkProps) {
  const session = useGameSession();
  const view = useGame((s) => s.view);
  const key = cardKey(text);
  const allowed = canBookmark(session, view);
  const controller = useSaves(allowed && key !== "");
  const pressed = useStore(controller.store, (s) => s.cards.has(key));
  const pending = useStore(controller.store, (s) => s.pending.has(key));
  const error = useStore(controller.store, (s) => s.errors.get(key));
  if (!allowed || key === "" || text.trim() === "") return null;
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <button
        type="button"
        data-bookmark=""
        aria-pressed={pressed}
        aria-disabled={pending}
        aria-label={h(pressed ? "bookmark.saved" : "bookmark.save", { text })}
        onClick={() => {
          if (!pending) void controller.toggle(text);
        }}
        className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-muted p-0 ${pending ? "cursor-wait opacity-50" : ""} ${pressed ? "bg-fg text-bg" : "bg-bg text-fg"}`}
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 18 22" className="h-[22px] w-[18px]" fill={pressed ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
          <path d="M2 2h14v18l-7-6-7 6z" />
        </svg>
      </button>
      {error !== undefined && <span role="alert" className="text-sm text-danger">{h(error.key, error.params)}</span>}
    </span>
  );
}
