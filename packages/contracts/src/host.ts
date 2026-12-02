import { z } from "zod";
import { RejectionSchema } from "./errors";
import { GameIdSchema, IdempotencyKeySchema, RoomCodeSchema } from "./ids";
import { WIRE_TEXT_MAX } from "./limits";
import { SettingsPatchSchema } from "./settings";
import { PhaseSchema } from "./view";

// The host callables (LLD 5 sections 3.1 and 3.3, issue #41): `createGame`, `hostProfile`, `listGamesByHost` and
// `signOutEverywhere`. Every request carries only `v` plus user input; the caller's uid comes from the verified token,
// never the body (no authority field). Every success arm is a strictObject and ends in the wrapper's `sv`; every
// response is the success arm or the strict `Rejection` (API3, API8).

const Int = z.number().int().min(0);
const V = { v: z.number().int().min(1) };
/** A Firebase uid (28 chars for a host) or a seat uid; the server only ever returns the caller's own. */
const HostId = z.string().min(1).max(128);

export const HostProfileRequestSchema = z.object({ ...V });
export const HostProfileResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), hostId: HostId, createdAt: Int, sv: Int }),
  RejectionSchema,
]);
export type HostProfileRequest = z.infer<typeof HostProfileRequestSchema>;
export type HostProfileResponse = z.infer<typeof HostProfileResponseSchema>;

export const CreateGameRequestSchema = z.object({
  ...V,
  idempotencyKey: IdempotencyKeySchema,
  hostName: z.string().max(WIRE_TEXT_MAX),
  settings: SettingsPatchSchema.optional(),
});
export const CreateGameResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), gameId: GameIdSchema, roomCode: RoomCodeSchema, inviteUrl: z.string(), replay: z.boolean(), sv: Int }),
  RejectionSchema,
]);
export type CreateGameRequest = z.infer<typeof CreateGameRequestSchema>;
export type CreateGameResponse = z.infer<typeof CreateGameResponseSchema>;

/** The `listGamesByHost` keyset cursor (LLD 5 section 3.3, Q4): the declared `gamesByHost` order plus Firestore's
 * `__name__` tiebreaker, so it is exactly the last raw document read. */
export const HostGamesCursorSchema = z.strictObject({ createdAt: Int, gameId: GameIdSchema });
export const HostGameRowSchema = z.strictObject({
  gameId: GameIdSchema,
  /** Null once the game no longer holds a code (FINISHED, ENDED). */
  roomCode: RoomCodeSchema.nullable(),
  phase: PhaseSchema,
  /** Seated players only (writing, ready or active), the same meaning as `lobbyInfo`'s count. */
  playerCount: Int,
  createdAt: Int,
});
export const ListGamesByHostRequestSchema = z.object({
  ...V,
  limit: z.number().int().min(1).max(50).optional(),
  after: HostGamesCursorSchema.optional(),
});
export const ListGamesByHostResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), games: z.array(HostGameRowSchema), next: HostGamesCursorSchema.nullable(), sv: Int }),
  RejectionSchema,
]);
export type ListGamesByHostRequest = z.infer<typeof ListGamesByHostRequestSchema>;
export type ListGamesByHostResponse = z.infer<typeof ListGamesByHostResponseSchema>;
export type HostGameRow = z.infer<typeof HostGameRowSchema>;

export const SignOutEverywhereRequestSchema = z.object({ ...V });
export const SignOutEverywhereResponseSchema = z.union([z.strictObject({ ok: z.literal(true), sv: Int }), RejectionSchema]);
export type SignOutEverywhereRequest = z.infer<typeof SignOutEverywhereRequestSchema>;
export type SignOutEverywhereResponse = z.infer<typeof SignOutEverywhereResponseSchema>;

/** `deleteGame` (LLD 3 6.4, LLD 5 3.1; #43): the host's phase-0 request. The success arm has no `replay`; a repeat returns
 * the strict rejection with `NOT_FOUND`, which the client maps to success (API15). */
export const DeleteGameRequestSchema = z.object({ ...V, gameId: GameIdSchema, idempotencyKey: IdempotencyKeySchema });
export const DeleteGameResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), deleting: z.literal(true), sv: Int }),
  RejectionSchema,
]);
export type DeleteGameRequest = z.infer<typeof DeleteGameRequestSchema>;
export type DeleteGameResponse = z.infer<typeof DeleteGameResponseSchema>;
