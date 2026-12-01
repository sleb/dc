// Principal resolution (LLD 4 section 2.2, LLD 5 section 4.2 step 5). Pinned as built by #41's ID1 table: guest, seat
// (a `custom` token whose uid matches the seat pattern, with a non-negative integer `ep`), spectator (anonymous), host
// (a verified email, any non-custom provider). It is pure and does no I/O; `assertSeatLive` is the injected guard. 4.5
// owns the seat half (the join flow and its first-sign-in stamp); 4.4 only proves the classification and the host branch.

import type { CallableRequest } from "firebase-functions/v2/https";
import type { GameId, PlayerId, Uid } from "@dc/contracts";
import { reject } from "./reject";

export type Principal =
  | { kind: "host"; uid: Uid }
  | { kind: "seat"; uid: Uid; gameId: GameId; playerId: PlayerId; authTime: number; ep: number }
  | { kind: "spectator"; uid: Uid }
  | { kind: "guest" };

export type PrincipalKind = Principal["kind"];

const SEAT_UID = /^seat:([A-Za-z0-9]{20}):(p_[a-z2-7]{8})$/;

/** Pure, total. Throws `NOT_AUTHORIZED` for a token this server would never have minted. */
export function principalOf(auth: CallableRequest["auth"]): Principal {
  if (!auth) return { kind: "guest" };
  const provider = (auth.token.firebase as { sign_in_provider?: unknown } | undefined)?.sign_in_provider;
  if (provider === "custom") {
    const m = SEAT_UID.exec(auth.uid);
    const ep: unknown = auth.token["ep"];
    if (m === null || typeof ep !== "number" || !Number.isSafeInteger(ep) || ep < 0) throw reject("NOT_AUTHORIZED");
    return { kind: "seat", uid: auth.uid, gameId: m[1] as GameId, playerId: m[2] as PlayerId, authTime: auth.token.auth_time, ep };
  }
  if (provider === "anonymous") return { kind: "spectator", uid: auth.uid };
  if (auth.token.email !== undefined && auth.token.email_verified === true) return { kind: "host", uid: auth.uid };
  throw reject("NOT_AUTHORIZED");
}
