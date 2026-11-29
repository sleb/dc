import { CommandEnvelopeSchema, CommandResponseSchema, toEngineCommand } from "@dc/contracts";
import type { CommandEnvelope, CommandResponse, GameId, Rejection } from "@dc/contracts";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, invalidRequest, RT } from "./api/callable";
import type { CallableSpec, HandlerBody } from "./api/callable";
import { fingerprint } from "./api/fingerprint";
import { bucket } from "./api/limits";
import type { LimitFn } from "./api/limits";
import type { Principal } from "./api/principal";
import { reject } from "./api/reject";
import { db } from "./firebase";
import { runCommand } from "./store";
import type { CommandInput, CommandOutcome, Deps } from "./store";

// `command` (LLD 5 section 6, issue #40): every in-game command through one callable. The wrapper (api/callable.ts) has
// already authenticated, gated `v`, parsed the envelope, consumed the bucket, resolved the principal, run `allow` and (for
// a seat) the real `assertSeatLive`. This module maps the parsed envelope to the Engine command, refuses the two
// principal-level cases the wrapper cannot know, calls `runCommand` once and maps its outcome: an accepted command is a
// success body, a rejected one is a body, and an accepted replay whose fingerprint differs is `invalid-argument` (API5).
//
// Nothing here is idempotent by itself: `runCommand` is (LLD 3 section 5.4), and the fingerprint it stores is this
// module's only addition to the ledger doc.

/** What the handler reads from the Store: `runCommand` and a Firestore handle, injectable for the unit mapping tests. */
export interface CommandSeam {
  run(db: Firestore, deps: Deps, i: CommandInput): Promise<CommandOutcome>;
  db(): Firestore;
}

const productionSeam: CommandSeam = { run: runCommand, db };

const actorOf = (p: Principal): CommandInput["actor"] => {
  // `allow` never lets a guest reach the handler; a defensive refusal must still be a typed body, not a crash.
  if (p.kind === "guest") throw reject("NOT_AUTHORIZED");
  return { kind: "user", uid: p.uid };
};

/** The fingerprint stored in `meta.fp`: the command's type and canonical payload (LLD 5 section 6.3). */
const fingerprintOf = (i: CommandEnvelope): string => fingerprint(i.type, i.payload);

/**
 * Map one Engine outcome to the wire body. `deleting` and a null view are unreachable for a client command (only
 * `deleteGame` returns `deleting`, and it is server-only; the system actor has no view) and are failures, never a body.
 */
function bodyOf(out: CommandOutcome, fp: string): HandlerBody<CommandResponse> {
  if (out.kind === "rejected") {
    const detail = out.rejection.detail;
    return { ok: false, reason: out.rejection.code, ...(detail === undefined ? {} : { detail: detail as NonNullable<Rejection["detail"]> }), version: out.version };
  }
  if (out.kind !== "accepted" || out.view === null) throw new Error("unreachable for a client command");
  // A same-key retry after the game moved on is a replay, not STALE (LLD 3 section 5.4); a different command under the
  // same key is a client bug and must be loud (API5), never another command's result.
  if (out.replay && (out.meta as { fp?: unknown } | undefined)?.fp !== fp) throw invalidRequest();
  return {
    ok: true,
    version: out.version,
    view: out.view,
    ...(out.draftSeq === undefined ? {} : { draftSeq: out.draftSeq }),
    replay: out.replay,
  };
}

type CommandHandler = NonNullable<CallableSpec<CommandEnvelope, CommandResponse>["handler"]>;

/** The handler, with its Store seam injected so the mapping can be tested without Firestore. */
export function commandHandler(seam: CommandSeam = productionSeam): CommandHandler {
  return async ({ input, principal, deps }) => {
    // LLD 4 section 2.2's spectator rule: only a vote may come from an anonymous user. The bucket (`vote_uid`) was
    // already consumed at step 4, so a refused spectator still counts against the flood limit.
    if (principal.kind === "spectator" && input.type !== "castVote") throw reject("NOT_AUTHORIZED");
    const fp = fingerprintOf(input);
    const out = await seam.run(seam.db(), deps, {
      gameId: input.gameId,
      cmd: toEngineCommand(input),
      actor: actorOf(principal),
      idemKey: input.idempotencyKey,
      meta: { fp },
    });
    return bodyOf(out, fp);
  };
}

/**
 * Step 4's buckets (LLD 5 sections 3.1 and 7.3): an anonymous caller is `vote_uid` whatever the command (so a refused
 * spectator's `saveDraft` spends the tighter 60/h bucket, not `draft_uid`'s 900/h), a non-anonymous `saveDraft` is
 * `draft_uid`, every other command is `cmd_uid`; each is keyed by the caller's uid (never an IP) and skipped when there is
 * none. `bucket()` is the only place the numbers live.
 */
export const commandLimits: LimitFn<CommandEnvelope> = ({ input, uid, provider }) =>
  provider === "anonymous" ? [bucket("vote_uid", uid)] : input.type === "saveDraft" ? [bucket("draft_uid", uid)] : [bucket("cmd_uid", uid)];

export const command = defineCallable({
  name: "command",
  input: CommandEnvelopeSchema,
  output: CommandResponseSchema,
  allow: ["seat", "host", "spectator"],
  gameIdOf: (i: CommandEnvelope): GameId => i.gameId,
  limits: commandLimits,
  runtime: RT.command,
  handler: commandHandler(),
});
