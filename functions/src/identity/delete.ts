// `deleteGame` and the deployed `deletionRunner` (LLD 3 section 6.4, LLD 4 section 6.3, LLD 5 sections 3.1 and 3.3;
// #43). `deleteGame` is the host's phase 0: one `command` transaction that hides the game and writes the `deletions` job.
// It answers `{deleting:true}`; a repeat, an absent game or a replay is the Store's `NOT_FOUND` body (never
// `replay:true`), which the client treats as success. A host session older than `tokensValidAfterTime` is refused before
// the command runs (ID12). The runner then does the cascade with the real `purgeSeats`; the hourly redrive of a stuck
// job is M6.
import { DeleteGameRequestSchema, DeleteGameResponseSchema } from "@dc/contracts";
import type { DeleteGameResponse, Uid } from "@dc/contracts";
import { getAuth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineCallable, FN_RUNTIME, REGION, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import type { Principal } from "../api/principal";
import { reject } from "../api/reject";
import { db } from "../firebase";
import { runCommand, runDeletion } from "../store";
import type { CommandInput, CommandOutcome, Deps } from "../store";
import { purgeSeats } from "./accounts";

export type DeleteGameBody = HandlerBody<DeleteGameResponse>;

/** What the handler reads: the Store run, a Firestore handle and the host's Auth record. All three are test seams. */
export interface DeleteGameSeam {
  run(firestore: Firestore, deps: Deps, i: CommandInput): Promise<CommandOutcome>;
  db(): Firestore;
  hostSession(uid: Uid): Promise<{ tokensValidAfterTime?: string }>;
}

const productionSeam: DeleteGameSeam = {
  run: runCommand,
  db,
  hostSession: (uid) => getAuth().getUser(uid),
};

/**
 * `tokensValidAfterTime` is an ISO string on the Admin record and has second granularity (the Auth emulator also sets it
 * at sign-in, to that sign-in's second). A session is refused only when it is *older* than that instant; equality is the
 * session that signed in at it, not a revoked one (`auth_time` has the same granularity).
 */
function sessionLive(tokensValidAfterTime: string | undefined, authTime: number): boolean {
  if (tokensValidAfterTime === undefined) return true;
  const seconds = Math.floor(Date.parse(tokensValidAfterTime) / 1000);
  return Number.isFinite(seconds) ? authTime >= seconds : false;
}

/**
 * The handler body. `hostSession` runs before `runCommand` so a signed-out host cannot hide a game with an old token even
 * though the ID token itself is still valid for up to an hour (LLD 4 ID12).
 */
export async function deleteGameBody(
  seam: DeleteGameSeam,
  input: { gameId: CommandInput["gameId"]; idempotencyKey: string },
  caller: { uid: Uid; authTime: number },
  deps: Deps,
): Promise<DeleteGameBody> {
  let session: { tokensValidAfterTime?: string };
  try {
    session = await seam.hostSession(caller.uid);
  } catch (e) {
    // A host whose Auth record is gone is a session that is no longer live, not an internal failure: the table's answer is
    // NOT_AUTHORIZED, and a 500 would invite retries of an irreversible-adjacent call (LLD 5 3.1, ID12).
    if ((e as { code?: unknown } | null)?.code !== "auth/user-not-found") throw e;
    throw reject("NOT_AUTHORIZED");
  }
  if (!sessionLive(session.tokensValidAfterTime, caller.authTime)) throw reject("NOT_AUTHORIZED");
  const out = await seam.run(seam.db(), deps, {
    gameId: input.gameId,
    cmd: { type: "deleteGame" },
    actor: { kind: "user", uid: caller.uid },
    idemKey: input.idempotencyKey,
  });
  if (out.kind === "deleting") return { ok: true, deleting: true };
  if (out.kind === "rejected") throw reject(out.rejection.code, out.rejection.detail, undefined, out.version);
  // The Store's third arm is `accepted` with `replay: true`: `idemId` carries no command type, so a key this host already
  // spent on any command for this game reaches the ledger hit. A deleteGame never replays another command's outcome, and a
  // replay is never `{deleting:true}` either; it is the same NOT_FOUND body as a repeat (LLD 5 3.1, API15).
  throw reject("NOT_FOUND");
}

export const deleteLimits: LimitFn<{ v: number }> = ({ uid }) => [bucket("delete_uid", uid)];

const hostUid = (p: Principal): Uid => {
  if (p.kind !== "host") throw reject("NOT_AUTHORIZED");
  return p.uid;
};

export const deleteGame = defineCallable({
  name: "deleteGame",
  input: DeleteGameRequestSchema,
  output: DeleteGameResponseSchema,
  allow: ["host"],
  limits: deleteLimits,
  runtime: RT.delete,
  handler: async ({ input, principal, deps, req }): Promise<DeleteGameBody> =>
    deleteGameBody(productionSeam, input, { uid: hostUid(principal), authTime: req.auth?.token.auth_time ?? 0 }, deps),
});

/**
 * The runner (LLD 3 section 6.4): `onDocumentCreated("deletions/{gameId}")`, `retry: true`, the 540 s cascade budget, the
 * real Auth port. A stuck running job is resumed by the M6 hourly redrive; nothing here polls.
 */
export const deletionRunner = onDocumentCreated(
  {
    document: "deletions/{gameId}",
    region: REGION,
    serviceAccount: FN_RUNTIME,
    retry: true,
    timeoutSeconds: 540,
    memory: "256MiB",
    maxInstances: 3,
    concurrency: 80,
  },
  async (event) => {
    const gameId = (event.params as { gameId?: string }).gameId;
    if (gameId === undefined) throw new Error("deletionRunner: missing gameId");
    const firestore = db();
    // The Store suites create games through the emulator-only harness and drive this cascade themselves with fault hooks
    // (#43). In the emulator only, a harness-marked game is left to them; a production game never carries the marker.
    if (process.env["FUNCTIONS_EMULATOR"] === "true" && (await firestore.doc(`harnessGames/${gameId}`).get()).exists) return;
    await runDeletion(firestore, { clock: () => Date.now(), identity: { purgeSeats } }, gameId);
  },
);
