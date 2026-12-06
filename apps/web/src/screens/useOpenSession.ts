import { useEffect } from "react";
import { useServices } from "../app/services";
import { startSession, useSession } from "../session/sessionStore";

/** Starts (idempotently) and reads the open game's session, for every `/g/:id*` screen (LLD 7 sections 2.2, 3.2). */
export function useOpenSession(gameId: string) {
  const services = useServices();
  useEffect(() => void startSession(gameId, services.session), [services, gameId]);
  return useSession(gameId);
}
