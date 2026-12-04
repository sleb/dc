import { useCallback, useState, type ReactNode } from "react";
import { t } from "../i18n/t";
import { answerSwitch } from "../session/sessionStore";
import { Button, Screen, Title } from "../ui/kit";

/** The question itself, so a screen can make it its content instead of nesting another `Screen` (LLD 7 section 2.4). */
export function SwitchQuestion({ name, onAnswer }: { name: string | null; onAnswer: (yes: boolean) => void }) {
  return (
    <>
      <Title>{t("switch.title")}</Title>
      <p>{name === null ? t("switch.bodyUnknown") : t("switch.body", { name })}</p>
      <Button onClick={() => onAnswer(true)}>{t("switch.yes")}</Button>
      <Button look="ghost" onClick={() => onAnswer(false)}>{t("switch.no")}</Button>
    </>
  );
}

/** "Switch to this link?" (LLD 7 section 2.4 step 2): the rejoin link is for someone else than the seat held here. */
export function SwitchSeat({ gameId, name, onAnswer }: { gameId: string; name: string | null; onAnswer?: (yes: boolean) => void }) {
  const answer = onAnswer ?? ((yes: boolean) => answerSwitch(gameId, yes));
  return (
    <Screen id="switch">
      <SwitchQuestion name={name} onAnswer={answer} />
    </Screen>
  );
}

/** A join's question, owned by the screen so it replaces that screen's content. */
export function useJoinSwitch(): { ask: (gameId: string, name: string | null) => Promise<boolean>; question: ReactNode | null } {
  const [asking, setAsking] = useState<{ gameId: string; name: string | null; answer: (yes: boolean) => void } | null>(null);
  const ask = useCallback((gameId: string, name: string | null) => new Promise<boolean>((answer) => setAsking({ gameId, name, answer })), []);
  const question = asking ? (
    <SwitchQuestion
      name={asking.name}
      onAnswer={(yes) => {
        const pending = asking;
        setAsking(null);
        pending.answer(yes);
      }}
    />
  ) : null;
  return { ask, question };
}
