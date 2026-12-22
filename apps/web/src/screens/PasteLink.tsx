import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { useServices } from "../app/services";
import { h } from "../i18n/lazyCopy";
import { parseRejoinLink, setPendingRejoin, type PendingRejoin } from "../session/boot";
import { restartSession } from "../session/sessionStore";
import { Button, ErrorText, Field } from "../ui/kit";

/** A pasted personal link from any origin, or the bare secret when the game is already known. */
export function parsePastedLink(text: string, gameId?: string): PendingRejoin | null {
  const value = text.trim();
  if (gameId && /^[A-Za-z0-9_-]{22}$/.test(value)) return { gameId, secret: value };
  try {
    const url = new URL(value);
    return parseRejoinLink(url.pathname, url.hash);
  } catch {
    return null;
  }
}

/** Redeems a pasted personal link; with a `gameId`, the bare secret is enough (LLD 7 section 3.2). */
export function PasteLink({ gameId }: { gameId?: string }) {
  const services = useServices();
  const [, navigate] = useLocation();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const open = (e: FormEvent) => {
    e.preventDefault();
    const link = parsePastedLink(text, gameId);
    setBad(!link);
    if (!link) return;
    setText("");
    setPendingRejoin(link);
    navigate(`/g/${link.gameId}`);
    void restartSession(link.gameId, services.session);
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={open}>
      <Field label={h("paste.label")} value={text} autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} />
      {bad && <ErrorText>{h("paste.bad")}</ErrorText>}
      <Button type="submit" disabled={!text.trim()}>{h("paste.submit")}</Button>
    </form>
  );
}
