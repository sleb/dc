import { z } from "zod";
import { RejectionSchema } from "./errors";
import { GameIdSchema, IdempotencyKeySchema, PlayerIdSchema } from "./ids";
import { WIRE_TEXT_MAX } from "./limits";

// The join and lobby callables (LLD 4 sections 4.1 and 8.2, LLD 5 sections 3.1 and 3.3; #42). Both are pre-membership:
// the request carries no authority field, the caller's principal never decides the seat, and the success arms are strict
// and end in the wrapper's `sv`. A code is a permissive string on the wire: a value that is not a room code is a miss in
// the handler, not `invalid-argument`; a structurally wrong target still fails the schema.

const Int = z.number().int().min(0);
const V = { v: z.number().int().min(1) };
const Code = z.string().max(WIRE_TEXT_MAX);

/** `{code}` or `{gameId}`; both strict, so a body with both (or neither) is invalid. */
export const JoinTargetSchema = z.union([z.strictObject({ code: Code }), z.strictObject({ gameId: GameIdSchema })]);
export const LobbyTargetSchema = JoinTargetSchema;
export type JoinTarget = z.infer<typeof JoinTargetSchema>;

export const JoinRequestSchema = z.object({
  ...V,
  target: JoinTargetSchema,
  displayName: z.string().max(WIRE_TEXT_MAX),
  /** A credential until the first sign-in (LLD 4 4.1, K-C); never logged. */
  idempotencyKey: IdempotencyKeySchema,
});
export const JoinResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    gameId: GameIdSchema,
    playerId: PlayerIdSchema,
    customToken: z.string().min(1),
    /** `{APP_ORIGIN}/g/{gameId}#k={secret}`; the only response that carries the secret. */
    rejoinUrl: z.string().min(1),
    version: Int,
    replay: z.boolean(),
    sv: Int,
  }),
  RejectionSchema,
]);
export type JoinRequest = z.infer<typeof JoinRequestSchema>;
export type JoinResponse = z.infer<typeof JoinResponseSchema>;

export const LobbyRequestSchema = z.object({ ...V, target: LobbyTargetSchema });
export const LobbyResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), joinable: z.literal(false), sv: Int }),
  /** Never a `gameId` (ID14); the count is the seated players. */
  z.strictObject({ ok: z.literal(true), joinable: z.literal(true), playerCount: Int, sv: Int }),
  RejectionSchema,
]);
export type LobbyRequest = z.infer<typeof LobbyRequestSchema>;
export type LobbyResponse = z.infer<typeof LobbyResponseSchema>;
