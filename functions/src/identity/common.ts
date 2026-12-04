// Helpers shared by the identity callables: the defensive host check the `allow` table has already made, and the
// refresh-token revocation where a missing Auth user is already signed out (LLD 4 sections 3.2 and 6.1).
import type { Uid } from "@dc/contracts";
import { getAuth } from "firebase-admin/auth";
import type { Principal } from "../api/principal";
import { reject } from "../api/reject";

/** The `allow` check has already run; a guest reaching a handler is a defensive typed refusal, never a crash. */
export function hostUid(p: Principal): Uid {
  if (p.kind !== "host") throw reject("NOT_AUTHORIZED");
  return p.uid;
}

/** The one Auth method the helper needs; a unit test passes a recorder instead of the Admin SDK. */
export interface TokenRevoker {
  revokeRefreshTokens(uid: string): Promise<void>;
}

/** Revoke the uid's refresh tokens. `auth/user-not-found` is success: the host is signed out, or the seat never signed in. */
export async function revokeRefreshTokensIfPresent(uid: string, auth: TokenRevoker = getAuth()): Promise<void> {
  try {
    await auth.revokeRefreshTokens(uid);
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== "auth/user-not-found") throw e;
  }
}
