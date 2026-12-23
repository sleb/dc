// The host auth state hook (LLD 7 sections 3.1 and 7.2): only the lazy Home, Past games and Host home screens read it, so it
// lives outside the entry `services.ts`.
import { useEffect, useState } from "react";
import { useServices, type HostUser } from "./services";

/** `undefined` until Auth has restored. */
export function useHostUser(): HostUser | null | undefined {
  const { auth } = useServices();
  const [user, setUser] = useState<HostUser | null | undefined>(undefined);
  useEffect(() => auth.watch(setUser), [auth]);
  return user;
}
