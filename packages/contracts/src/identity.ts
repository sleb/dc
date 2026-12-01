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

// The rejoin, spectate and reissue callables (LLD 4 sections 5, 6.1 and 7, LLD 5 sections 3.1 and 3.3; #43). The rejoin
// request is deliberately permissive: a gameId or secret of any type (or a missing one) parses and the handler answers
// the uniform NOT_FOUND (ID10). Only `v` is still gated by the wrapper, so a non-object body can only be CLIENT_OUTDATED.

export const RejoinRequestSchema = z.object({
  ...V,
  gameId: z.string().max(WIRE_TEXT_MAX).catch(""),
  secret: z.string().max(WIRE_TEXT_MAX).catch(""),
});
export const RejoinResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), playerId: PlayerIdSchema, customToken: z.string().min(1), sv: Int }),
  RejectionSchema,
]);
export type RejoinRequest = z.infer<typeof RejoinRequestSchema>;
export type RejoinResponse = z.infer<typeof RejoinResponseSchema>;

export const SpectateRequestSchema = z.object({ ...V, gameId: GameIdSchema });
export const SpectateResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), available: z.boolean(), vote: z.boolean(), sv: Int }),
  RejectionSchema,
]);
export type SpectateRequest = z.infer<typeof SpectateRequestSchema>;
export type SpectateResponse = z.infer<typeof SpectateResponseSchema>;

export const ReissueRejoinLinkRequestSchema = z.object({ ...V, gameId: GameIdSchema, playerId: PlayerIdSchema });
export const ReissueRejoinLinkResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), rejoinUrl: z.string().min(1), sv: Int }),
  RejectionSchema,
]);
export type ReissueRejoinLinkRequest = z.infer<typeof ReissueRejoinLinkRequestSchema>;
export type ReissueRejoinLinkResponse = z.infer<typeof ReissueRejoinLinkResponseSchema>;
