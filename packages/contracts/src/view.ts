import { z } from "zod";
import { CardIdSchema, GameIdSchema, PlayerIdSchema, ROOM_CODE_RE } from "./ids";
import { VIEW_SCHEMA } from "./version";
import { TalkEmoteSchema } from "./talk";
import { NonNegInt } from "./wire";

// GameView, ViewDoc and RoundDoc (LLD 2 4.1, 4.2, 7.1 are normative for fields; LLD 5 2.5 for the strict/loose rule).

// Enumerations as `as const` tuples. The Engine keeps its own literal types; a type test in packages/engine/test proves equality.
export const PHASES = ["LOBBY", "WRITING", "PLAYING", "FINISHED", "ENDED"] as const;
export const PLAYER_STATUSES = ["writing", "ready", "active", "left", "removed"] as const;
export const ROUND_PHASES = ["SUBMITTING", "JUDGING"] as const;
export const YOU_TURNS = ["lobby", "write", "ready", "submit", "submitted", "judge", "judge_wait", "wait", "sit_out", "paused", "over"] as const;
export const DEPARTED_REASONS = ["left", "removed", "gone"] as const;
/** Why a live game is paused (#129, LLD 2 4.2): too few active players in PLAYING, too few seated in WRITING. */
export const PAUSE_CAUSES = ["too_few_active", "too_few_seated"] as const;

export const PhaseSchema = z.enum(PHASES);
export const PlayerStatusSchema = z.enum(PLAYER_STATUSES);
export const RoundPhaseSchema = z.enum(ROUND_PHASES);
export const YouTurnSchema = z.enum(YOU_TURNS);
export const DepartedReasonSchema = z.enum(DEPARTED_REASONS);
export const PauseCauseSchema = z.enum(PAUSE_CAUSES);
export type Phase = z.infer<typeof PhaseSchema>;
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;
export type RoundPhase = z.infer<typeof RoundPhaseSchema>;
export type YouTurn = z.infer<typeof YouTurnSchema>;
export type DepartedReason = z.infer<typeof DepartedReasonSchema>;
export type PauseCause = z.infer<typeof PauseCauseSchema>;

/** Shared fields of the strict and loose draft schemas (LLD 1 `Draft`, LLD 8 `Draft.shared`). */
const DraftFields = { red: z.array(z.string()), green: z.array(z.string()), shared: z.array(z.string()).optional() };
/** The viewer's own unfinished draft text (LLD 1 `Draft`). */
export const DraftSchema = z.strictObject(DraftFields);
export type Draft = z.infer<typeof DraftSchema>;

const Int = z.number().int();
const NonNeg = NonNegInt;
const Pos = Int.positive();

/**
 * One definition, two parsers. `strict` (server, PJ2): closed objects, exact enums. `loose` (web): unknown keys allowed and every enum
 * position parses as any string; ids, regexes, numeric checks and the `audience`, `kind` and `schema` literals stay exact.
 * The return type describes the strict shape; the loose exports below are re-typed (enum positions widen to string).
 */
export const makeViewSchemas = (mode: "strict" | "loose") => {
  const obj = (mode === "strict" ? z.strictObject : z.looseObject) as typeof z.strictObject;
  const en = (<S extends z.ZodType>(e: S) => (mode === "strict" ? e : z.string())) as <S extends z.ZodType>(e: S) => S;

  const RoomCode = z.string().regex(ROOM_CODE_RE); // no trim or uppercase transform: a view carries the canonical code
  const Counts = obj({ red: NonNeg, green: NonNeg });
  const PublicSettings = obj({
    targetOverride: z.number().int().min(2).max(10).nullable(),
    profanity: en(z.enum(["on", "off"])),
    pack: en(z.enum(["family", "adult"])),
    variants: obj({ pitch: z.boolean(), writeIn: z.boolean(), redraw: z.boolean(), peoplesChoice: z.boolean() }),
    spectators: obj({ enabled: z.boolean(), vote: z.boolean() }),
  });
  // departure (#126): who left mid-game, the round open then (null in WRITING) and whether they had played it (their card was withdrawn).
  // A doc stored before PROJECTOR_REV 4 lacks it: loose reads absent as null, so the parsed value always has the key; strict requires it.
  const Departure = obj({ round: Pos.nullable(), withdrawn: z.boolean() }).nullable();
  // progress (#132): a writer's saved-card counts and their own write target, counts only (never draft text); null exactly when
  // cardsLeft is. A late joiner's target is their own, not writeCounts. A doc stored before PROJECTOR_REV 6 lacks it: loose reads absent as null.
  const Progress = obj({ saved: Counts, target: Counts }).nullable();
  // talk (#167): the live emote id or null; a doc stored before PROJECTOR_REV 7 lacks it, so loose reads absent as null and strict requires it.
  const Talk = en(TalkEmoteSchema).nullable();
  const PlayerPublic = obj({
    id: PlayerIdSchema, name: z.string(), joinOrder: NonNeg, status: en(PlayerStatusSchema),
    isHost: z.boolean(), score: NonNeg, cardsLeft: Counts.nullable(),
    departure: mode === "strict" ? Departure : Departure.default(null),
    progress: mode === "strict" ? Progress : Progress.default(null),
    talk: mode === "strict" ? Talk : Talk.default(null),
  });
  const RevealCard = obj({ submissionId: CardIdSchema, text: z.string(), pitch: z.string().nullable() });
  // expected: who still owes a play. submittedBy: who played, and it is NOT the reveal: a play the host removed keeps its author here
  // (LLD 1 open question 20), so `submittedBy.length >= reveal.length` and a client must not assert equality or map one to the other.
  const RoundPublic = obj({
    number: Pos, judgeId: PlayerIdSchema.nullable(), phase: en(RoundPhaseSchema),
    green: obj({ id: CardIdSchema, text: z.string() }),
    expected: z.array(PlayerIdSchema), submittedBy: z.array(PlayerIdSchema), reveal: z.array(RevealCard).nullable(),
  });
  const AwardsView = obj({
    peoplesChoice: z.array(PlayerIdSchema),
    podium: z.array(obj({
      rank: z.union([z.literal(1), z.literal(2), z.literal(3)]), round: Pos, cardId: CardIdSchema, playerId: PlayerIdSchema, votes: NonNeg,
    })),
  });
  const YouView = obj({
    playerId: PlayerIdSchema, status: en(PlayerStatusSchema), isHost: z.boolean(), isJudge: z.boolean(), turn: en(YouTurnSchema),
    score: NonNeg, roomCode: RoomCode,
    hand: z.array(obj({ id: CardIdSchema, text: z.string() })),
    writeTarget: Counts.nullable(), cardsLeft: Counts.nullable(),
    powerUsage: obj({ writeIn: z.boolean(), redraw: z.boolean() }),
    yourSubmission: obj({ cardId: CardIdSchema, text: z.string(), pitch: z.string().nullable() }).nullable(),
    myVotes: z.record(z.string().regex(/^[1-9][0-9]*$/), CardIdSchema),
  });
  const HostPanel = obj({
    roomCode: RoomCode,
    playability: obj({ n: NonNeg, target: Pos, totals: Counts, rMin: NonNeg, gMin: NonNeg, meets: z.boolean() }),
    writeCountsOverride: Counts.nullable(),
  });
  // pause (#129): why the game is paused and how many more players it needs, counts only; null exactly when paused is false.
  // A doc stored before PROJECTOR_REV 5 lacks it: loose reads absent as null; strict requires it.
  const Pause = obj({ cause: en(PauseCauseSchema), needed: Pos }).nullable();
  const Live = {
    kind: z.literal("live"), gameId: GameIdSchema, version: NonNeg, phase: en(PhaseSchema), paused: z.boolean(),
    pause: mode === "strict" ? Pause : Pause.default(null), settings: PublicSettings,
    target: Pos, targetFrozen: z.boolean(), writeCounts: Counts.nullable(), players: z.array(PlayerPublic), waitingOn: z.array(PlayerIdSchema),
    round: RoundPublic.nullable(), resolved: NonNeg, winnerId: PlayerIdSchema.nullable(), awards: AwardsView.nullable(),
  };
  const GameView = z.discriminatedUnion("audience", [
    obj({ ...Live, audience: z.literal("spectator") }),
    obj({ ...Live, audience: z.literal("host"), host: HostPanel }),
    obj({ ...Live, audience: z.literal("player"), you: YouView, host: HostPanel.optional() }),
    obj({ kind: z.literal("departed"), audience: z.literal("departed"), gameId: GameIdSchema, version: NonNeg, reason: en(DepartedReasonSchema) }),
  ]);
  // viewsRev: clients order snapshots by (version, viewsRev) lexicographically (LLD 2 8.4). draft and draftSeq are the second region,
  // written independently; absent in a `view` write, so they are optional here.
  const ViewDoc = obj({
    schema: z.literal(VIEW_SCHEMA), viewsRev: NonNeg, gameId: GameIdSchema, enabled: z.boolean(), version: NonNeg, generatedAt: NonNeg,
    view: GameView.nullable(), draftSeq: NonNeg.optional(), draft: (mode === "strict" ? DraftSchema : obj(DraftFields)).nullable().optional(),
  });
  const RoundDoc = obj({
    schema: z.literal(VIEW_SCHEMA), round: Pos, judgeId: PlayerIdSchema, winnerId: PlayerIdSchema, winnerCardId: CardIdSchema,
    green: obj({ id: CardIdSchema, text: z.string().nullable() }),
    plays: z.array(obj({ playerId: PlayerIdSchema, cardId: CardIdSchema, text: z.string().nullable(), pitch: z.string().nullable() })),
    absent: z.array(PlayerIdSchema), resolvedAt: NonNeg, redacted: z.boolean(),
  });
  return { GameView, ViewDoc, RoundDoc };
};

type Strict = ReturnType<typeof makeViewSchemas>;
export type GameView = z.infer<Strict["GameView"]>;
export type ViewDoc = z.infer<Strict["ViewDoc"]>;
export type RoundDoc = z.infer<Strict["RoundDoc"]>;

/** The loose type: every enum position (phase, status, turn, profanity, pack, reason, cause) is a plain string. */
type EnumKey = "phase" | "status" | "turn" | "profanity" | "pack" | "reason" | "cause" | "talk";
type WidenEnums<T> = T extends readonly (infer U)[] ? WidenEnums<U>[]
  : T extends object ? { [K in keyof T]: K extends EnumKey ? WidenEnum<T[K]> : WidenEnums<T[K]> } : T;
type WidenEnum<V> = V extends string ? string : WidenEnums<V>;
export type GameViewLoose = WidenEnums<GameView>;
export type ViewDocLoose = WidenEnums<ViewDoc>;
export type RoundDocLoose = WidenEnums<RoundDoc>;

const strict = makeViewSchemas("strict");
const loose = makeViewSchemas("loose") as unknown as {
  GameView: z.ZodType<GameViewLoose>; ViewDoc: z.ZodType<ViewDocLoose>; RoundDoc: z.ZodType<RoundDocLoose>;
};

/** Server only (PJ2): closed. */
export const GameViewSchema = strict.GameView;
export const ViewDocSchema = strict.ViewDoc;
export const RoundDocSchema = strict.RoundDoc;
/** Web: tolerant of additive change (LLD 5 2.5 loose rule). */
export const GameViewLooseSchema = loose.GameView;
export const ViewDocLooseSchema = loose.ViewDoc;
export const RoundDocLooseSchema = loose.RoundDoc;
