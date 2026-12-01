import { z } from "zod";
import { CommandEnvelopeSchema } from "./commands";
import { RejectionSchema } from "./errors";
import {
  CreateGameRequestSchema,
  CreateGameResponseSchema,
  DeleteGameRequestSchema,
  DeleteGameResponseSchema,
  HostProfileRequestSchema,
  HostProfileResponseSchema,
  ListGamesByHostRequestSchema,
  ListGamesByHostResponseSchema,
  SignOutEverywhereRequestSchema,
  SignOutEverywhereResponseSchema,
} from "./host";
import {
  JoinRequestSchema,
  JoinResponseSchema,
  LobbyRequestSchema,
  LobbyResponseSchema,
  ReissueRejoinLinkRequestSchema,
  ReissueRejoinLinkResponseSchema,
  RejoinRequestSchema,
  RejoinResponseSchema,
  SpectateRequestSchema,
  SpectateResponseSchema,
} from "./identity";
import { GameViewSchema } from "./view";

// The `command` pair (LLD 5 sections 3.1, 3.3 and 6.1, #40). `CommandResponseSchema` is the success arm (strict, exact
// keys, the caller's own `GameView`) or the strict `Rejection`; the wrapper adds `sv` to every arm (API8, API3). The
// success arm never carries a uid, an idempotency key or a raw aggregate: only what LLD 5 section 6.1 names.
//
// A text-only `saveDraft` has no new aggregate version; it returns the unchanged `version`/`view` and a new `draftSeq`.
// On a ledger replay `version` is the original commit and may be lower than `view.version` (LLD 3 section 5.4).
const NonNegInt = z.number().int().min(0);

export const CommandResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    version: NonNegInt,
    view: GameViewSchema,
    draftSeq: NonNegInt.optional(),
    replay: z.boolean(),
    sv: NonNegInt,
  }),
  RejectionSchema,
]);
export type CommandResponse = z.infer<typeof CommandResponseSchema>;

/**
 * One request/response pair per callable (LLD 5 section 3.3), and the single source the typed web client will generate
 * from. `command` (#40), the four host pairs (#41) and `joinGame`/`lobbyInfo` (#42); `rejoin`, the push pair and the rest
 * of LLD 4 arrive with #44/#43.
 */
export const CALLABLES = {
  command: { req: CommandEnvelopeSchema, res: CommandResponseSchema },
  createGame: { req: CreateGameRequestSchema, res: CreateGameResponseSchema },
  hostProfile: { req: HostProfileRequestSchema, res: HostProfileResponseSchema },
  listGamesByHost: { req: ListGamesByHostRequestSchema, res: ListGamesByHostResponseSchema },
  signOutEverywhere: { req: SignOutEverywhereRequestSchema, res: SignOutEverywhereResponseSchema },
  joinGame: { req: JoinRequestSchema, res: JoinResponseSchema },
  lobbyInfo: { req: LobbyRequestSchema, res: LobbyResponseSchema },
  rejoin: { req: RejoinRequestSchema, res: RejoinResponseSchema },
  spectate: { req: SpectateRequestSchema, res: SpectateResponseSchema },
  reissueRejoinLink: { req: ReissueRejoinLinkRequestSchema, res: ReissueRejoinLinkResponseSchema },
  deleteGame: { req: DeleteGameRequestSchema, res: DeleteGameResponseSchema },
} as const;
