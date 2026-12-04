// What a screen shows around a command (LLD 7 section 5.2): the slot's state and the last refusal.
import type { ClientCommandType } from "@dc/contracts";
import { useState } from "react";
import type { Message, Outcome } from "../commands/client";
import type { PayloadOf, Slot } from "../commands/intent";
import { useCommand, useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, ErrorText } from "../ui/kit";

export function useSend() {
  const game = useGameSession();
  const [error, setError] = useState<Message | null>(null);
  const send = async <T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Promise<Outcome> => {
    setError(null);
    const outcome = await game.send(type, payload);
    if (outcome.kind === "rejected" || outcome.kind === "failed") setError(outcome.message);
    return outcome;
  };
  return { send, error: error && <ErrorText>{t(error.key, error.params)}</ErrorText> };
}

/** True while the slot takes no new tap: nothing confirmed yet (WC14), or a command on its way. */
export function useLocked(slot: Slot): boolean {
  const confirmed = useGame((s) => s.confirmed);
  const state = useCommand(slot);
  return !confirmed || (state !== undefined && state.phase !== "still_trying");
}

export function SlotStatus({ slot }: { slot: Slot }) {
  const game = useGameSession();
  const state = useCommand(slot);
  const offline = useGame((s) => s.conn === "offline");
  // A rate limit is already on screen as the refusal that caused it.
  if (!state || state.phase === "limited") return null;
  if (offline) return <p role="status">{t("command.offline")}</p>;
  if (state.phase === "still_trying") return <Button look="ghost" onClick={() => game.retry(slot)}>{t("command.unconfirmed")}</Button>;
  return <p role="status">{t(state.phase === "pending" ? "command.sending" : "command.retrying")}</p>;
}
