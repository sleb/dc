// The host identity seam (LLD 4 sections 3.1 and 3.2, LLD 5 sections 3.1 to 3.3; #41): `ensureHostProfile` and the
// four host callables. 4.5 appends `identity/join.ts`; 4.6 owns reissue, revocation and the identity outbox, so nothing
// here mints a seat, rotates a link or deletes a game. The email-link send/redeem is the Client SDK's (there is no
// requestHostSignIn callable); this module owns the server side: the profile, create, list and sign-out.
import type { CreateGameRequest, CreateGameResponse, HostProfileRequest, HostProfileResponse, ListGamesByHostRequest, ListGamesByHostResponse, Settings, SignOutEverywhereRequest, SignOutEverywhereResponse } from "@dc/contracts";
import { CreateGameRequestSchema, CreateGameResponseSchema, HostProfileRequestSchema, HostProfileResponseSchema, ListGamesByHostRequestSchema, ListGamesByHostResponseSchema, SignOutEverywhereRequestSchema, SignOutEverywhereResponseSchema } from "@dc/contracts";
import { getAuth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import type { Principal } from "../api/principal";
import { recall, reject } from "../api/reject";
import { appOrigin } from "../config";
import { db } from "../firebase";
import { createGame as createGameInStore } from "../store";
import { listGamesByHost as listGamesInStore } from "../store/list";

/** `hosts/{hostUid}` (LLD 3 section 2.1, LLD 4 section 3.2): the profile, never the email. */
export const hostProfilePath = (uid: string): string => `hosts/${uid}`;

export interface HostProfile {
  schema: 1;
  createdAt: number;
}

/** The gRPC ALREADY_EXISTS code: a concurrent first call lost the `create()`. */
const ALREADY_EXISTS = 6;

/**
 * `ensureHostProfile` (LLD 4 section 3.2): create `hosts/{uid}` once as `{schema: 1, createdAt}`; a second call — also a
 * concurrent one — reads and returns the original stamp. It never overwrites and copies no email (Auth owns it).
 */
export async function ensureHostProfile(firestore: Firestore, uid: string, now: number): Promise<{ hostId: string; createdAt: number }> {
  const ref = firestore.doc(hostProfilePath(uid));
  try {
    await ref.create({ schema: 1, createdAt: now } satisfies HostProfile);
    return { hostId: uid, createdAt: now };
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== ALREADY_EXISTS) throw e;
    const snap = await ref.get();
    const data = snap.data() as HostProfile | undefined;
    if (!snap.exists || data === undefined) throw e;
    return { hostId: uid, createdAt: data.createdAt };
  }
}

/** The `allow` check has already run; a guest reaching a handler is a defensive typed refusal, never a crash. */
const hostUid = (p: Principal): string => {
  if (p.kind !== "host") throw reject("NOT_AUTHORIZED");
  return p.uid;
};

/** Drop undefined keys from the parsed patch: `Partial<Settings>` is complete-or-absent per key (LLD 1). */
function settingsOf(patch: CreateGameRequest["settings"]): Partial<Settings> | undefined {
  if (patch === undefined) return undefined;
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<Settings>;
}

/** Step 4's host buckets (LLD 5 section 7.3): each keyed by the caller's uid, except create's second per-IP row. */
export const profileLimits: LimitFn<HostProfileRequest> = ({ uid }) => [bucket("profile_uid", uid)];
export const listLimits: LimitFn<ListGamesByHostRequest> = ({ uid }) => [bucket("list_uid", uid)];
export const signOutLimits: LimitFn<SignOutEverywhereRequest> = ({ uid }) => [bucket("signout_uid", uid)];
export const createLimits: LimitFn<CreateGameRequest> = ({ uid, ipHash }) => [bucket("create_uid", uid), bucket("create_ip", ipHash)];

export const hostProfile = defineCallable({
  name: "hostProfile",
  input: HostProfileRequestSchema,
  output: HostProfileResponseSchema,
  allow: ["host"],
  limits: profileLimits,
  runtime: RT.host,
  handler: async ({ principal, deps }): Promise<{ ok: true; hostId: string; createdAt: number }> => {
    const profile = await ensureHostProfile(db(), hostUid(principal), deps.clock());
    return { ok: true, ...profile };
  },
});

export const createGame = defineCallable({
  name: "createGame",
  input: CreateGameRequestSchema,
  output: CreateGameResponseSchema,
  allow: ["host"],
  limits: createLimits,
  runtime: RT.host,
  handler: async ({ input, principal, deps }): Promise<Omit<Extract<CreateGameResponse, { ok: true }>, "sv">> => {
    await ensureHostProfile(db(), hostUid(principal), deps.clock());
    const settings = settingsOf(input.settings);
    const out = await createGameInStore(db(), deps, {
      hostId: hostUid(principal),
      hostName: input.hostName,
      idemKey: input.idempotencyKey,
      ...(settings === undefined ? {} : { settings }),
    });
    if (out.kind === "rejected") throw recall(out.rejection);
    return { ok: true, gameId: out.gameId, roomCode: out.roomCode, inviteUrl: `${appOrigin()}/g/${out.gameId}`, replay: out.replay };
  },
});

export const listGamesByHost = defineCallable({
  name: "listGamesByHost",
  input: ListGamesByHostRequestSchema,
  output: ListGamesByHostResponseSchema,
  allow: ["host"],
  limits: listLimits,
  runtime: RT.host,
  handler: async ({ input, principal, deps }): Promise<Omit<Extract<ListGamesByHostResponse, { ok: true }>, "sv">> => {
    await ensureHostProfile(db(), hostUid(principal), deps.clock());
    const page = await listGamesInStore(db(), {
      hostId: hostUid(principal),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.after === undefined ? {} : { after: input.after }),
    });
    return { ok: true, games: page.games, next: page.next };
  },
});

/** `revokeRefreshTokens` on the host's own Auth user (LLD 4 section 3.2). A missing user is already signed out. */
const revokeRefreshTokens = async (uid: string): Promise<void> => {
  try {
    await getAuth().revokeRefreshTokens(uid);
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== "auth/user-not-found") throw e;
  }
};

export const signOutEverywhere = defineCallable({
  name: "signOutEverywhere",
  input: SignOutEverywhereRequestSchema,
  output: SignOutEverywhereResponseSchema,
  allow: ["host"],
  limits: signOutLimits,
  runtime: RT.host,
  handler: async ({ principal }): Promise<{ ok: true }> => {
    await revokeRefreshTokens(hostUid(principal));
    return { ok: true };
  },
});
