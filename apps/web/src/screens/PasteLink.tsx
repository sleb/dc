import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { useServices } from "../app/services";
import { h } from "../i18n/lazyCopy";
import { parsePastedLink, setPendingRejoin } from "../session/boot";
import { restartSession } from "../session/sessionStore";
import { Button, ErrorText, Field } from "../ui/kit";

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
