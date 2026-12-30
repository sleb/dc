import { z } from "zod";
import { GameIdSchema, PlayerIdSchema, ROOM_CODE_RE } from "./ids";
import { CommandEnvelopeSchema } from "./commands";
import {
  ClaimCardsRequestSchema,
  ClaimCardsResponseSchema,
  DeckIdSchema,
  EditDeckRequestSchema,
  EditDeckResponseSchema,
  PreviewClaimRequestSchema,
  PreviewClaimResponseSchema,
  SaveCardRequestSchema,
  SaveCardResponseSchema,
  StartClaimRequestSchema,
  StartClaimResponseSchema,
} from "./deck";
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
import { GameViewLooseSchema, GameViewSchema, type GameViewLoose } from "./view";
import { NonNegInt } from "./wire";

// The `command` pair (LLD 5 sections 3.1, 3.3 and 6.1, #40). `CommandResponseSchema` is the success arm (strict, exact
// keys, the caller's own `GameView`) or the strict `Rejection`; the wrapper adds `sv` to every arm (API8, API3). The
// success arm never carries a uid, an idempotency key or a raw aggregate: only what LLD 5 section 6.1 names.
//
// A text-only `saveDraft` has no new aggregate version; it returns the unchanged `version`/`view` and a new `draftSeq`.
// On a ledger replay `version` is the original commit and may be lower than `view.version` (LLD 3 section 5.4).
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

const LooseRejectionSchema = z.looseObject({ ok: z.literal(false), reason: z.string(), version: NonNegInt, detail: z.string().optional(), retryAfterMs: z.number().int().positive().optional(), sv: NonNegInt });

// What the web client parses with (LLD 5 section 2.6): added fields pass, and `reason`, `detail` and the view's enums are any
// string. Not in `CALLABLES`, so the server's strict pair and the compat snapshot are unchanged.
export const CommandResponseLooseSchema = z.union([
  z.looseObject({ ok: z.literal(true), version: NonNegInt, view: GameViewLooseSchema, draftSeq: NonNegInt.optional(), replay: z.boolean(), sv: NonNegInt }),
  LooseRejectionSchema,
]);
export type CommandResponseLoose =
  | { ok: true; version: number; view: GameViewLoose; draftSeq?: number | undefined; replay: boolean; sv: number }
  | { ok: false; reason: string; version: number; detail?: string | undefined; retryAfterMs?: number | undefined; sv: number };

// The same rule for the other callables the web's screens and session call (LLD 7 section 5.1; #48): added fields pass and
// `reason`, `detail` and `phase` are any string; ids and numbers stay exact. #51 added the host console's two callables;
// #265 added the two deck callables (`saveCard`, `editDeck`) and #266 the three claim callables (`startClaim`,
// `previewClaim`, `claimCards`) ahead of their web screens. This loose table itself lives outside `CALLABLES`, like the
// loose pair above; those five are also in `CALLABLES` below.
const success = <S extends z.ZodRawShape>(shape: S) => z.looseObject({ ok: z.literal(true), ...shape, sv: NonNegInt });
const loose = <S extends z.ZodRawShape>(shape: S) => z.union([success(shape), LooseRejectionSchema]);
const Seat = { playerId: PlayerIdSchema, customToken: z.string().min(1) };
const HostGame = z.looseObject({ gameId: GameIdSchema, roomCode: z.string().regex(ROOM_CODE_RE).nullable(), phase: z.string(), playerCount: NonNegInt, createdAt: NonNegInt });

export const LOOSE_RESPONSES = {
  rejoin: loose(Seat),
  joinGame: loose({ ...Seat, gameId: GameIdSchema, rejoinUrl: z.string().min(1), version: NonNegInt, replay: z.boolean() }),
  lobbyInfo: z.union([success({ joinable: z.literal(false) }), success({ joinable: z.literal(true), playerCount: NonNegInt }), LooseRejectionSchema]),
  spectate: loose({ available: z.boolean(), vote: z.boolean() }),
  createGame: loose({ gameId: GameIdSchema, roomCode: z.string().regex(ROOM_CODE_RE), inviteUrl: z.string(), replay: z.boolean() }),
  hostProfile: loose({ hostId: z.string().min(1), createdAt: NonNegInt }),
  listGamesByHost: loose({ games: z.array(HostGame), next: z.looseObject({ createdAt: NonNegInt, gameId: GameIdSchema }).nullable() }),
  signOutEverywhere: loose({}),
  reissueRejoinLink: loose({ rejoinUrl: z.string().min(1) }),
  deleteGame: loose({ deleting: z.literal(true) }),
  saveCard: loose({}),
  editDeck: loose({ deckId: DeckIdSchema.optional() }),
  startClaim: loose({ ticket: z.string().min(1) }),
  previewClaim: loose({ cards: z.array(z.string()) }),
  claimCards: loose({}),
} as const;

/**
 * One request/response pair per callable (LLD 5 section 3.3), and the single source the typed web client will generate
 * from. All sixteen shipped rows are here: `command` (#40), the four host pairs (#41), `joinGame`/`lobbyInfo` (#42),
 * the four identity pairs (#43), the two deck callables (#265) and the three claim callables (#266).
 * `packages/contracts/compat/v{CONTRACT_V}.json` is the frozen JSON Schema of every pair, compared on every PR by
 * `bun run test:compat` under the additive rules of LLD 5 section 2.6; `bun run contracts:snapshot` regenerates it. The
 * push pair (`registerPush`/`unregisterPush`) stays in M7.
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
  saveCard: { req: SaveCardRequestSchema, res: SaveCardResponseSchema },
  editDeck: { req: EditDeckRequestSchema, res: EditDeckResponseSchema },
  startClaim: { req: StartClaimRequestSchema, res: StartClaimResponseSchema },
  previewClaim: { req: PreviewClaimRequestSchema, res: PreviewClaimResponseSchema },
  claimCards: { req: ClaimCardsRequestSchema, res: ClaimCardsResponseSchema },
} as const;
