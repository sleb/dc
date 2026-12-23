// Lazy-only modal primitives (LLD 7 sections 9.2 and 10.1): the lazy screens and sheets use them, and Lobby loads `Confirm`
// through the existing lazy `Sheets` chunk, so the entry pays for neither Dialog nor Confirm.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { h } from "../i18n/lazyCopy";
import { AnnounceContext, useAnnouncer, useClear } from "./announce";
import { Button } from "./kit";
import { LiveRegion } from "./LiveRegion";

/** A modal `<dialog>`: the browser traps focus, Escape closes it, and focus returns to what opened it. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const clearParent = useClear();
  const { message, announce } = useAnnouncer(); // its writer goes on top of the active-sink stack while the dialog is open
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  // The route shell's region is outside the modal, so clear it when a dialog opens: only the active surface carries text.
  useEffect(() => {
    clearParent();
  }, [clearParent]);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => (e.preventDefault(), onClose())} className="m-auto w-full max-w-sm rounded-xl bg-bg p-4 text-fg">
      <div className="flex flex-col gap-3">
        <h2 id={id} className="text-xl font-semibold">{title}</h2>
        <AnnounceContext value={announce}>
          {children}
          <LiveRegion>{message}</LiveRegion>
        </AnnounceContext>
      </div>
    </dialog>
  );
}

export function Confirm({ title, body, action, onConfirm, onClose }: { title: string; body: string; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{body}</p>
      <Button look="danger" onClick={() => (onClose(), onConfirm())}>{action}</Button>
      <Button look="ghost" onClick={onClose}>{h("cancel")}</Button>
    </Dialog>
  );
}
