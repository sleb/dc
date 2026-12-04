import { t } from "../i18n/t";
import { answerSwitch } from "../session/sessionStore";
import { Button, Screen, Title } from "../ui/kit";

/** "Switch to this link?" (LLD 7 section 2.4 step 2): the rejoin link is for someone else than the seat held here. */
export function SwitchSeat({ gameId, name, onAnswer }: { gameId: string; name: string | null; onAnswer?: (yes: boolean) => void }) {
  const answer = onAnswer ?? ((yes: boolean) => answerSwitch(gameId, yes));
  return (
    <Screen id="switch">
      <Title>{t("switch.title")}</Title>
      <p>{name === null ? t("switch.bodyUnknown") : t("switch.body", { name })}</p>
      <Button onClick={() => answer(true)}>{t("switch.yes")}</Button>
      <Button look="ghost" onClick={() => answer(false)}>{t("switch.no")}</Button>
    </Screen>
  );
}
