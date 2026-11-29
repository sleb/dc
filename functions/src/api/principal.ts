// Principal resolution (LLD 4 section 2.2, LLD 5 section 4.2 step 5). DELIBERATELY THIN: `#41`/`#42` own the real
// `principalOf` and replace this file. What is here is only enough for the pipeline to classify a caller and run the
// `allow` check: guest, seat (any `custom` token whose uid looks like a seat uid, with an integer `ep`), spectator
// (anonymous), host (a verified email). It does NOT implement LLD 4's rules: no uid/provider closure, no `auth_time`
// checks, no `assertSeatLive` (the injected guard), and a `custom` token we never minted is refused only when its uid is
// not a seat uid or its `ep` is not a non-negative safe integer.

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
