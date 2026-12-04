// `spectate` (LLD 4 section 7, LLD 5 sections 3.1 and 3.3; #43): one read of the aggregate answers whether the spectator
// doc is available and whether spectator voting is on. It grants nothing: the read rule on `views/spectator` is the
// access control. An unknown game and a deleting game are identical to spectators-off (ID10). It is rate limited per IP
// and carries no seat guard (`gameIdOf` is absent) because a spectator has no seat.
import { SpectateRequestSchema, SpectateResponseSchema } from "@dc/contracts";
import type { GameId, SpectateRequest, SpectateResponse } from "@dc/contracts";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import { db } from "../firebase";
import { isDeleting } from "../store/predicates";
import { gamePath } from "../store/refs";
import type { GameDoc } from "../store/types";

export type SpectateBody = HandlerBody<SpectateResponse>;

const OFF: SpectateBody = { ok: true, available: false, vote: false };

/** Pure, over the one aggregate read: a missing or partial document is off, never a crash. */
export function spectateBody(data: GameDoc | undefined): SpectateBody {
  if (data === undefined) return OFF;
  if (isDeleting(data)) return OFF;
  const spectators = data.settings?.spectators;
  const available = spectators?.enabled === true;
  const vote = available && data.settings?.variants?.peoplesChoice === true && spectators?.vote === true;
  return { ok: true, available, vote };
}

export async function spectateRead(firestore: Firestore, gameId: string): Promise<SpectateBody> {
  const snap = await firestore.doc(gamePath(gameId as GameId)).get();
  return spectateBody(snap.exists ? (snap.data() as GameDoc) : undefined);
}

export const spectateLimits: LimitFn<SpectateRequest> = ({ ipHash }) => [bucket("spectate_ip", ipHash)];

export const spectate = defineCallable({
  name: "spectate",
  input: SpectateRequestSchema,
  output: SpectateResponseSchema,
  allow: ["spectator", "host", "seat"],
  limits: spectateLimits,
  runtime: RT.spectate,
  handler: async ({ input }): Promise<SpectateBody> => spectateRead(db(), input.gameId),
});
