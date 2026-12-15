# Deep Cuts: LLD 5, Command API & Contracts

Status: draft v0.1. Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1), [02-view-projector.md](./02-view-projector.md) (LLD 2), [03-game-store.md](./03-game-store.md) (LLD 3) and [04-identity-sessions.md](./04-identity-sessions.md) (LLD 4). This LLD specifies the callable surface, `packages/contracts` (zod schemas, error codes, versioning), the request pipeline and the `defineCallable` wrapper, the `command` handler, the Firestore-backed rate limiter and its bucket table, API observability, and the API test plan. It builds on the names and types of LLDs 0 to 4 unchanged (`Principal`, `principalOf`, `assertSeatLive`, `toActor`, `runCommand`, `CommandOutcome`, `StoreError`, `Rejection`, `ErrorCode`, `ViewDoc`, `RoundDoc`, `RateLimitDoc`); conflicts are recorded at the end rather than silently fixed. HLD invariants A1 to A4 are kept; new API invariants are labeled **API1 onward**. "Must" statements are testable. Code lives in `functions/src/api/` and `packages/contracts/`.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Rejection vs failure on the wire | A typed domain **rejection** is an HTTP-success body `{ok:false, reason, ...}`. Only gates (no auth, bad shape, outdated client) and infrastructure **failures** are `HttpsError`s | HLD 4.2 shape; clients never confuse "the game said no" with "the system broke"; retry rules differ |
| Creating and deleting games | Separate callables `createGame` and `deleteGame`; `command` rejects `createGame`, `join`, `deleteGame`, `importDeck`, `markReminded` at the schema | They need no aggregate to exist, a host-only principal, an extra Auth check (`deleteGame`), their own limits and ledgers (LLD 3 6.1, 6.4) |
| Wire names | `idempotencyKey` everywhere on the wire (HLD 4.2); `idemKey` stays the internal Store name (LLD 3) | One client helper, one name; conflict 2 |
| Request schemas | Non-strict (`z.object`: unknown keys stripped), with one exception: the `setTableTalk` payload is strict (`z.strictObject({emote})`, #167, 2.4) so no free-text or extra field can ever be accepted or stripped into success. **Response and view schemas are strict on the server** (`z.strictObject`, PJ2) and lenient on the client | Forward-compat during deploy skew vs. fail-closed redaction; table talk's closed catalog |
| Version signal | Integer `v` in every request, `sv` in every response, `ViewDoc.schema`/`viewsRev` for documents | Section 2.5 |
| Rate limiter | Fixed window, transactional counter per bucket, hashed keys, lockout, TTL | Section 7 |
| `consumeAppCheckToken` | Not adopted; `enforceAppCheck: true` on every callable | LLD 4 conflict 13 resolved: accept |
| Deck callables | Names and schemas **reserved** in `contracts`; nothing deployed in v1 | Deck Library is a later phase |

## 2. `packages/contracts`

### 2.1 Layout and build

```
packages/contracts/
  package.json         # "name": "@dc/contracts"; exports { ".": "./src/index.ts" }; dependencies: { "zod": "<exact 4.x>" } and nothing else
  tsconfig.json        # lib ["ES2023"], types []  (LLD 0 section 5): no DOM, no Node
  src/
    index.ts           # the only public entry; re-exports everything below
    version.ts         # CONTRACT_V, MIN_V, view SCHEMA constants
    ids.ts             # GameId, PlayerId, CardId, Uid, IdempotencyKey schemas and regexes
    limits.ts          # shared numeric caps (MAX_SEATED, MAX_TOTAL_JOINS, MAX_VOTES, text caps)
    errors.ts          # ERROR_CODES, REJECTION_DETAILS, DETAIL_BY_CODE, RejectionSchema, GATE_REASONS
    settings.ts        # Settings pieces of the command patch (2.4): VariantsSchema, SpectatorsSchema, PackIdSchema, SettingsPatchSchema, Settings (view.ts declares its own strict and loose copies of the public pieces, pinned to these by `contracts/test/view.test.ts`)
    talk.ts            # the table-talk catalog (#167): TALK_EMOTES (the exact eight literal ids), TalkEmoteSchema, TalkEmoteId; no free-text, slug or label map
    commands.ts        # payload schemas, CommandEnvelopeSchema, toEngineCommand, SERVER_ONLY_COMMANDS, Command/ClientCommand/ServerOnlyCommand types
    view.ts            # GameView, ViewDoc, RoundDoc schema factory (strict and loose), enum tuples, DraftSchema (issue #27)
    callables.ts       # request/response schemas for every callable, CALLABLES
    json-schema.ts     # the pinned z.toJSONSchema wrapper the compat gate uses (a build-time helper, not a wire type)
  test/                # schema, compat and fixture tests (bun:test)
  compat/              # frozen JSON-Schema snapshots per released CONTRACT_V, compared by `bun run test:compat` (section 2.6)
```

- Built so far (issues #18, #27, #44 and #167): `version`, `ids`, `limits`, `errors`, `settings`, `talk`, `commands`, `view`, `callables`, `json-schema` and `index`; `callables.ts` holds all eleven v1 pairs and `compat/v1.json` is the first frozen snapshot (141 KB, regenerated only by `bun run contracts:snapshot`). Tests are in `test/`, included by `tsconfig.test.json`. The Playwright browser smoke and the Node 22 run are deferred to the first bundling step (#45); until then isolation is covered by a dependencies assertion and a source scan (no `node:*`, `bun*`, `firebase*`, `@dc/*` import; no `Date`, `crypto`, `fetch`). zod is pinned to 4.6.7.
- Consumed as TypeScript source (LLD 0 section 3); never built separately. `functions` bundles it, Vite compiles it for `web`. Types come from `z.infer`; no hand-written duplicate of a wire type exists (tech-stack section 8).
- Runtime dependency: **zod only**. No `firebase*`, `node:*`, `bun*`, no `@dc/*` import (LLD 0 P5 already lints this). No `Date`, `crypto`, `fetch`: uuid and hashing helpers live in `functions` and `web`. Runs unchanged in Node 22 and in browsers (tests run it under `bun test` now; the Playwright page-evaluate smoke and the Node 22 run are deferred to #45).
- zod is pinned to one exact version in `packages/contracts/package.json`; the APIs used (`object`, `strictObject`, `discriminatedUnion`, `infer`, `looseObject`) exist in zod 3.25 and 4. `bun.lock` carries it.
- `src/index.ts` exports **values** (schemas, constants, `toEngineCommand`) and **types**. It exports no function that performs I/O.

### 2.2 Identifiers, caps, versions

```ts
// ids.ts
export const GameIdSchema   = z.string().regex(/^[A-Za-z0-9]{20}$/);
export const PlayerIdSchema = z.string().regex(/^p_[a-z2-7]{8}$/);          // alphabet ratified by LLD 4 2.1
export const CardIdSchema   = z.string().regex(/^c_[a-z0-9]{10}$/);         // LLD 1 says "base-32"; accept a-z0-9 so an alphabet choice cannot break old clients (conflict 11)
export const IdempotencyKeySchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);  // lowercase UUIDv4
export const RoomCodeSchema = z.string().trim().toUpperCase().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/);   // alphabet from LLD 3 2.4

// limits.ts: DoS guards at the edge; the Engine remains the semantic authority (X1, M-rules)
export const VIEW_DOC_BUDGET_BYTES = 64 * 1024, VIEW_DOC_MAX_BYTES = 512 * 1024;   // PJ14, built in 2.3 (#29); the cap is enforced inside the Engine's fanOut
export const MAX_SEATED = 10, MAX_TOTAL_JOINS = 50, MAX_VOTES = 1500;      // last two are Engine-enforced via totalJoins and votes.length (section 8.2)
export const TEXT_LIMITS = { name: 24, card: 80, pitch: 140 } as const;     // code points; the Engine's semantic limits; LLD 7 imports it for input maxlength and counters
export const WIRE_TEXT_MAX = 400;     // UTF-16 units per card/name/pitch string at the edge; deliberately above every TEXT_LIMITS value
export const WIRE_DRAFT_MAX = 40;     // strings per color in saveDraft; Engine cap is writeTarget
// version.ts
export const CONTRACT_V = 1;          // wire major; bumped only by a breaking change (section 2.5)
export const MIN_V = 1;               // oldest wire major the deployed server still serves
export const VIEW_SCHEMA = 1;         // ViewDoc.schema, RoundDoc.schema
```

### 2.3 Error codes (finalizes HLD 4.3 plus the Engine's proposals)

```ts
// errors.ts
export const ERROR_CODES = [
  // HLD 4.3
  "NOT_AUTHORIZED", "WRONG_PHASE", "STALE", "NOT_IN_HAND", "ALREADY_SUBMITTED", "ALREADY_TALKED", "ROOM_FULL", "NAME_TAKEN",
  "CONTENT_REJECTED", "PAUSED", "RATE_LIMITED", "NOT_FOUND",
  // LLD 1 5.3, adopted
  "NOT_PLAYABLE", "INVALID_ARGUMENT", "VARIANT_UNAVAILABLE",
] as const;
export const ErrorCodeSchema = z.enum(ERROR_CODES);

// Closed set of `detail` strings. LLD 1/4 introduced most of these; join_cap (`totalJoins >= MAX_TOTAL_JOINS`) and vote_cap (`votes.length >= MAX_VOTES`) are the Engine caps enforced by LLD 1 (8.2).
export const DETAIL_BY_CODE = {
  CONTENT_REJECTED:    ["EMPTY", "TOO_LONG", "INVALID_CHARS", "PROFANITY"],
  NOT_PLAYABLE:        ["below_minimum", "players", "minimums", "no_submissions", "incomplete", "no_replacement"],
  WRONG_PHASE:         ["finished"],
  NOT_AUTHORIZED:      ["sitting_out", "own_card", "seat_revoked"],   // seat_revoked: assertSeatLive refused a removed or reissued seat (LLD 4 ID3); client shows "ask the host"
  ROOM_FULL:           ["join_cap"],
  VARIANT_UNAVAILABLE: ["vote_cap"],
  NOT_FOUND:           ["seat_replaced"],
  // STALE, NOT_IN_HAND, ALREADY_SUBMITTED, ALREADY_TALKED, NAME_TAKEN, PAUSED, RATE_LIMITED, INVALID_ARGUMENT: never a detail
} as const satisfies Partial<Record<ErrorCode, readonly string[]>>;

export const GATE_REASONS = ["CLIENT_OUTDATED"] as const;   // HttpsError details only, never in a body (2.5)

export const RejectionSchema = z.strictObject({
  ok: z.literal(false),
  reason: ErrorCodeSchema,
  version: z.number().int().nonnegative(),      // aggregate version the rejection was decided against; 0 when no game state was read
  detail: z.enum([...new Set(Object.values(DETAIL_BY_CODE).flat())] as [string, ...string[]]).optional(),
  retryAfterMs: z.number().int().positive().optional(),   // RATE_LIMITED only
  sv: z.number().int(),
});
```

`version` is required in every rejection body, from every callable. **#167:** `ALREADY_TALKED` is the closed 15th code (a second `setTableTalk` in the same round/epoch); it never carries a `detail` and is an additive enum member within `CONTRACT_V` 1 (clients default-branch an unknown reason). The identity callables (`joinGame`, `rejoin`, `lobbyInfo`, `spectate`, `reissueRejoinLink`, and the rest of LLD 4) send the decision version of the game they read when one was read (for example a `joinGame` rejected by the Engine), and `version: 0` when no game state was read (rate limits, unresolved codes, uniform `rejoin` `NOT_FOUND`, principal refusals). `RATE_LIMITED` is produced only by the API layer (LLD 1: never by the Engine). `CLIENT_OUTDATED` is deliberately not an `ErrorCode`: it is a gate answer (2.5) that must work even when the client cannot parse the current body shape.

### 2.4 Command envelope and payloads

The envelope is HLD 4.2 with `v` added. Payloads match LLD 1 section 7 field for field.

```ts
// commands.ts
const env = <T extends string, P extends z.ZodRawShape>(type: T, payload: P, needsVersion = false, strict = false) => z.object({
  v: z.number().int().min(1), gameId: GameIdSchema, idempotencyKey: IdempotencyKeySchema,
  expectedVersion: needsVersion ? z.number().int().nonnegative() : z.number().int().nonnegative().optional(),
  type: z.literal(type), payload: strict ? z.strictObject(payload) : z.object(payload),
});
const Text = z.string().max(WIRE_TEXT_MAX);
const Pitch = Text.optional();

export const CommandEnvelopeSchema = z.discriminatedUnion("type", [
  env("updateSettings",    { patch: SettingsPatchSchema }),
  env("leave",             {}),
  env("removePlayer",      { playerId: PlayerIdSchema }),
  env("removeCard",        { cardId: CardIdSchema }),
  env("startGame",         {}),
  env("saveDraft",         { red: z.array(Text).max(WIRE_DRAFT_MAX), green: z.array(Text).max(WIRE_DRAFT_MAX) }),
  env("finishWriting",     {}),
  env("confirmSubmission", { cardId: CardIdSchema, pitch: Pitch }, true),
  env("writeIn",           { text: Text, pitch: Pitch }, true),
  env("redraw",            {}),
  env("closeSubmissions",  {}, true),
  env("pickWinner",        { submissionId: CardIdSchema }, true),
  env("passJudging",       {}, true),
  env("castVote",          { round: z.number().int().positive(), submissionId: CardIdSchema }),
  env("setTableTalk",      { emote: TalkEmoteSchema }, false, true),   // #167: the one strict payload
  env("endGame",           {}),
]);
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;
export type ClientCommandType = CommandEnvelope["type"];
export const SERVER_ONLY_COMMANDS = ["createGame", "join", "importDeck", "deleteGame", "markReminded"] as const;

// SettingsPatchSchema: targetOverride int 2..10 | null; profanity "on"|"off"; pack "family"|"adult" (5.12, #136); variants and spectators as
// COMPLETE objects (never partial inner objects: LLD 1 does not say whether a patch merges nested keys, conflict 10); writeCountsOverride
// {red 0..10, green 0..10} | null.
export function toEngineCommand(e: CommandEnvelope): ClientCommand {          // pure; the only place an envelope becomes an Engine Command
  return { type: e.type, ...e.payload, ...(e.expectedVersion === undefined ? {} : { expectedVersion: e.expectedVersion }) } as ClientCommand;
}
```

| Command type (client) | Payload | `expectedVersion` |
|---|---|---|
| `updateSettings` | `{patch}` | optional, ignored |
| `leave`, `startGame`, `finishWriting`, `redraw`, `endGame` | `{}` | optional, ignored |
| `removePlayer` / `removeCard` | `{playerId}` / `{cardId}` | optional, ignored |
| `saveDraft` | `{red[], green[]}` | optional, ignored |
| `castVote` | `{round, submissionId}` | optional, ignored |
| `setTableTalk` (#167) | `{emote}` — strict: one of the eight contracts `TALK_EMOTES` literals; no other payload key | optional, ignored |
| `confirmSubmission` | `{cardId, pitch?}` | **required** |
| `writeIn` | `{text, pitch?}` | **required** |
| `closeSubmissions`, `passJudging` | `{}` | **required** |
| `pickWinner` | `{submissionId}` | **required** |

**Table talk (#167), the one strict command payload.** `TALK_EMOTES` in `talk.ts` is the single flat list of the eight ruled literal ids (`Ha!`, `Nice`, `Ouch`, `Hmm…`, `Hurry up`, `Good luck`, `Wow`, `GG`), imported by the Engine (`commands/talk.ts`); there is no free-text field, slug or label map. `setTableTalk`'s payload is `z.strictObject({ emote: TalkEmoteSchema })`: an unknown id, a wrong type, a missing `emote` or any extra payload key fails the shape (`invalid-argument`, `INVALID_REQUEST`) before the handler or any write; "extra field" includes any extra payload key, while the envelope itself stays non-strict as in section 1 (unknown envelope keys are still stripped). This is a deliberate deviation from the default non-strict request rule in section 1: no free-text or extra field may ever be accepted or silently stripped into success, and a future talk change is an additive enum expansion, not a new field. The other request schemas stay non-strict.

Built shape (issue #18): there are **strict command schemas only**. The "strict and loose" pair applies to the view schemas (2.5, issue #27); a command envelope has no loose variant (unknown envelope keys are stripped by `z.object`, as decided in section 1, except the strict `setTableTalk` payload above). The server-only commands are **plain TypeScript types** (`ServerOnlyCommand`), not schemas, so nothing can parse them off the wire; `SERVER_ONLY_COMMANDS` is the runtime name list and tests assert it is disjoint from the envelope types and that both together equal the LLD 1 section 7 name list. `ClientCommand` is derived from the envelope type (payload fields flattened, plus optional `expectedVersion`); `Command = ClientCommand | ServerOnlyCommand`. `SettingsPatchSchema` and its pieces live in `settings.ts` so the view schemas reuse them. Server-only shapes also carry `expectedVersion?`, as LLD 1 section 7 says every command does.

The required five are exactly the commands LLD 1 5.3 step 3 can answer with `STALE`. `Command`, `ClientCommand`, `ErrorCode` and the server-only command shapes (`createGame`, `join`, `importDeck`, `deleteGame`, `markReminded`, written as in LLD 1 section 7) are exported here; the Engine imports them (LLD 1 section 2).

### 2.5 `GameView`, `ViewDoc`, `RoundDoc`

LLD 2 section 4.2 and 7.1 are normative for every field name, nullability and meaning; this LLD owns the zod. The schemas are built by a factory so the server gets strict and the client gets lenient parsing from one definition:

```ts
// view.ts (built, issue #27; the file is the reference for every field, LLD 2 4.2 and 7.1 for meaning)
export const PHASES = ["LOBBY", "WRITING", "PLAYING", "FINISHED", "ENDED"] as const;   // also PLAYER_STATUSES, ROUND_PHASES, YOU_TURNS, DEPARTED_REASONS
export const makeViewSchemas = (mode: "strict" | "loose") => {
  const obj = mode === "strict" ? z.strictObject : z.looseObject;
  const en = (e) => (mode === "strict" ? e : z.string());   // loose: any string in enum positions (forward compatibility)
  // Counts, PublicSettings, PlayerPublic, RevealCard, RoundPublic, AwardsView, YouView, HostPanel, Live: LLD 2 4.2, field for field
  const GameView = z.discriminatedUnion("audience", [spectator, host, player /* host optional */, departed]);
  // viewsRev: clients order snapshots by (version, viewsRev) lexicographically, so a rebuild at the same version wins (LLD 2)
  const ViewDoc = obj({ schema: z.literal(VIEW_SCHEMA), viewsRev, gameId, enabled, version, generatedAt,
    view: GameView.nullable(), draftSeq: NonNeg.optional(), draft: Draft.nullable().optional() });
  const RoundDoc = obj({ schema, round, judgeId, winnerId, winnerCardId, green: { id, text: string | null }, plays, absent, resolvedAt, redacted });
  return { GameView, ViewDoc, RoundDoc };
};
export const { GameView: GameViewSchema, ViewDoc: ViewDocSchema, RoundDoc: RoundDocSchema } = makeViewSchemas("strict");  // server only: PJ2
export const { GameView: GameViewLooseSchema, ViewDoc: ViewDocLooseSchema, RoundDoc: RoundDocLooseSchema } = makeViewSchemas("loose");  // web
```

Built shape (issue #27), where it refines the sketch above:

- **Types** `GameView`, `ViewDoc`, `RoundDoc` are inferred from the strict schemas. The loose exports are re-typed with a `WidenEnums` mapped type (`GameViewLoose`, `ViewDocLoose`, `RoundDocLoose`): every `phase`, `status`, `turn`, `profanity`, `pack`, `reason` and `talk` key is `string` (nullable positions keep `null`), discriminators stay literal. The factory itself returns the strict shape; the loose set is cast once, where it is exported.
- **Names.** The settings leaf is `PublicSettings` inside the factory (`settings.ts` already exports `Settings`, which includes `writeCountsOverride`); `Draft` is exported as `DraftSchema`/`Draft`, a strict object in strict mode; loose mode uses a loose draft object inside `ViewDoc`. The enum tuples are `PHASES`, `PLAYER_STATUSES`, `ROUND_PHASES`, `YOU_TURNS`, `DEPARTED_REASONS`, each with a `...Schema` (`z.enum`) and a type; #167 adds `TALK_EMOTES`, `TalkEmoteSchema` and `TalkEmoteId` in `talk.ts` (pinned equal to the Engine's type by `packages/engine/test/contracts-view-enums.test.ts`). `PlayerPublic.talk` is `TalkEmoteSchema.nullable()` in strict; in loose `en(TalkEmoteSchema).nullable().default(null)` parses any future string or null and reads a doc stored before rev 7 without the key as `null`; strict requires the key. `RoundDoc` gains no talk key.
- **Optional and nullable.** `ViewDoc.draft` and `ViewDoc.draftSeq` and `PlayerView.host` are omitted, not `undefined`; every "nothing here" field is `null`. `draft` is also nullable (LLD 2 4.1).
- **Numbers.** Counts, `version`, `viewsRev`, `generatedAt`, `resolved`, `score`, `votes`, `joinOrder` are nonnegative integers; `round.number`, `target`, `podium.round` and `RoundDoc.round` are positive; `podium.rank` is 1, 2 or 3; `myVotes` keys are decimal round numbers (`/^[1-9][0-9]*$/`) with `CardId` values. There are no length caps on view strings or arrays: the Engine owns semantic limits, and the size budget is the Projector's: `fanOut` enforces the 512 KiB hard cap (PJ14, built in 2.3) with the constants above.
- **Room code.** `roomCode` (`you` and host panel) uses `z.string().regex(ROOM_CODE_RE)`, the alphabet constant exported from `ids.ts` and shared with `RoomCodeSchema`, with no trim or uppercase transform: a view carries the canonical code, so lowercase and whitespace-padded codes are rejected in strict and loose.
- **Not enforced by the schema.** `ViewDoc.version == view.version`, and `enabled == false` iff `view == null`, are Projector and Store obligations (steps 2.3 and M3), not parse-time checks.


**Loose-schema rule (forward compatibility, LLD 7 open question 21).** The loose variant differs from the strict one in exactly two ways: objects accept unknown keys (`looseObject`), and every enum position (`phase`, `status`, `turn`, `profanity`, `pack`, departed `reason`, `pause.cause` (#129), `players[].talk` (#167), and any enum added later, through `en()`) is parsed as `z.string()`, so an additive enum member (for example a new `YouTurn`, pack id or talk id) reaches the client's default branch instead of failing the parse. The strict server schemas stay closed. The `audience` discriminator and the `schema` literal stay exact: the client checks the raw envelope `schema` before parsing and treats any loose parse failure as "Update needed" (LLD 7 section 4.1).

- Enumerations (`Phase`, `PlayerStatus`, `RoundPhase`, `YouTurn`, departed `reason`, `ERROR_CODES`, `TALK_EMOTES`) are declared here as `as const` tuples. The pack enum is `PackIdSchema`/`PackId` in `settings.ts` (5.12, #136); the talk enum is `TALK_EMOTES`/`TalkEmoteSchema`/`TalkEmoteId` in `talk.ts` (#167). The Engine keeps its own literal types, and they must equal the tuples (built in #27: `packages/engine/test/contracts-view-enums.test.ts`, an `Equal<>` type assertion plus exhaustive `Record<EnginePhase, true>` maps, LLD 2 11.6 `_d`; `ErrorCode` is imported, not duplicated); the Engine imports `ErrorCode` from here, so that one cannot drift.
- `project()` is declared to return the contracts `GameView` type, so a Projector field that is not in the schema is a compile error; the strict parse (PJ2) is the runtime half. The contracts tests also assert that `JSON.parse(JSON.stringify(game))` fails `GameViewSchema` (LLD 2 11.6).
- **Client rule for unknown enum values.** Every `switch` over a view enum (`turn`, `phase`, `status`) has a default branch that shows the "update needed" banner (2.6). Enum **additions** are therefore additive; removals and renames are breaking.

### 2.6 Versioning and compatibility

Client (Hosting) and server (Functions) deploy at different times: functions first, then Hosting (LLD 0 P16), preview channels run new web code against staging functions from `main` (LLD 0 conflict 1), and a phone can run a cached old bundle for days. Therefore the server is always the newer side in production, and the rules are:

| Mechanism | Rule |
|---|---|
| **`v` (request)** | Every callable request carries `v = CONTRACT_V` of the bundle that built it. `v < MIN_V` is answered with `HttpsError("failed-precondition", "CLIENT_OUTDATED", { reason: "CLIENT_OUTDATED", minV, sv })` **before** the body is parsed. `v` above the server's `CONTRACT_V` (preview or rollback skew) is served normally; unknown fields are stripped |
| **`sv` (response)** | Every body, success or rejection, carries `sv = CONTRACT_V` of the server. A client that sees `sv > its CONTRACT_V` shows a non-blocking "new version, reload" banner and asks the service worker to update (LLD 7) |
| **Hard block** | `CLIENT_OUTDATED`, or a `ViewDoc.schema` greater than the client's `VIEW_SCHEMA`, shows a full-screen "reload to continue" and stops issuing calls. The page reload picks up the new bundle (Hosting sends `no-cache` for `index.html` and `sw.js`, LLD 0 section 4) |
| **Additive-only within a `v`** | Allowed: new optional request fields; new response and view fields (clients parse leniently); new callables; new `ErrorCode`/enum values (clients default-branch). Forbidden without bumping `v`: removing or renaming a field, making an optional request field required, changing a type, narrowing an accepted value set, changing a field's meaning |
| **Breaking request/response change** | Bump `CONTRACT_V`. For one release the server accepts both (`MIN_V` stays at the old value, handlers branch on `input.v` through an adapter in `functions/src/api/compat/`). After the old client share is negligible, raise `MIN_V` (this is what turns old clients into `CLIENT_OUTDATED`) |
| **Breaking view change (`ViewDoc.schema`)** | A viewer has exactly one stored doc, so the server cannot serve two schemas at once. Sequence: (1) ship a web release that parses schema N and N+1; (2) after it is dominant, deploy the server writing N+1 and run `rebuildViews` (LLD 3 6.5, which also bumps `viewsRev`); (3) drop N support later. Old clients that still run see `schema` above theirs and show the hard block |
| **`PROJECTOR_REV`** | Content change within a schema (LLD 2 8.2), unrelated to compatibility; a golden change needs a bump and a new pin in `privacy-test/rev-pins.json`, enforced by `rev.test.ts` |

The compat gate in CI (section 10.4) enforces the additive rules mechanically from frozen JSON-Schema snapshots in `packages/contracts/compat/v{N}.json`. **As built (#44):** one file per wire version, named for `CONTRACT_V`; a bump must commit `compat/v{new}.json` (the gate fails naming `contracts:snapshot` when it is missing), and a file above `CONTRACT_V` also fails because a rollback needs its own bump and adapter, not a newer snapshot. `bun run contracts:snapshot` is the only writer and is byte-idempotent; `bun run test:compat` reads and compares, never writes. The compared bodies generate with zod 4.6.7's `z.toJSONSchema` pinned to draft 2020-12, `unrepresentable: "throw"`, `reused: "inline"`, input for requests and output for responses, so no `$ref`/`$defs` and no silent drop; the generated JSON is canonicalised (sorted keys) before writing. The snapshot is 141 KB at v1, not the draft's ~45 KB estimate, because `command`'s sixteen-arm envelope and the strict view arm dominate it. **As built (5.12, #136):** adding `pack` to `SettingsPatch`, `CreateGameRequest.settings` and the strict/loose view `PublicSettings` is additive, so `CONTRACT_V` stays 1 and `compat/v1.json` was regenerated in place (`bun run contracts:snapshot`, the only writer); `bun run test:compat` passes unchanged. **#129:** the live view's required `pause` (`{cause, needed} | null`, LLD 2 4.2) is one added response property, additive in the same way; `compat/v1.json` was regenerated in place and `CONTRACT_V` stays 1 (`players[].departure`, #126, was the same kind of change). **#167:** the `setTableTalk` request arm (with its strict `additionalProperties: false` payload on the new arm only), the `ALREADY_TALKED` response enum member and the added strict/loose view `players[].talk` property are additive within `CONTRACT_V` 1; `compat/v1.json` was regenerated in place with `bun run contracts:snapshot` and `bun run test:compat` passes unchanged (the strict payload stays the documented exception on the one new arm; no old arm narrows).

The committed file is the frozen baseline, so the comparison is **byte-identical**, not merely additive: a change that forgot `contracts:snapshot` is reported as stale (and the additive comparison then names exactly what changed), because a stale baseline would hide the next removal or retype behind the old file. `anyOf` and `oneOf` — zod emits `oneOf` for `z.discriminatedUnion`, and the snapshot has it at `command`'s request envelope and inside the `GameView` union — are the same kind of node, and the arm rule is **side-aware**: a request may gain an arm and every old arm must still fit some new one, while a response may not gain an arm (an old client's union cannot parse a new shape) and every new arm must fit some old one. A response array or record losing its `items`/`propertyNames` schema is a removal, not an addition. Any keyword the comparator does not implement (`allOf`, `not`, `prefixItems`, `if`, `patternProperties`, `$ref`, `$defs`, the tuple form of `items`) fails the gate naming the callable, side and path, so an ignored keyword cannot pass as compatible.

`ping` is deliberately outside the frozen client contract (`EXEMPT_CALLABLES` in `scripts/compat.ts`) and is therefore not in `compat/v1.json`; a change to its probe-only body is a server diagnostic change, not a client compatibility event. The response rule is enforced as written above — a response may gain a property even when the schema says `additionalProperties: false` — because the client is the side that parses. The web client must parse responses leniently (loose schema or strip), or an added response property becomes a `CONTRACT_V` bump instead of a free addition. As built (#47): `command` is parsed with `CommandResponseLooseSchema` (not part of `CALLABLES`, so the snapshot is unchanged); the other callables the client uses still parse strictly until the steps in LLD 7 section 5.1.

## 3. Callable reference

All callables: region `us-central1`, service account `fn-runtime` (both from `setGlobalOptions`, LLD 0), `enforceAppCheck: true`, wrapped by `defineCallable` (section 4), exported by name from `functions/src/index.ts` and listed in `functions/exports.json`. Principal kinds are LLD 4 section 2.2.

### 3.1 Behavior

| Callable | Purpose | Principals (`allow`) | Request (zod, section 3.3) | Success body | Rejection reasons in body | Idempotency | Rate buckets (section 7.3) |
|---|---|---|---|---|---|---|---|
| `command` | Every in-game command (2.4) | seat, host, spectator (`castVote` only) | `CommandEnvelope` | `{ok:true, version, view, draftSeq?, replay}` | all `ErrorCode` except none excluded; `RATE_LIMITED` | ledger `(uid, idempotencyKey)` per game, LLD 3 5.4; required | `cmd_uid`; `draft_uid` for `saveDraft`; `vote_uid` for spectator `castVote` |
| `createGame` | Create a game, allocate room code, host seat | host | `{v, idempotencyKey, hostName, settings?}` | `{ok:true, gameId, roomCode, inviteUrl, replay}` | `CONTENT_REJECTED`, `INVALID_ARGUMENT`, `RATE_LIMITED` | ledger `hosts/{uid}/idem`; replay returns same ids | `create_uid`, `create_ip` |
| `deleteGame` | Phase 0 of S5, cascade follows | host | `{v, gameId, idempotencyKey}` | `{ok:true, deleting:true}` (no `replay`) | `NOT_AUTHORIZED`, `NOT_FOUND` (already deleting or absent: client treats as success), `RATE_LIMITED` | none in the body: a replay of `deleteGame` returns `NOT_FOUND`, never `replay:true`; the client helper maps it to success | `delete_uid` |
| `joinGame` | Join by code or invite; mint seat | guest, spectator, host, seat | LLD 4 4.1 (`target`, `displayName`, `idempotencyKey`) | `{ok:true, gameId, playerId, customToken, rejoinUrl, version, replay}` | `NOT_FOUND`, `NAME_TAKEN`, `ROOM_FULL`, `CONTENT_REJECTED`, `WRONG_PHASE`, `RATE_LIMITED` | `joinIdem/{sha256(idempotencyKey)}` checked before the code is resolved, so a same-key retry recovers the seat after the code expired; replay returns credentials only while `seats/{playerId}.firstSignInAt` is literally null, else `NOT_FOUND`; a code-target retry whose still-live code names another game is `NOT_FOUND` (a code that no longer resolves still replays) (LLD 4 4.2, 6.3 below) | by code: `code_ip`, `join_ip`, `join_game_code`; by id: `invite_ip`, `join_ip`, `join_game_invite` |
| `lobbyInfo` | Pre-join peek, never returns `gameId` | guest, spectator, host, seat | `{v, target:{code}\|{gameId}}` | `{ok:true, joinable:false}` or `{ok:true, joinable:true, playerCount}` | `RATE_LIMITED`; `NOT_FOUND` (the `CODE_LOOKUP_ENABLED` kill switch) | read-only | by code: `code_ip`, `code_code`; by id: `invite_ip` |
| `rejoin` | New-device seat recovery | guest, spectator, host, seat | `{v, gameId, secret}`, both permissive (3.3): a malformed value is `NOT_FOUND`, never `invalid-argument` | `{ok:true, playerId, customToken}` | `NOT_FOUND` (uniform), `RATE_LIMITED` | none (token mint only) | `rejoin_fail_ip`, `rejoin_fail_game` (failure-counted) |
| `spectate` | Is the spectator doc available; spectator voting? | spectator, host, seat | `{v, gameId}` | `{ok:true, available, vote}` | `RATE_LIMITED` | read-only | `spectate_ip` |
| `registerPush` | Store an FCM token for a seat or host | seat, host | `{v, gameId, fcmToken, deviceId?}` (constraints in 3.3) | `{ok:true}` | `NOT_AUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED` | natural upsert on `pushSubs/{uid}_{gameId}` | `push_uid` |
| `unregisterPush` | Remove it | seat, host | `{v, gameId, fcmToken}` | `{ok:true}` | as above | natural | `push_uid` |
| `reissueRejoinLink` | Rotate a player's link | host | `{v, gameId, playerId}` | `{ok:true, rejoinUrl}` | `NOT_AUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED` | **not idempotent by design** (LLD 4 6.1) | `reissue_uid` |
| `signOutEverywhere` | Revoke the host's refresh tokens | host | `{v}` | `{ok:true}` | `RATE_LIMITED` | naturally idempotent | `signout_uid` |
| `listGamesByHost` | Host's game list (LLD 3 open question 4) | host | `{v, limit?<=50, after?}` | `{ok:true, games:[{gameId, roomCode\|null, phase, playerCount (seated), createdAt}], next}` | `RATE_LIMITED` | read-only | `list_uid` |
| `hostProfile` | Post-sign-in bootstrap: `ensureHostProfile`, returns `{hostId, createdAt}`; no email | host | `{v}` | `{ok:true, hostId, createdAt}` | `RATE_LIMITED` | idempotent upsert | `profile_uid` |
| `beforeEmailSent` (blocking function, not a callable) | Per-IP cap on host sign-in emails; the per-email cap is not enforceable on the pinned SDK | n/a (Identity Platform) | provider event (`ipAddress`, no recipient) | allow or throw | n/a | n/a | `email_ip` (8.1) |

**As built (#41, #42).** The four host callables exist in `functions/exports.json`, `REGISTRY` and the built bundle; with #42's `joinGame` and `lobbyInfo`, the deployed callable subset is exactly `{command, createGame, hostProfile, joinGame, listGamesByHost, lobbyInfo, ping, signOutEverywhere}`; `beforeEmailSent` is a non-callable export in `exports.json`. `createGame` calls `ensureHostProfile` then the Store's `createGame` (same-key replay returns the same ids, `replay:true`); `listGamesByHost` calls it then the registry `gamesByHost` query; `hostProfile` returns the profile; `signOutEverywhere` calls `revokeRefreshTokens` on the caller. Every host spec's `allow` is exactly `["host"]`, and its handler refuses a non-host principal defensively (a body `NOT_AUTHORIZED`, never a crash).

**As built (#43).** The four new rows exist and are exported: `rejoin` (`guest`, `spectator`, `host`, `seat`; `{v, gameId, secret}` → `{ok:true, playerId, customToken}`, no `gameIdOf`, `rejoin_fail_ip` + `rejoin_fail_game`), `spectate` (`spectator`, `host`, `seat`; `{v, gameId}` → `{ok:true, available, vote}`, no `gameIdOf`, `spectate_ip`), `reissueRejoinLink` (`host`; `{v, gameId, playerId}` → `{ok:true, rejoinUrl}`, not idempotent, `reissue_uid`) and `deleteGame` (`host`; `{v, gameId, idempotencyKey}` → `{ok:true, deleting:true}`, no `replay` field, `delete_uid`). The deployed callable subset is exactly `{command, createGame, deleteGame, hostProfile, joinGame, listGamesByHost, lobbyInfo, ping, reissueRejoinLink, rejoin, signOutEverywhere, spectate}`; `beforeEmailSent`, `identityOutbox` and `deletionRunner` are the only non-callable exports, for 15 names in `exports.json`.

**As built (#40).** `command` exists in `functions/exports.json`, `REGISTRY` and the built bundle. (The callable subset was exactly `{command, ping}` before #41.) The handler refuses a spectator's non-`castVote` command with `NOT_AUTHORIZED` (`version: 0`) before the Engine runs, while a spectator's `castVote` reaches the Engine and returns its answer — today `INVALID_ARGUMENT` at guard 0, unchanged by the API, until M8 registers the vote command. An accepted body is `{ok:true, version, view, draftSeq?, replay}` (strict, the caller's own view); every Engine rejection is the strict `Rejection` body with the decision version. A ledger replay whose stored fingerprint differs from the command is `invalid-argument`/`INVALID_REQUEST`, never another command's result.

Every row's rejection set also contains `NOT_AUTHORIZED` (principal not in `allow`, or revoked seat). `INVALID_ARGUMENT` in a body means the **Engine** rejected a value that passed the shape check (range, count); a malformed shape is an `HttpsError("invalid-argument")` (section 5).

**Built-in pack (as built, 5.12, #136).** The pack is a settings field, not a callable: `createGame`'s `settings` accepts `pack: "family" | "adult"` and defaults it to `"family"`; `updateSettings.patch` accepts it in LOBBY only, and after LOBBY any non-`profanity` key (the pack included) is `WRONG_PHASE`. It is frozen when play starts. The server does not pair `adult` with `profanity: "off"`: the filter gates which packs are offered in the UI (5.13), it does not filter pack cards or reject the combination server-side. The view's `settings` carries `pack` so the lobby can show it. This is an additive optional request field and a new required strict view field; the compat gate (section 2.6) passes with `CONTRACT_V` 1, and the view payload change bumped `PROJECTOR_REV` to 2 and regenerated the 43 view goldens. `importDeck` and the deck callables stay reserved and unexposed. The create-only picker, its offer gating and the red-only writing screen are built in 5.13 (#137); the lobby and console show the pack read-only.

**Reserved, not deployed in v1** (listed here only: no `RESERVED_CALLABLES` constant or guard test is built yet, and none of these is in `CALLABLES` or `exports.json`): `saveDeck {v, gameId, name}`, `listDecks {v}`, `deleteDeck {v, deckId}`, `importDeck {v, gameId, deckId, idempotencyKey}` (the latter builds the Engine's `importDeck` command server-side from `hosts/{uid}/decks`, LLD 1 section 13; it is never accepted by `command`). All host principal. The built-in packs do not change this list: they are in-repo content behind the Engine's `getPack`, not library entries (LLD 1 section 13).

### 3.2 Runtime settings

| Callable | memory / cpu | `timeoutSeconds` | `minInstances` | `maxInstances` | `concurrency` | Secrets bound |
|---|---|---|---|---|---|---|
| `command` | 512MiB / 1 | 30 | param `COMMAND_MIN_INSTANCES` (staging 0, prod 1) | 20 | 40 | `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT` |
| `createGame` | 256MiB / 1 | 20 | 0 | 5 | 20 | rate salt, log salt |
| `deleteGame` | 256MiB / 1 | 30 | 0 | 5 | 20 | rate salt, log salt |
| `joinGame` | 256MiB / 1 | 20 | 0 | 10 | 40 | `SEAT_DERIVATION_KEY`, rate salt, log salt |
| `lobbyInfo`, `spectate` | 256MiB / 1 | 10 | 0 | 10 | 80 | rate salt, log salt |
| `rejoin` | 256MiB / 1 | 15 | 0 | 10 | 40 | rate salt, log salt |
| `registerPush`, `unregisterPush` | 256MiB / 1 | 10 | 0 | 5 | 80 | rate salt, log salt |
| `reissueRejoinLink`, `signOutEverywhere`, `listGamesByHost`, `hostProfile` | 256MiB / 1 | 10 (reissue 20) | 0 | 3 | 20 | rate salt, log salt |

Rationale: the work is I/O bound and `decide` plus fan-out is a few milliseconds (LLD 2 section 10), so one vCPU with concurrency 40 to 80 per instance keeps instance count low (`concurrency > 1` requires cpu >= 1 on gen2). `command` gets 512MiB because it holds the whole bundle (Engine, wordlist, fan-out) and up to 40 concurrent `GameDoc`s. `timeoutSeconds: 30` bounds the Store's 8-attempt retry loop (LLD 3 5.2); a timeout leaves "maybe committed", which the same-key retry resolves. Only `command` is kept warm in prod: the first tap after idle is the one players feel (tech-stack section 10); a cold `lobbyInfo` costs one extra second at join, accepted. `maxInstances` caps the cost of any abuse that passes the limiter. Whether `cpu: 1` is accepted at 256MiB is verified at the first deploy (conflict 14). Built in #39 and amended by #40: `RT.command` is now the deploy shape of the row above (512MiB / cpu 1 / 30 s / `COMMAND_MIN_INSTANCES` / 20 / 40) and binds both salts (`RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT`); `ping` and the emulator-only `gate` probe moved to `RT.probe` (256MiB / cpu 1 / 10 s / 0 / 3 / 20, no secrets), because neither has a bucket and a probe must not need a limiter secret. Every deployed callable's registry entry and built `__endpoint` name the shape and its bindings (unit tests); step 4 reads the salts at call time only, never at import. An unbound salt is a deploy bug: the limiter fails closed rather than write an unsalted counter (§7.1). The deployed shape — including `ping`'s new probe shape — is proven at the next deploy, not by the emulator. **#43** adds `RT.rejoin` (256MiB / cpu 1 / 15 s / 0 / 10 / 40, both salts), `RT.spectate` (the lobby row: 10 s / 10 / 80), `RT.reissue` (256MiB / cpu 1 / 20 s / 0 / 3 / 20) and `RT.delete` (256MiB / cpu 1 / 30 s / 0 / 5 / 20). The two triggers pin their own options: `identityOutbox` is `us-central1`, `fn-runtime`, `retry: true`, 60 s; `deletionRunner` is the same service account and region with `retry: true` and the 540 s cascade budget. **#41** adds `RT.host` (256MiB / cpu 1 / 10 s / 0 / 3 / 20, both salts) for `createGame`, `hostProfile`, `listGamesByHost` and `signOutEverywhere`, and exports `beforeEmailSent` in `us-central1` as `fn-runtime` with the same memory/cpu/concurrency limits, a 5 s timeout (the blocking-function cap is 7 s) and both salts. The registry and `__endpoint` tests pin the host shapes and bindings; the guard's `__endpoint` test pins its region, service account, 5 s timeout, memory/cpu/concurrency/maxInstances and both salts.

### 3.3 Schemas for the non-command callables (`callables.ts`)

```ts
const V = { v: z.number().int().min(1) };
export const JoinRequestSchema = z.object({ ...V, target: z.union([z.object({ code: z.string().max(WIRE_TEXT_MAX) }), z.object({ gameId: GameIdSchema })]),
  displayName: z.string().max(WIRE_TEXT_MAX), idempotencyKey: IdempotencyKeySchema });
export const JoinResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), gameId: GameIdSchema, playerId: PlayerIdSchema, customToken: z.string(), rejoinUrl: z.string(),
                   version: Int, replay: z.boolean(), sv: Int }),
  RejectionSchema]);
export const LobbyRequestSchema = z.object({ ...V, target: z.union([z.object({ code: z.string().max(WIRE_TEXT_MAX) }), z.object({ gameId: GameIdSchema })]) });
export const LobbyResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), joinable: z.literal(false), sv: Int }),
  z.strictObject({ ok: z.literal(true), joinable: z.literal(true), playerCount: Int, sv: Int }),   // never a gameId (ID14)
  RejectionSchema]);
// rejoin: deliberately permissive so a malformed secret or gameId is indistinguishable from a wrong one (LLD 4). Any value, including a
// missing one, parses (`.catch("")`); the handler checks the GameId/secret shape itself and answers the uniform NOT_FOUND (version 0),
// counting a failure in rejoin_fail_ip/rejoin_fail_game like any bad secret. Only `v` is still gated (CLIENT_OUTDATED).
export const RejoinRequestSchema = z.object({ ...V, gameId: z.string().max(WIRE_TEXT_MAX).catch(""), secret: z.string().max(WIRE_TEXT_MAX).catch("") });
export const CommandResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), version: Int, view: GameViewSchema, draftSeq: Int.optional(), replay: z.boolean(), sv: Int }),
  RejectionSchema]);
// ...one Request/Response pair per row of 3.1, same pattern; all response arms are strictObject and end with RejectionSchema.
export const CALLABLES = { command: { req: CommandEnvelopeSchema, res: CommandResponseSchema }, joinGame: {...}, /* ... */ } as const;
```

```ts
// registerPush / unregisterPush constraints, copied from LLD 6 section 2.2 (deviceId is a Firestore map key)
const DeviceId = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
const FcmToken = z.string().regex(/^[A-Za-z0-9_:\-]{50,4096}$/);
export const RegisterPushRequestSchema = z.object({ ...V, gameId: GameIdSchema, fcmToken: FcmToken, deviceId: DeviceId.optional() });  // omitted: server derives t_ + 20 chars of base64url(sha256(token))
export const UnregisterPushRequestSchema = z.object({ ...V, gameId: GameIdSchema, fcmToken: FcmToken });
```

A violation is a shape failure (`invalid-argument`). Both responses stay `{ok:true, sv}`; `NOT_AUTHORIZED` covers unseated principals, including a host who left their seat (LLD 6 conflict 5). The U1 notification changes (WritingStarted, JudgeChanged, unpause) are server-side `NOTIFY_EVENTS` only; no callable, schema or code changes.

The typed client helper in `apps/web` is generated from `CALLABLES`: `call<K extends keyof typeof CALLABLES>(name, req: In<K>): Promise<Out<K>>`, so a callable's request and response types exist in exactly one place.

**As built (#40).** `packages/contracts/src/callables.ts` exists with `CommandResponseSchema` (the strict success arm above plus `RejectionSchema`) and initially a one-row `CALLABLES` (`command`). The remaining ten rows landed in #41 (host), #42 (`joinGame`, `lobbyInfo`) and #43 (identity), so `CALLABLES` now has all eleven v1 rows; the typed client helper is #45, and the compat snapshot of every pair is #44 (`compat/v1.json`).

**As built (#41).** `packages/contracts/src/host.ts` adds `CreateGameRequest/Response`, `HostProfileRequest/Response`, `ListGamesByHostRequest/Response` and `SignOutEverywhereRequest/Response`, all in `CALLABLES`. Every success arm is a strictObject with `sv`; no request carries an authority field (a body `hostId`/`uid` is stripped). `createGame` is `{v, idempotencyKey, hostName, settings?}` → `{ok:true, gameId, roomCode, inviteUrl, replay, sv}`. `listGamesByHost` is `{v, limit? (1..50), after?: {createdAt, gameId}}` → `{ok:true, games: [{gameId, roomCode|null, phase, playerCount, createdAt}], next: {createdAt, gameId}|null, sv}`; `next` is the last raw document read, so a filtered `store.deleting` row still advances the cursor. The explicit `__name__ DESC` tiebreaker the two-value cursor needs is the direction the committed `hostId ASC, createdAt DESC` index already implies; no new index. `playerCount` is the seated count (writing, ready or active), the same meaning as `lobbyInfo`'s. `hostProfile` is `{v}` → `{ok:true, hostId, createdAt, sv}`; `signOutEverywhere` is `{v}` → `{ok:true, sv}`.

**As built (5.12, #136).** `createGame`'s `settings` is `SettingsPatchSchema`, so it now carries `pack`; the request object stays non-strict (unknown envelope keys are stripped), and an out-of-enum `pack` is a shape failure (`invalid-argument`) before the handler. The handler passes the parsed settings to the Store unchanged; no new callable, and the aggregate stores the choice in `settings.pack`.

**As built (#43).** `packages/contracts/src/identity.ts` adds `RejoinRequest/Response`, `SpectateRequest/Response` and `ReissueRejoinLinkRequest/Response`; `packages/contracts/src/host.ts` adds `DeleteGameRequest/Response` (the host pair lives with the other host pairs). The rejoin request is `{v, gameId: string.max(WIRE_TEXT_MAX).catch(""), secret: same}` so any value or a missing one parses and the handler answers the uniform `NOT_FOUND`; a non-object body can only be `CLIENT_OUTDATED` at the gate. All four success arms are strict objects ending in `sv`; the `deleteGame` arm has no `replay`. `CALLABLES` has eleven rows.

**As built (#42).** `packages/contracts/src/identity.ts` adds `JoinRequest/Response` and `LobbyRequest/Response`, all in `CALLABLES`. `joinGame` is `{v, target:{code|gameId}, displayName, idempotencyKey}` → `{ok:true, gameId, playerId, customToken, rejoinUrl, version, replay, sv}`; `lobbyInfo` is `{v, target}` → `{ok:true, joinable:false, sv}` or `{ok:true, joinable:true, playerCount, sv}`. The code input is a permissive string (a value that is not a room code is a miss in the handler, not `invalid-argument`); a target with both keys or neither is still a shape failure. Neither success arm carries a `gameId` for `lobbyInfo`, and the join's `rejoinUrl` is the only place the secret appears. The wrapper's strict output parse and `sv` are unchanged.

## 4. Request pipeline and `defineCallable`

### 4.1 Order

| # | Step | Where | On failure |
|---|---|---|---|
| 1 | **App Check** | framework (`enforceAppCheck: true`, tokens verified, not consumed) | framework `HttpsError("unauthenticated")` before our code runs; never logged by us (appears in Cloud Run request logs, status 401) |
| 2 | **Auth presence** | wrapper | no `request.auth` and `guest` not in `allow`: `HttpsError("unauthenticated")` |
| 3 | **Version gate, parse, validate** | wrapper: `{v}` pre-parse, then `spec.input.safeParse` | `CLIENT_OUTDATED` or `invalid-argument` (fixed messages, input never echoed) |
| 4 | **Rate limit** | `limits.consume(specs)` using `req.auth?.uid`, provider kind, `ipHash`, parsed input | `RATE_LIMITED` body |
| 5 | **Principal resolve** | `principalOf(req.auth)` (pure), `allow` check, then `assertSeatLive` for seats when `gameIdOf` is declared (refuses when the token's `ep` claim differs from `seats/{uid}.epoch` or `authTime <= notBefore`, LLD 4) | `NOT_AUTHORIZED` body |
| 6 | **Handler** | spec-specific; calls `runCommand` and friends | `Rejection` becomes a body; failures throw |
| 7 | **Response mapping** | wrapper: strict `output.parse`, `detail` allowlist, add `sv`, log | see section 5 |

Built in #39: step 4 is the limiter of §7. It normalizes the client IP from the request (`X-Forwarded-For`, last entry, `TRUSTED_HOPS`), gives the builder `ctx.ipHash` (a 32-hex salted hash, never the address) and consumes the declared buckets in one transaction before any principal exists; those counters are the only Firestore work before the limiter, and a call with no bucket or an unresolved IP on every IP-keyed row writes nothing. Why this order: the limiter (4) runs before any Firestore read other than its own and before any lookup that distinguishes cases (ID11); the seat freshness read (5) is the first read that depends on a *claimed* identity, so it comes after a flood has been throttled by IP or uid; shape validation (3) precedes everything stateful so garbage costs no I/O. The pure part of principal classification could run earlier, but classification is cheap, `allow` needs the parsed `gameId` for seats, and keeping steps 4 and 5 ordered matches LLD 4 section 2.2.

### 4.2 Wrapper shape (`functions/src/api/callable.ts`)

The wrapper is `defineCallable`, in this file; `callable` is a deprecated alias exported from the same file (conflict 1, resolved: LLD 0 aligns its lint exception, file tree and P12 to `functions/src/api/callable.ts` and lists the options below: `allow`, `limits`, `gameIdOf`, strict output, `sv`). It is the only module that imports `onCall`.

**Status (landed in #12, corrected by #15, completed in #38, extended in #40).** All seven steps run, in order: (2) auth presence; (3) the version gate, then `input.safeParse`, whose stripped output the handler receives (unknown fields never reach a handler: API9's skew tolerance); (4) the spec's `limits(...)` builder and `consume`; (5) `principalOf`, the `allow` check, then the real seat guard when the spec declares `gameIdOf`; (6) the handler; (7) the strict `output` parse with `sv: CONTRACT_V` added, the `DETAIL_BY_CODE` allowlist for a rejection's `detail`, and the `api.done` line (`principalKind`, `clientV` once past the gate, `reason`, `latencyMs`, and `replay:true` when the returned body has `replay:true`). A rejection is a body (`RejectionError`, `reject()` in `api/reject.ts`; the `version` the handler decided against, `0` when it read no state; `sv`; `retryAfterMs` on `RATE_LIMITED` only — any other reason drops it); a failure is the section 5.1 `HttpsError` (the `StoreError` table lives in the wrapper) and never a body. A handler may also *return* a rejection body instead of throwing it (§6.1's `command` does): the wrapper logs it `rejected` with its `reason`, never `ok`. There is one `api.done` line per call: the parse guard and the output guard write it themselves and mark the thrown `HttpsError`, so `fail` does not log it a second time. A reason outside the contracts' closed `ErrorCode` set is a handler bug and takes the `internal` failure path, never a `NOT_AUTHORIZED` body. A handler-built `HttpsError` keeps its code; its message is replaced unless it is one of §5.1's fixed messages, and its `details` are dropped except the gate's `{reason, minV, sv}` (the emulator-only store harness opts out, `passthroughErrors`, so its `kind`/`stage`/`point` reach its own suites; it never deploys). The shape-failure log reason is `INVALID_REQUEST:<zod paths>` (paths only, no values); a handler's `invalidRequest()` is the fixed `invalid-argument` message and is logged once at `reason:"INVALID_REQUEST"` (built in #40). A duplicate `name` throws; the registry entry keeps the spec's `allow`, `input`, `output`, `limits`, `runtime`, `gameIdOf` and `seatGuard`. Region, `serviceAccount: "fn-runtime@{{ params.PROJECT_ID }}.iam.gserviceaccount.com"` (resolved by the CLI; #87), `enforceAppCheck: true`, `consumeAppCheckToken: false`, the spec's runtime shape and `secrets` are the `onCall` options. Since #40 `RT.command` is the §3.2 deploy shape (512MiB / 30 s / 20 / 40) and carries `[RATE_LIMIT_HASH_SALT, LOG_HASH_SALT]`; `ping` and the emulator `gate` use `RT.probe`, which binds no secret.

As built in `functions/src/api/`: `reject.ts` (`RejectionError`, `reject()`), `hash.ts` (`keyHash`, `logHash`), `fingerprint.ts` (`fingerprint`, `canonicalJson`; #40), `ip.ts` (`clientIp`, `normalizeIp`, the `TRUSTED_HOPS` param), `limits.ts` (the step-4 limiter of §7.1 to §7.4: `step`, `consume`, the handle, the bucket table, the salts), `seatGuard.ts` (`SeatGuard`, the real `liveSeats`/`defaultSeatGuard` — the refusal half of LLD 4 §2.2 — and `rejectingGuards`), `principal.ts` (`Principal`, thin `principalOf`), `callable.ts` (the wrapper, `REGISTRY`, `invalidRequest()`). `command` is built in `functions/src/command.ts` (the handler seam, `commandLimits`, the `command` spec); `ping` in `functions/src/index.ts`; their schemas are `CommandEnvelopeSchema`/`CommandResponseSchema` and `PingRequestSchema`/`PingResponseSchema` in `packages/contracts` (strict responses; unknown request fields stripped). The emulator-only `gate` probe lives in `functions/src/gate.ts` and is listed in `exports.emulator.json` (`undefined` outside the emulator); its request is a plain `z.object` (unknown keys stripped before the handler, which reads the parsed `input` only), and it now carries `RT.probe`; its spec object is exported so the registry test can assert that without the emulator gate being open. The emulator half of V3 runs against it because it is the only emulator-only callable with a `v`; #40's `command` carries the game scope.

Deviations from the sketch below, as built: the spec's `deps` is the Store's `Deps` (`{clock,newSeed,mintId}`) rather than `{clock,newSeed,mintId,faults?}`, because no `faults` plumbing is in scope for #38; the seat guard is the real `defaultSeatGuard` (`functions/src/api/seatGuard.ts`), the refusal half of LLD 4 §2.2 — cross-game, missing doc, `revokedAt`, uid mismatch, `ep !== epoch`, `authTime <= notBefore` — and (since #42) stamps `firstSignInAt` when it is literally null; the join/replay callables and the mint landed in 4.5, while reissue and revocation remain 4.6; since #39 step 4 is real: the builder receives `ipHash`, not the raw address, derived from the last `X-Forwarded-For` entry with `TRUSTED_HOPS` through a lazy getter (a callable with no IP bucket, `ping`, reads no salt), `consume` takes its clock, salt and lazy log hashes from `LimiterDeps`, production supplies them from both secrets at call time, and an empty `RATE_LIMIT_HASH_SALT` fails closed as `internal` with an `api.error` line while a missing `LOG_HASH_SALT` only drops the denial line's hashes; the seat guard's signature is LLD 4 §2.2's `assertSeatLive(db, p, gameId, now)` and the wrapper passes its clock, so #42 does not edit the frozen type or the call site; the handler's return type is the distributive `HandlerBody<O>` (the output minus `sv`, arm by arm), so a union output keeps both arms' fields and a handler-only field is a compile error; `principalOf` (`api/principal.ts`) is pinned as built by #41's ID1 table: guest, seat (a `custom` token whose uid matches the seat pattern and whose `ep` is a non-negative safe integer), spectator (`anonymous`) and host (a verified email on any provider other than anonymous or custom), with no I/O; the seat half (join/replay and the first-sign-in stamp) landed in 4.5; reissue and revocation remain 4.6. `req.auth` is typed non-optional in the handler context because `ttl`-free `CallableRequest` (the `CallableRequest` of `firebase-functions/v2/https`) carries it. The unit half of the gate and pipeline proofs runs through the built function's `run` (the wrapped handler); the framework's App Check check runs before it and is proven over HTTP by the emulator `gate` probe (`functions/test-integration/gate.test.ts`) and, since #40, by every row of the `command` HTTP suite.

```ts
export type PrincipalKind = Principal["kind"];

export interface CallableSpec<I extends { v: number }, O extends { ok: boolean }> {
  name: string;
  input: z.ZodType<I>;
  output: z.ZodType<O | Rejection>;                     // strict; every arm of the union is a strictObject
  allow: readonly PrincipalKind[];                      // explicit, no default (API1); "guest" only for the pre-membership callables
  gameIdOf?: (i: I) => GameId;                          // present => seats are checked with assertSeatLive against this game
  limits: (c: LimitCtx<I>) => LimitSpec[];              // evaluated at step 4: needs no principal, only uid, provider kind, ipHash, input
  runtime: { memory: "256MiB" | "512MiB"; cpu: 1; timeoutSeconds: number; minInstances?: number | Param<number>; maxInstances: number;
             concurrency: number; secrets?: SecretParam[] };
  handler: (c: { input: I; principal: Principal; deps: Deps; limits: LimitHandle; req: CallableRequest }) => Promise<HandlerBody<O>>;  // Omit<O,"sv">, arm by arm for a union
  // handlers return a body or throw RejectionError (typed domain result) / StoreError / anything else (failure)
}

export function defineCallable<I extends { v: number }, O extends { ok: boolean }>(s: CallableSpec<I, O>) {
  REGISTRY.set(s.name, s);                              // exports.json check and API1 tests read this
  return onCall({ region: REGION, serviceAccount: FN_RUNTIME, enforceAppCheck: true, consumeAppCheckToken: false,
                  secrets: s.runtime.secrets, ...s.runtime }, async (req) => {
    const t0 = Date.now(); const ctx: LogCtx = { callable: s.name, principalKind: "none" };
    try {
      if (!req.auth && !s.allow.includes("guest")) throw new HttpsError("unauthenticated", "Sign in required.");        // 2
      const v = gateVersion(req.data);                                            // 3: throws CLIENT_OUTDATED
      const parsed = s.input.safeParse(req.data);
      if (!parsed.success) throw invalidArgument();                               // fixed message; issues logged by path only, never values
      const input = parsed.data; ctx.clientV = v;
      const handle = await limits.consume(db, s.limits(limitCtx(req, input)));    // 4: throws RejectionError("RATE_LIMITED", {retryAfterMs})
      const principal = principalOf(req.auth);                                    // 5
      ctx.principalKind = principal.kind;
      if (!s.allow.includes(principal.kind)) throw reject("NOT_AUTHORIZED");
      if (principal.kind === "seat" && s.gameIdOf) await assertSeatLive(db, principal, s.gameIdOf(input));
      const out = await s.handler({ input, principal, deps, limits: handle, req }); // 6
      return finish(s, { ...out, sv: CONTRACT_V }, ctx, t0);                      // 7
    } catch (e) { return fail(s, e, ctx, t0); }
  });
}
```

`finish` strict-parses the body with `s.output` (API8: a field the schema does not name never leaves, and a view that does not parse is an `internal` failure), applies `DETAIL_BY_CODE` to any rejection, logs `api.done`, and returns. `fail` is the mapper of section 5. Handlers never build `HttpsError`s themselves, never read `req.data` (they get `input`), and never log request or response bodies (lint: no `console.*`, and `log.ts` accepts no free-form object, LLD 0 section 9).

`deps` is `{ clock, newSeed, mintId, faults? }` (LLD 3 5.1). `limits` exposes `refund(bucket)` and `fail(bucket)` for the hit-refund and failure-counted buckets (section 7).

## 5. Error mapping and non-leakage

### 5.1 Mapping table

| Condition | Wire result | Class (logs) | Client action |
|---|---|---|---|
| `Rejection` from `decide` (any `ErrorCode`) | body `{ok:false, reason, version, detail?, sv}`, HTTP success | `rejected` | Render copy per code; never auto-retry (`STALE`: re-read, let the user decide again) |
| `RejectionError("NOT_AUTHORIZED")` from `principalOf`, `allow`, `assertSeatLive` | body, `version: 0` | `rejected` | Revoked seat: show "ask the host" (LLD 7); else sign-in prompt |
| `RATE_LIMITED` | body, `version: 0`, `retryAfterMs` | `rejected`, plus `rate.limited` | Show wait time; no automatic retry before `retryAfterMs` |
| no auth where required, App Check missing | `HttpsError("unauthenticated")` | `rejected` (gate) | Re-init App Check/sign in once, then stop |
| shape invalid, unknown `type`, key reuse with different payload | `HttpsError("invalid-argument", "INVALID_REQUEST")` | `rejected` (reason `INVALID_REQUEST`, log-only) | Client bug: do not retry; alert on rate (section 9) |
| `v < MIN_V` | `HttpsError("failed-precondition", "CLIENT_OUTDATED", {reason, minV, sv})` | `rejected` (gate) | Hard reload screen |
| `StoreError("CONTENTION")` | `HttpsError("aborted")` | `error` (WARNING, no Error Reporting group) | Retry same key with backoff (6.5) |
| `StoreError("UNAVAILABLE")`, function deadline | `HttpsError("unavailable")` / SDK `deadline-exceeded` | `error` (WARNING) | Retry same key; commit may have happened |
| `StoreError("INVARIANT")`, `EngineInvariantError`, output schema failure, any unknown throw | `HttpsError("internal", "Something went wrong.")` | `error` (`Error` object, Error Reporting) | One retry with the same key, then show an error |
| `AGGREGATE_TOO_LARGE`, `TOO_MANY_WRITES`, `ROOM_CODES_EXHAUSTED` | `HttpsError("resource-exhausted", "LIMIT_REACHED")` | `error` (`Error` object) | Show "this game has reached its limit"; no retry |

Rejections are **never** `HttpsError`s and failures are **never** bodies with a `reason` from the HLD taxonomy (LLD 3 5.8, API11). An `ErrorCode` also has a conventional gRPC analogue for dashboards only (`NOT_AUTHORIZED` permission-denied, `NOT_FOUND` not-found, `RATE_LIMITED` resource-exhausted, `INVALID_ARGUMENT` invalid-argument, the rest failed-precondition); it appears in logs as `reason`, never on the wire.

**As built (#40): key reuse.** The `command` handler detects a same-key reuse by the ledger: `runCommand` returns an accepted replay carrying the stored `meta.fp`, and a differing fingerprint makes the handler raise `invalidRequest()` — `HttpsError("invalid-argument", "INVALID_REQUEST")` with no details, logged as one `api.done` with `outcome:"rejected"` and `reason:"INVALID_REQUEST"` (not the parse-failure `INVALID_REQUEST:<paths>` form). The first command's effect is unchanged, and the client sees a fixed message with no payload, id or key.

### 5.2 Never leaking hidden state (HLD 4.3, R1)

1. **The Engine's guard order is the first defense** (LLD 1 5.3): a non-member learns only `NOT_AUTHORIZED`; `pickWinner` with an unknown `submissionId` and with an id from another round both return `NOT_FOUND` with no `detail`; `confirmSubmission` for a card the caller does not hold returns `NOT_IN_HAND` whether or not the card exists elsewhere. The API adds nothing to these answers and must not differentiate them.
2. **Constant shape.** Every body is a strict object from a fixed set of schemas. `detail` is a member of `DETAIL_BY_CODE[reason]` or absent; the wrapper drops any other value (and logs `api.detail.stripped`, a bug signal). `detail` never contains ids, counts, card text or names. `HttpsError` messages come from a fixed table (above); `details` carry only `{reason, minV, sv}` or `{retryAfterMs}`.
3. **Equal cost, equal time.** Rejections that differ only in hidden state (unknown vs other-round `submissionId`) take the same path: `decide` is pure and reads no extra documents, and `runCommand` reads the same two documents in both cases (LLD 3 5.3). The test in 10.2 compares full responses byte for byte; timing is not a control (per-IP limits and friend-group scale make timing channels uninteresting).
4. **No echo.** Neither the wrapper nor handlers put request values into an error, a log line or a response. The zod `issues` are logged as paths only.
5. **Game existence.** A spectator or non-seat calling `command` for an unknown `gameId` gets `NOT_FOUND`; for a real game they get `NOT_AUTHORIZED` unless the command is `castVote`. Ids are 119-bit unguessable, so this is accepted (conflict 12). A seat bound to another game gets `NOT_AUTHORIZED` before any read of that game (ID2).

## 6. The `command` handler

### 6.1 Flow

```ts
export const command = defineCallable({
  name: "command", input: CommandEnvelopeSchema, output: CommandResponseSchema, allow: ["seat", "host", "spectator"],
  gameIdOf: (i) => i.gameId,
  limits: ({ input, uid, providerKind }) => providerKind === "anonymous" ? [lim("vote_uid", uid)]
    : input.type === "saveDraft" ? [lim("draft_uid", uid)] : [lim("cmd_uid", uid)],
  runtime: RT.command,
  handler: async ({ input: i, principal, deps }) => {
    if (principal.kind === "spectator" && i.type !== "castVote") throw reject("NOT_AUTHORIZED");        // LLD 4 2.2 table
    const cmd = toEngineCommand(i);                                       // contracts, pure; expectedVersion passed through untouched
    const fp = fingerprint(i.type, i.payload);                            // 12 hex of SHA-256(type + canonical payload)
    const out = await runCommand(db, deps, { gameId: i.gameId, cmd, actor: toActor(principal), idemKey: i.idempotencyKey, meta: { fp } });
    if (out.kind === "rejected") return { ok: false, reason: out.rejection.code, detail: out.rejection.detail, version: out.version };
    if (out.kind !== "accepted" || out.view === null) throw new Error("unreachable for a client command");   // deleteGame/system are not client commands
    if (out.replay && out.meta?.fp !== fp) throw invalidArgument();       // same key, different command: client bug (API5)
    return { ok: true, version: out.version, view: out.view, ...(out.draftSeq === undefined ? {} : { draftSeq: out.draftSeq }), replay: out.replay };
  },
});
```

- **Envelope validation** is step 3 (zod, discriminated on `type`). A type outside the 16 client types fails the schema; `createGame`, `join`, `deleteGame`, `importDeck` and `markReminded` are therefore unreachable through `command` (API4).
- **Principal to actor.** `toActor(principal)` yields `{kind:"user", uid}` (LLD 4 2.2). No role, `playerId` or `isHost` from the client is read anywhere: the envelope has no such field, and the Engine resolves roles from `uid` through `game.players[].uid` (A2). `markReminded` is reachable only from the Scheduler with `{kind:"system"}`.
- **Seat freshness.** `assertSeatLive` has already run (step 5): one `seats/{playerId}` read, outside the transaction, rejecting revoked or reissued sessions immediately (ID3): a token whose `ep` claim (the one developer claim on seat custom tokens; no other custom claims) is not the seat's current `epoch`, or whose `authTime` is not strictly after `notBefore`, gets `NOT_AUTHORIZED`/`seat_revoked`. The host principal and spectators have no seats doc and skip it.
- **Store call.** One `runCommand` (LLD 3 5.2). `expectedVersion` is never interpreted here (LLD 3 5.4).
- **What `ok:true` returns.** `view` is the caller's own `GameView`, produced in the transaction by `makeProjector(next)(viewerFor(next, uid))` (LLD 2 8.5): for a spectator caller the spectator content; for a caller who has just left or been removed, the tombstone. `version` is the aggregate version the command produced. For a text-only `saveDraft` there is no new aggregate version: `version` and `view` are the unchanged ones and `draftSeq` is the new draft counter. The wrapper strict-parses the response with `GameViewSchema` (API8).
- **Replay (resolves the replay-returns-current-view question).** A ledger hit returns `{ok:true, replay:true, version: <original committed version>, view: <caller's current view>}` (LLD 3 5.4, conflict 8). The contract states: **on a replay `version` can be lower than `view.version`**, and the client must order by `view.version` (LLD 2 8.4) and treat `version` only as "my command was applied at or before this point". Returning the original view was rejected: it is not stored (up to 64 KiB) and is stale by definition.

**As built (#40).** `functions/src/command.ts` is the handler, `functions/src/api/fingerprint.ts` the fingerprint. The spec's seam is `{run, db}`: `runCommand` and the Firestore handle are injected, so the unit tests map every outcome without Firestore. The handler maps an accepted outcome to `{ok:true, version, view, draftSeq?, replay}` (the Store's own values, never recomputed); a rejected outcome to `{ok:false, reason, detail?, version}` with the decision version; `deleting` and a null view to an `internal` failure (unreachable for a client command); and a replay with a different `meta.fp` to `invalidRequest()`. The spectator branch is the first statement: a spectator's non-`castVote` command is `NOT_AUTHORIZED` (`version: 0`) before the Engine, so `run` is never called; a spectator's `castVote` is passed through. `toEngineCommand` (contracts) is the only envelope-to-Engine mapping and `expectedVersion` passes through untouched.

**As built (#167).** `setTableTalk` rides the existing `command` callable, envelope arm, fingerprint (`fingerprint("setTableTalk", {emote})`), Store transaction, `cmd_uid` command bucket and callable response with no new callable, bucket, collection or rules change. Step 3 parses the strict payload (unknown id, wrong type or extra payload key fails `input.safeParse` with `invalid-argument`/`INVALID_REQUEST` before the handler and any Firestore read/write); an accepted call returns the caller's view with `players[].talk`; a second emote returns the normal rejection body `{ok:false, reason:"ALREADY_TALKED", version, sv}` with no detail; the Store writes the aggregate, one `events/{version}` doc with `events: []`, the ledger and the view fan-out. No rate limit is added beyond the existing command bucket (LLD 5 7.3).

### 6.2 `expectedVersion` and STALE

- **Required** for `confirmSubmission`, `writeIn`, `closeSubmissions`, `pickWinner`, `passJudging` (the five commands LLD 1 can answer `STALE` to); optional and ignored elsewhere. Required is enforced by the schema, so a client that forgets it gets a shape error in development, not silently weaker protection.
- **Value.** The client sends `view.version` of the view it rendered when the user acted (not the response `version`, and never a value it computed). The Engine compares it with `round.changedAtVersion`, which only changes when the round's judge, phase or membership-of-round changes (LLD 1 5.3 step 3). Unrelated commands by other players do not make a pick stale. The client cannot read `changedAtVersion` (PJ7), so there is nothing else it could send.
- **Skip-unchanged is safe here.** A viewer's `view.version` can lag the aggregate (LLD 2 8.4), but a change to judge or round phase changes the public `round` object in every view, so every doc is rewritten at a version `>= changedAtVersion` and a view rendered before the change always carries a smaller version.
- **Order against the ledger.** The ledger check precedes `STALE` (LLD 3 5.4): a retry of an accepted `pickWinner` after the round moved on is a replay, not `STALE`. A **new** key with the old `expectedVersion` is `STALE`.
- **On `STALE`** the client keeps its pending selection locally, lets the listener deliver the new view, and asks the user again. It does not resend with a new `expectedVersion` automatically (user intent may no longer apply). `rejection.version` is the aggregate version at decision time; it must not be compared with `view.version` to infer "I am behind" (LLD 2 8.4).

### 6.3 Idempotency key: format and scope

- **Format.** Lowercase UUIDv4 from `crypto.randomUUID()`, generated **per user intent** when the action is first attempted and persisted (in memory plus `sessionStorage`) until a definitive answer arrives. A new tap on the same button after a definitive answer is a new key.
- **Scope.** `(gameId, actor uid, key)`: the Store hashes `actor \0 key` into `games/{g}/idem/{hash}` (LLD 3 2.4), so two players cannot collide and a key is meaningless in another game. `createGame` is scoped to the host (`hosts/{uid}/idem`). Retention 7 days.
- **Reuse with a different command.** The ledger stores `meta.fp` (12 hex characters of a SHA-256 over `type` and canonical payload). A replay whose fingerprint differs is `invalid-argument`, which turns a client bug into a loud error instead of silently returning another command's result (API5). The fingerprint is a hash of possibly low-entropy card ids; it lives only in the server-only ledger doc and is never logged.
- **`joinGame` key is a credential.** A same-key replay can return a custom token and rejoin secret (while the seat has never been signed in, LLD 4 4.2), so the join key is treated like a secret: the client keeps it only in `sessionStorage` until the join response is persisted, then deletes it (LLD 7); the handler hashes it at the boundary (`keyHash = sha256(idempotencyKey)`, the id of `joinIdem/{keyHash}` and of the join ledger doc) and uses only the hash afterwards. Neither the raw key nor the hash is logged; `log.ts` has no field for either and redacts any `idempotencyKey` key (API10).
- Only accepted commands are recorded (LLD 3 5.4), so a rejected command may be retried with the same key after state changes; clients still mint a new key for a new intent.

**As built (#40).** `fingerprint(type, payload)` is 12 lowercase hex of SHA-256 over the type, a NUL and a canonical JSON serialisation: object keys sorted at every depth, an absent and an `undefined` optional identical, arrays in order. The reordered-key case is pinned by a unit test, so a client that reserialises the same intent still replays. The value is stored only as `meta.fp` in the server-only ledger doc; it is never logged and `api.done` carries no field for it.

### 6.4 Timeouts

Function limit 30 s (section 3.2); Firestore transaction retries use the SDK backoff within that. The web client sets `httpsCallable(fn, { timeout: 35_000 })`, longer than the server so the server's typed answer wins the race. A client-side timeout means "unknown outcome": retry with the **same** key (6.5).

### 6.5 Client retry guidance (binding for LLD 7)

| Outcome | Action |
|---|---|
| `ok:true` | Apply `view` if `view.version >= current`; done |
| `ok:false` (any reason) | Definitive. Render. Do not retry. Discard the key |
| `aborted`, `unavailable`, `deadline-exceeded`, network error | Retry with the **same** `idempotencyKey`: delays 0.5, 1, 2, 4, 8 s with full jitter, at most 5 retries (about 15 s total), then show "still trying" and keep the key for a manual retry |
| `internal` | One retry with the same key after 1 s; then surface the error, keep the key |
| `resource-exhausted` | Definitive; no retry |
| `unauthenticated` | Refresh the App Check and ID token once, retry once with the same key; then sign-in prompt |
| `invalid-argument` | Definitive client bug; no retry |
| `failed-precondition` / `CLIENT_OUTDATED` | Stop, show reload screen |
| any call while `RATE_LIMITED` | Wait `retryAfterMs` |

`saveDraft` calls are serialized by the client (LLD 7), at most one in flight, debounced to one per 1.5 s, so they cannot hit the `draft_uid` bucket in normal use (900/h is 15 per minute of continuous typing).

## 7. Rate limiter

### 7.1 Design

- **Store.** `rateLimits/{kind}_{keyHash}` (LLD 3 `RateLimitDoc`: `{kind, windowStart, count, lockedUntil, expiresAt}`), Admin SDK only, rules deny everything (LLD 3 row 13).
- **Key hashing.** `keyHash = hex(HMAC-SHA256(RATE_LIMIT_HASH_SALT, kind + "\0" + raw))` truncated to 32 hex characters. `raw` is a normalized IP, room code, `gameId`, uid or email; none appears in a document id, field or log (LLD 4 section 9).
- **Fixed window, transactional increment.** Windows are aligned (`windowStart = floor(now / windowMs) * windowMs`), the counter is read and written in one transaction per call. Chosen over a sliding window (needs a log or two counters per bucket and two reads) because the exposure it fixes, up to 2x the limit across a window boundary, is already bounded by the lockout; chosen over a blind `FieldValue.increment` (cheaper) because the decision needs the value atomically. Cost per bucket per call: **1 read + 1 write**; per call at most 3 buckets in one transaction.
- **Multi-bucket atomicity.** `consume(specs)` reads all documents, decides, and writes increments only if **every** bucket allows; if any denies, only that bucket's `lockedUntil` is written (a request denied by `join_ip` does not burn `join_game_code`).

```ts
export interface LimitSpec { kind: string; raw: string | null /* null = skip, e.g. IP unresolved */; limit: number; windowMs: number;
  lockMs: number; mode: "attempt" | "failure"; cost?: number }
// attempt: counted by consume() before the work. failure: consume() only CHECKS the lock; the handler calls handle.fail(kind) after a failed lookup.

export function step(d: RateLimitDoc | undefined, s: LimitSpec, now: number): { allow: boolean; doc: RateLimitDoc; retryAfterMs?: number } {   // pure
  if (d && d.lockedUntil !== null && d.lockedUntil > now) return { allow: false, doc: d, retryAfterMs: d.lockedUntil - now };
  const ws = Math.floor(now / s.windowMs) * s.windowMs;
  // A lock is a cooldown: once it is past, the count restarts inside the same window, or the next call would re-lock.
  const base = d && d.windowStart === ws
    ? d.lockedUntil !== null && d.lockedUntil <= now ? { ...d, count: 0, lockedUntil: null } : d
    : { ...(d ?? blank(s)), windowStart: ws, count: 0, lockedUntil: null };
  if (s.mode === "failure") return { allow: true, doc: base };
  const count = base.count + (s.cost ?? 1);
  if (count > s.limit) { const until = now + (s.lockMs || (ws + s.windowMs - now)); return { allow: false, doc: { ...base, lockedUntil: until, expiresAt: ttl(until + s.windowMs) }, retryAfterMs: until - now }; }
  return { allow: true, doc: { ...base, count, expiresAt: ttl(ws + 2 * s.windowMs) } };
}
```

- **Lockout.** Exceeding the limit sets `lockedUntil = now + lockMs` (or the window end when `lockMs` is 0); while locked every request is denied without incrementing. `retryAfterMs` is the remaining lock, rounded up to whole seconds. A lock is a **cooldown**, not a permanent refusal: when the clock passes it inside the same window, `step` clears the lock and resets `count` to 0, so the quota restarts in the window's remainder and the next call is allowed. Without that reset the count would stay at `limit`, the next attempt would be `limit + 1` and would re-lock until the window rolled over while `retryAfterMs` promised a shorter wait. The effective ceiling per window is therefore at most `limit × (window / lock + 1)` (see §7.3), and the lock caps the burst rate, not the hourly total.
- **Response.** `{ok:false, reason:"RATE_LIMITED", version:0, retryAfterMs, sv}`, same shape for every callable, HTTP success. It reveals the bucket's remaining lock, nothing about the game, code or other callers.
- **TTL.** `expiresAt = windowEnd + windowMs` (or lock end + window for locked docs), on the TTL policy of LLD 3. TTL deletion lags up to a day, so `step` never trusts a stale doc: a document whose `windowStart` is older than the current window is reset, and a `lockedUntil` in the past is ignored.
- **Clock.** `deps.clock()` (LLD 0 P9), so tests control time.
- **Refund on hit.** Buckets marked "refund on hit" count a lookup before the work (ID11) and `handle.refund(kind)` decrements by one (floor 0) when the lookup **hits** a live game, so the bucket measures *misses*, the guessing signal. Cost: one extra write per hit. A code lookup the `CODE_LOOKUP_ENABLED=false` kill switch skipped performs no attempt either, so `lobbyInfo` refunds both `code_ip` and `code_code` and `joinGame` refunds `code_ip` on that path; an operator incident must not keep a NAT locked out after the switch comes back on. A normal miss keeps its charge.
- **Failure-counted buckets** (`rejoin_*`): `consume` only checks the lock; `handle.fail` runs `step` in `attempt` mode after a failed lookup. Successes are free.

**As built (#39).** `api/limits.ts` is this section, and the parts worth pinning:

- **`step(d, s, now)` is pure.** A live lock denies (and returns the same document object, so the transaction writes nothing); a past lock is cleared and, if the window is unchanged, `count` resets to 0 so the cooldown restarts the quota; an aligned `windowStart` is reset; `count > limit` denies, sets the lock and **does not count the exceeding request**, so the count stays at `limit` (this applies to `fail` too: the N+1th failure sets the lock, the doc keeps count N). A missing document starts at count 1, `expiresAt = windowStart + 2 x windowMs`, and a 0 lock means "to the window end".
- **`consume(db, specs, deps?)` is one transaction.** `tx.getAll` reads every keyed counter, `step` runs on each, and: if every bucket allows, each `attempt` bucket's new document is written (`failure` buckets write nothing, ever); if any denies, only the **first** denying bucket's fresh lock is written and no other document changes. The `RATE_LIMITED` rejection (`version: 0`, `retryAfterMs` rounded up to whole seconds) is thrown **after** the commit, and one `rate.limited` line carries `bucket`, `retryAfterMs` and the 12-hex `ipHash`/`uidHash`, written through the fault-tolerant helper so a logger fault cannot turn the body into `internal`. Transactions use `maxAttempts: 10` (OQ16 accepts the contention).
- **Skipping and secrets.** A spec whose `raw` is null is skipped; if no spec has a key, `consume` returns a handle that opens no transaction and reads no secret, so `deps` may be omitted. As soon as one spec has a key, `deps` is required: no `rate.limited` line is unattributed and no salt is read implicitly. The production deps factory reads `RATE_LIMIT_HASH_SALT` at call time; an empty value fails **closed** (a plain `Error`, mapped to `internal` with an `api.error` line) and writes no counter, because the counters' keyed hashes need it. `LOG_HASH_SALT` only names log lines, so it is read lazily in the denial branch: if it is missing or empty, the `rate.limited` line is emitted without `ipHash`/`uidHash` and the call still answers `RATE_LIMITED`, never `internal`.
- **The handle.** `refund(kind)` decrements in a transaction, floor 0, only in the counted window; `fail(kind)` runs `step` in `attempt` mode and only accepts a `failure` bucket. A bucket the call **declared** but skipped (no raw key) is a no-op in both, because #42 declares `code_ip` with no IP and still refunds it on a hit; a bucket the call never declared is a handler bug, thrown loudly, on every handle including the all-skipped one. The handle also carries `consumeMore(specs)` for a bucket whose key is only known after work (`joinGame`'s `join_game_code` after the code resolves); it reuses the wrapper's lazy limiter deps, so its `rate.limited` line still carries `ipHash`. The deferred consume is one extra transaction on the code-hit path (LLD 4 8.3), and the per-game bucket's denial reveals only that the code resolved to a game the caller already had. A code-target `joinIdem` replay refunds `code_ip` too: the wrapper charged it, but the handler performed no lookup.
- **Double HMAC.** Step 4 pre-hashes the address (`keyHash(salt, "ip", ip)` gives `ctx.ipHash`, 32 hex), and `consume` hashes the key again (`kind` NUL `ipHash`). Every other key (code, gameId, uid, email) is hashed once. The IP never exists as a raw value past step 4.
- **The table and the extension point.** `BUCKETS` is the 21 rows of §7.3 with a `defineInt` param per row, and `bucket(name, raw)` is the only way a builder declares a bucket; #40 added three rows and #41 removed `email_addr` (not enforceable, §8.1); #42 adds no row. `isIpBucket(kind)` is what step 4 consults for `ip.unresolved`.

### 7.2 IP derivation and privacy

```ts
export function clientIp(headers: IpHeaders, hops: number): string | null {
  const xff = String(headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const raw = xff[xff.length - 1 - hops] ?? null;  // default TRUSTED_HOPS = 0; no entry or too many hops is unresolved
  return raw ? normalizeIp(raw) : null;      // strip port/brackets, lowercase, IPv4-mapped to IPv4, IPv6 reduced to its /64
}
```

- **Header.** Gen2 functions run on Cloud Run behind Google's front end, which **appends** the address it observed to `X-Forwarded-For`; the leftmost entries are client-supplied and spoofable, so the *last* entry (adjusted by `TRUSTED_HOPS` for any proxy we later add) is used, never the first and not `req.ip` (Express' default with `trust proxy` takes the leftmost). **As built (#44):** `scripts/smoke.ts` makes 12 `rejoin` calls on one random absent game id, each with a different forged leftmost `X-Forwarded-For` entry; calls 1-11 answer `NOT_FOUND` and call 12 answers `RATE_LIMITED`. A first-entry limiter would treat every forged call as a new IP and never lock, so the 12th answer is the proof. The 11th failure only sets the lock (its response is still `NOT_FOUND`); the 12th is denied, and the probe locks the runner's IP bucket for an hour. A re-run inside that hour reports one `inconclusive` line and does not fail, because it cannot distinguish "last entry used" from "already locked". The probe is designed to resolve LLD 4 conflict 11 once the merge `deploy-staging` smoke passes; the open conflict 3 below stays open until that run does.
- **Unresolved IP.** `clientIp` returns `null`: a request with no `X-Forwarded-For` entry, or with more `TRUSTED_HOPS` than entries, is unresolved. The socket address is never a fallback: on gen2 it is the front end's, so every caller would share one hash and `ip.unresolved` could never fire — a silent mass lockout. Per-IP specs are skipped (`raw: null`), the per-code, per-game and per-uid buckets still apply, and `ip.unresolved` is logged (alert on any occurrence). Fail open on a single dimension because App Check and the other buckets remain; failing closed would lock everyone out on a header change.
- **Privacy.** The raw IP is held in memory for the request only. Counter docs hold only the keyed hash and live at most about 3 hours. Logs carry `ipHash` computed with the different `LOG_HASH_SALT`, 12 hex characters (LLD 0), so a log line cannot be joined to a counter document. Rotating `RATE_LIMIT_HASH_SALT` resets all counters and is the incident lever.

**As built (#39).** `api/ip.ts` is pure: `clientIp(headers, hops)` and `normalizeIp(raw)` take the header map and the `TRUSTED_HOPS` value as arguments (no `req.ip`, no socket address), strip brackets and ports, lowercase, map IPv4-mapped addresses to IPv4 and reduce IPv6 to its /64; no header entry, too many hops, or a value that does not parse is null (never the raw string, never `remoteAddress`). Step 4 logs `ip.unresolved` **only** when a declared bucket's table row is IP-keyed and no IP resolved, so `ping` and any uid-only call never trip it (V6).


### 7.3 Buckets and limits

Window is 1 h unless stated. `lock` 0 means "until the window ends". Limits and keys marked LLD 4 are the numbers LLD 4 section 9 asked for; the rest are this LLD's.

| Bucket | Key | Limit | Lock | Mode | Used by |
|---|---|---|---|---|---|
| `code_ip` | ipHash | 30 | 1 h | attempt, **refund on hit** (LLD 4: "30/h, all lookups"; see conflict 4) | `lobbyInfo`(code), `joinGame`(code) |
| `code_code` | code | 120 | 15 min | attempt (refunded only on the `CODE_LOOKUP_ENABLED=false` kill switch) | `lobbyInfo`(code) |
| `invite_ip` | ipHash | 60 | 1 h | attempt | `lobbyInfo`(gameId), `joinGame`(gameId) |
| `join_ip` | ipHash | 20 | 1 h | attempt | `joinGame` |
| `join_game_code` | gameId, **only after resolve** | 15 | 0 | attempt | `joinGame`(code) |
| `join_game_invite` | gameId | 40 | 0 | attempt | `joinGame`(gameId) |
| `rejoin_fail_ip` | ipHash | 10 failures | 1 h | failure | `rejoin` |
| `rejoin_fail_game` | claimed gameId string | 30 failures | 15 min | failure | `rejoin` (DoS accepted, below) |
| `spectate_ip` | ipHash | 60 | 0 | attempt | `spectate` |
| `reissue_uid` | uid | 30 | 0 | attempt | `reissueRejoinLink` |
| `signout_uid` | uid | 5 | 0 | attempt | `signOutEverywhere` |
| `vote_uid` | uid (any anonymous caller) | 60 | 0 | attempt | `command` — any anonymous caller, whatever the command (`castVote` intended; a refused spectator `startGame` spends it too, V12, and V9 pins the `saveDraft` case) |
| `cmd_uid` | uid | 600 | 5 min | attempt | `command` except anonymous callers and `saveDraft` |
| `draft_uid` | uid | 900 | 5 min | attempt | `command` `saveDraft` by a non-anonymous caller |
| `create_uid` | host uid | 10 | 0 | attempt | `createGame` |
| `create_ip` | ipHash | 30 | 1 h | attempt | `createGame` |
| `delete_uid` | host uid | 30 | 0 | attempt | `deleteGame` |
| `list_uid`, `profile_uid` | host uid | 60 | 0 | attempt | `listGamesByHost`, `hostProfile` |
| `push_uid` | uid | 20 | 0 | attempt | `registerPush`, `unregisterPush` |
| `email_ip` | ipHash | 20 | 1 h | attempt | `beforeEmailSent` |

**Accepted DoS: `rejoin_fail_game`.** The bucket is keyed by the claimed `gameId` string, so anyone holding an invite (the `gameId`) can send 30 bad-secret `rejoin` calls and lock new-device rejoin for that game for 15 min. Accepted: signed-in players are unaffected, the lock expires by itself, one IP cannot sustain it (`rejoin_fail_ip`: 10 failures per hour), and dropping the per-game bucket would remove the cap on distributed secret guessing. Tests: API13.

**Malformed `gameId` shares the `""` bucket (as built, #43).** `RejoinRequestSchema` is `.catch("")` on `gameId`, so a non-string, a missing field or a string longer than `WIRE_TEXT_MAX` reaches the handler as `""` and keys `rejoin_fail_game` on `""`. The impact is bounded to requests that were malformed anyway (they all count one bucket), the document id stays bounded, and no raw body value is ever used as a key. Pinned by `identity/rejoin.test.ts` (V4): the schema parse followed by `rejoinLimits` yields the `""` key.

`join_game_code` is keyed by `gameId` and therefore consumed only after the code resolved (a second `consume`, one extra transaction on the hit path), so counters never reveal that a code exists. All numbers are function params (`defineInt`) so an incident needs a redeploy of params, not code.

**As built (#39, #40, #41).** The 21 rows live in `api/limits.ts`'s `BUCKETS`, one `defineInt` each (`RATE_LIMIT_CODE_IP`, `RATE_LIMIT_CMD_UID`, ...), with the limit, window, lock, mode and refund flag above; a unit test pins every name and default to this table, and the `RATE_LIMIT_*` names in `functions/.env.deepcuts-staging` carry the same values (a name typo would add a silent param, so the test compares the file's key set with the table). Windows are one hour, and lock 0 means "to the window end". Adding a bucket means a row plus a `bucket()` call; #40 added `command`'s three, keyed by the caller's uid: `vote_uid` for any anonymous caller (including a refused `saveDraft`), `draft_uid` for a non-anonymous `saveDraft`, `cmd_uid` otherwise. #41 removed `email_addr`: the pinned blocking event has no recipient address, so only `email_ip` is consumed. Per-seat command limits exist to cap runaway clients and cost, not to police play: `cmd_uid` 600/h is 10 per minute sustained for a seat in a game that normally issues a handful per day.

**Failure buckets and the N+1 boundary (as built, #39 and #43).** `rejoin`'s two rows are `mode: "failure"`: `consume` only checks their locks, and `handle.fail(kind)` records one failure in attempt mode. The failure that would exceed the limit is not counted; it writes the lock instead. So with a limit of N, N failures are counted and the N+1th failure writes the lock, and the next request is the first refused. For `rejoin_fail_ip` (N=10) the 11th bad secret locks the IP and the 12th request is `RATE_LIMITED`; for `rejoin_fail_game` (N=30) the 31st bad secret locks the game for 15 minutes and the next request, including a correct secret, is `RATE_LIMITED`. The plan's "11th failure/30 failures" names the locking event; the first refused call is the one after it (`identity/rejoin.test.ts` asserts both).

**Effective cap.** Because a lock is a cooldown (§7.1) and the count restarts when it expires inside the window, a short lock bounds the burst rate, not the hourly total: the ceiling is at most `limit × (window / lock + 1)` calls per window. For `cmd_uid` at 5 min / 1 h that is 600 × 13 = **7,800 calls an hour** (and for `draft_uid` 900 × 13 = 11,700; for `code_code` and `rejoin_fail_game` at 15 min, `limit × 5`). This is intentional: the limit is a client-runaway and cost cap, and a fully saturating client is stopped for the 5 min after each burst rather than for the rest of the hour.

**Behind shared NATs (a household or LAN joining at once).** All players share one `ipHash`.
- Ten players joining one game by code: `code_ip` is refunded on each hit, `join_ip` shows 10 of 20, `join_game_code` 10 of 15. Passes with margin; they also pass `invite_ip` (60) if using the invite link.
- Misses are what lock a household: a player mistyping a code five times consumes five of the 30 miss-units shared by everyone behind the NAT. 30 typos in an hour from one address is not a household, so the lockout stays.
- Two households' worth of joins (more than 20 in an hour from one IP) hit `join_ip`; the answer is `RATE_LIMITED` with `retryAfterMs`, and the invite link or a retry later works. `join_ip` is a param.
- `lobbyInfo` is optional for the client: the join form submits code and name together to `joinGame` (LLD 7), so a normal join is one lookup, not two.
- Carrier-grade NAT can place strangers behind one hash; their collateral lockouts are accepted as the cost of per-IP limits, and the 72 h code window and per-code buckets do not depend on IP.
- IPv6 users on one /64 share a hash; that is intended (a /64 is one subscriber).

**Cost** (list price, per call): `lobbyInfo` by code 2 reads + 2 writes + 1 `roomCodes` read (+ aggregate read on hit); `joinGame` by code 4 to 5 reads and writes plus the join transaction; `command` +1 read +1 write over LLD 3's table (about 10% on a 6-player game); `saveDraft` text-only goes from 3 reads/3 writes to 4/4. At this scale the total is cents per month.

### 7.4 Testing the limiter

Pure `step` unit tests (boundary at `limit` and `limit + 1`, window rollover, lock expiry, refund floor, failure mode, TTL-lagged stale doc); `consume` integration on the Firestore emulator with a controlled clock (atomicity across buckets: a denial by one bucket increments none of the others; 50 requests on one bucket count exactly 50; refund; key hashing: no raw code, gameId, IP or email in any `rateLimits` doc id or field); bucket-table test that every row of 7.3 is exercised through its callable at N and N+1 (ID11, API7).

**Proven in #39:** the pure `step` table (V1), both hashes over sentinel payloads (V2), `consume` on the emulator — atomicity, 50 consumes with ten in flight counting exactly 50, refund floor, failure counting and the N+1 lock, a declared-but-skipped bucket refunding as a no-op while an undeclared one throws, a throwing log sink still yielding `RATE_LIMITED`, zero specs and a null key writing nothing, and an empty salt writing nothing (V3) — the table and the staging env file (V4), the IP parsing (V5), step 4 through the wrapper (a 32-hex salted `ipHash`, `ip.unresolved` only on IP buckets, no socket fallback, both salts bound, the fail-closed empty salt (V6/V7)), and the no-raw-IP property of every registry builder (V10, §10.3). The refund itself is exercised through `consume` with a synthetic bucket.

**Not proven here (#39).** The wrapper's own `consume` denial (`rate.limited` line included) needs a bucket-bearing callable: #40's `command` now proves it, with a crafted counter at the row's limit (§10.2 and V13 below). No callable in #39 declares an IP-keyed bucket, so `functions/dist/.secret.local` is written and guarded but not yet exercised; `command`'s first calls exercise it.

**Proven in #40.** `command` consumes `cmd_uid`, `draft_uid` and `vote_uid` under hmac ids with no raw uid in the id or the document; a spectator's two calls spend `vote_uid` even when the first is refused; and a crafted `cmd_uid` counter at 600 makes the next call answer `RATE_LIMITED` with a positive whole-second `retryAfterMs` and no aggregate write (the handler never runs).

**Deferred.** N/N+1 for each row *through its callable*, `code_ip`'s refund on a real hit and the shared-NAT row are #42/#44 (their callables do not exist yet); the forged-`X-Forwarded-For` probe is the staging smoke (#42, §10.5); the fully simultaneous 50-wide run and hot-counter contention under real traffic stay awareness (OQ16).

## 8. Per-email limits and Engine caps

### 8.1 Host sign-in email limits (A4): what is enforceable

`sendSignInLinkToEmail` is called by the client SDK directly against the Auth backend, so no callable of ours sees the request. Therefore:

| Control | Enforceable? | Status |
|---|---|---|
| Per-email and per-IP caps in our code on the client-SDK path | Per-email: no. Per-IP: yes, via `beforeEmailSent` | A per-email cap would need the recipient in the event (it is absent) or routing the send through a server, which contradicts N5; the per-IP cap is the blocking function below |
| Firebase's built-in per-project email quota and per-IP throttles | Yes (infrastructure) | relied on; unchanged |
| App Check enforcement on Auth endpoints | Yes, after the Identity Platform upgrade | required by LLD 4 section 13 |
| **`beforeEmailSent` blocking function** applying `email_ip` (20/h) via the same `limits.consume` | Yes; the emulator loads it (the Phase 0 spike); invocation on a real email-link send is the staging probe | **Built in #41** (`functions/src/api/emailGuard.ts`, exported and listed in `exports.json`, region `us-central1`, service account `fn-runtime`). A cap hit throws `HttpsError("resource-exhausted")` (`LIMIT_REACHED`), which the client shows as a generic "try again later". Any infrastructure error fails open and logs `email.guard.error`; a blocking-function error would block all host sign-in |
| Per-email cap (`email_addr`, 5/h) | **No** on the pinned SDK | `firebase-functions` 7.4.0's `beforeSendEmail` event carries `ipAddress`, `userAgent` and `emailType` but **no recipient address**. The `email_addr` row and `RATE_LIMIT_EMAIL_ADDR` are removed; the residual is Firebase's own quota and the LLD 0 alert |
| Client cooldown (60 s, 5/h per browser) | UX only | LLD 4 3.3 |
| Alert on the Auth email-volume metric | Yes | LLD 0 `ops/` |

The per-email residual is inbox spam to a third party using Firebase's sender, accepted for v1 (LLD 4 conflict 1) with Firebase's quota and the alert as the tripwire. The guard reads no recipient address at all; its handler's event type names only `ipAddress`, so no code path can read or log the email. The effective deadline under GCIP is a deploy observation (§10.5, R9).

### 8.2 Engine caps raised by earlier LLDs

| Cap | Raised by | Enforced where | Rejection | Notes |
|---|---|---|---|---|
| Total joins per game `MAX_TOTAL_JOINS = 50` | LLD 2 q9, LLD 3 q8 | **Engine** `join`: `totalJoins >= MAX_TOTAL_JOINS`, a monotonic counter incremented on every successful join and never decremented (so LOBBY leavers whose player record is deleted still count), in addition to the seated >= 10 rule | `ROOM_FULL`, detail `join_cap` | Bounds `players[]`, tombstone docs and write count (LLD 3 5.7). The API cannot count players without a read it does not make; `lobbyInfo` already reports `joinable:false` for a full room |
| Votes per game `MAX_VOTES = 1500` | LLD 1 q9, LLD 3 q8 | **Engine** `castVote`: `votes.length >= 1500` and the vote is not a replacement | `VARIANT_UNAVAILABLE`, detail `vote_cap` | Bounds the aggregate (LLD 3 2.5) |
| Votes per spectator per hour | LLD 4 | **API** `vote_uid` 60/h | `RATE_LIMITED` | Slows a vote flood before it reaches the cap |
| Per-field payload size and array length | LLD 1 X1 | **API schema** (`WIRE_TEXT_MAX`, `WIRE_DRAFT_MAX`) as a DoS guard; **Engine** for the semantic limits (`TEXT_LIMITS`: 24/80/140 code points, `writeTarget`) | shape failure (`invalid-argument`) vs `INVALID_ARGUMENT`/`CONTENT_REJECTED` | The edge caps are looser than the Engine's on purpose, so they never reject what the Engine would accept |
| Aggregate size, writes per transaction | LLD 3 | **Store** `AGGREGATE_TOO_LARGE`, `TOO_MANY_WRITES` | `resource-exhausted` | Backstop if the Engine caps are missing |

`MAX_TOTAL_JOINS` and `MAX_VOTES` live in `contracts/limits.ts` so Engine, API and tests share one value. **Resolved:** LLD 1 enforces both checks and returns the two details (conflict 6a).

## 9. Observability

Extends LLD 0 section 9. The wrapper emits one line per call through the typed logger (LLD 0 `log.ts`); the Store keeps emitting `command.done`, `command.rejected`, `txn.retry` (LLD 3). The `command` metrics in LLD 0 are fed by the Store's lines; API metrics below are fed by `api.done`.

| Field | Where | Meaning |
|---|---|---|
| `event` | all | `api.done` (every callable, once), `rate.limited`, `api.detail.stripped`, `ip.unresolved` |
| `callable`, `principalKind` (`host`\|`seat`\|`spectator`\|`guest`\|`none`), `clientV` | `api.done` | **New fields; LLD 0's typed logger must add them** (conflict 5) |
| `outcome` (`ok`\|`rejected`\|`error`), `reason` | `api.done` | `reason` is an `ErrorCode` or the log-only `INVALID_REQUEST`, `UNAUTH`, `CLIENT_OUTDATED`, `INTERNAL`, `CONTENTION`, `UNAVAILABLE`, `LIMIT_REACHED` |
| `latencyMs`, `replay` | `api.done` | end to end in the wrapper; `replay` true on a ledger hit |
| `bucket`, `retryAfterMs`, `ipHash`, `uidHash` | `rate.limited` | HMAC with `LOG_HASH_SALT`, 12 hex characters (LLD 0); never raw |
| `gameId`, `version`, `playerId`, `commandType` | game-scoped lines | allowed as in LLD 0 |

**As built (#40).** `api.done` carries `replay: true` only when the returned success body has `replay: true` (a ledger hit; `ping` and every rejection omit it), so `dc_idem_replay_total` counts replays. A handler-raised key-reuse refusal logs one line with `outcome:"rejected"` and `reason:"INVALID_REQUEST"`, so `dc_api_invalid_total` counts it; no id, key or payload reaches either line. A `CLIENT_OUTDATED` line carries the refused `clientV` (0 for an absent or malformed `v`), the label `dc_client_outdated_total` groups on. There is no `api.gate`: App Check is enforced by the framework before the wrapper, and the version gate's one outcome is already on `api.done` (`clientV` plus `reason:"CLIENT_OUTDATED"`); a separate event had no reader, so this section and LLD 0 section 9 no longer list one. A returned rejection body is normalised exactly like a thrown one before the strict parse: `retryAfterMs` only on `RATE_LIMITED`, at least 1 s, rounded up.

**Metrics** (log-based, `ops/metrics/*.yaml`, applied by `ops-apply`; LLD 0 P20):

| Metric | Definition | Labels |
|---|---|---|
| `dc_api_total` | counter, `event="api.done"` | `callable`, `outcome`, `reason` |
| `dc_api_latency_ms` | distribution of `latencyMs` on `api.done` | `callable` |
| `dc_ratelimit_total` | counter, `event="rate.limited"` | `bucket` |
| `dc_api_invalid_total` | counter, `api.done` with `reason="INVALID_REQUEST"` | `callable` |
| `dc_client_outdated_total` | counter, `api.done` with `reason="CLIENT_OUTDATED"` | `clientV` |
| `dc_idem_replay_total` | counter, `api.done` with `replay=true` | `callable` |
| `dc_appcheck_denied_total` | counter from Cloud Run request logs (`httpRequest.status=401`), not our lines; it is every 401 at the edge, not only App Check denials, which is why the alert reads as an aggregate edge-denial rate | `callable` (the Cloud Run service name) |

**Alerts added** (same notification channel as LLD 0): `dc_api_invalid_total` above 1% of calls for 15 min (contract drift or a broken client); `dc_client_outdated_total` nonzero for more than 24 h after `MIN_V` was raised (informational); `ip.unresolved` any occurrence; any `api.detail.stripped`; `dc_ratelimit_total{bucket=code_ip}` spike (LLD 4's global miss alert uses it); `dc_appcheck_denied_total` sustained above baseline.

**Classification.** *Rejection* (`outcome=rejected`): any body with `ok:false`, `RATE_LIMITED`, and the gates (`unauthenticated`, `invalid-argument`, `CLIENT_OUTDATED`). Logged at INFO (gates at WARNING), plain structured line, **never** an `Error` object and never in Error Reporting. *Failure* (`outcome=error`): `INVARIANT`, `internal`, `resource-exhausted`, output-schema failure and unknown throws are logged as `Error` objects (Error Reporting groups them, LLD 0 alert "new group"); the line an unknown throw produces carries `event="api.error"` (LLD 0 section 9), and the `dc_api_error_total` counter over those lines is what LLD 0's function-failure alert watches, so it fires on this class only; retryable `CONTENTION` and `UNAVAILABLE` are `outcome=error` at WARNING without an `Error` object so a bad minute does not page, while the error-rate alert (above 2%) still counts them.

**Never logged**, anywhere, including `HttpsError` messages (extends LLD 0 P19): request and response bodies; `idempotencyKey` and the ledger fingerprint; any payload id of a command (`cardId`, `submissionId`, `removePlayer.playerId`), because a log pairing `playerId` with a card id before the result would break E9; `pitch`, card text, drafts, display names, room codes, emails; seat secrets, rejoin URLs, custom tokens, ID tokens, App Check tokens, FCM tokens and endpoints; raw IPs; zod issue **values** (paths only); the `view` of any response.

## 10. Testing

### 10.1 Contract tests (`packages/contracts/test`, `packages/engine/test/contracts-compat.test.ts`)

| Test | Assertion |
|---|---|
| Command table (built, #18) | A fixture per client command parses with `CommandEnvelopeSchema`; `toEngineCommand` output deep-equals the Engine command of LLD 1 section 7; required-`expectedVersion` set equals `{confirmSubmission, writeIn, closeSubmissions, pickWinner, passJudging}` |
| Engine round trip (in `engine/test`, since contracts cannot import the Engine) | For every `legalCommands` entry of random scenarios (LLD 1 15.1) that is a client command: wrap in an envelope, JSON round trip, parse, `toEngineCommand`, deep-equal the original (G1-style) |
| Type equality | `ClientCommandType \| ServerOnly` equals `Command["type"]`; `ErrorCode`, `Phase`, `PlayerStatus`, `RoundPhase` equal the Engine's (built, #27; `YouTurn` is pinned by an exhaustive table, and since 2.2 the Engine's `youTurn` returns the contracts `YouTurn` itself); `project` returns the contracts `GameView` (LLD 2 11.6, `types.test-d.ts`) |
| View schemas (built, #27 and 2.2: fixtures per audience; extra and missing key at every object path; PJ7 fields; loose rule; enum tuples; the settings pieces pinned to `settings.ts`; `JSON.parse(JSON.stringify(game))` in `engine/test/view-schema-vs-game.test.ts`; the 43 view goldens and the 7 envelope cells parse strict and loose in `privacy-test/golden-loose.test.ts`) | Every golden snapshot of LLD 2 11.5 parses with the strict and the loose schema; the strict schema rejects an extra key, a missing key, `uid`, `scorePile`, and `JSON.parse(JSON.stringify(game))`; loose accepts extra keys and unknown strings in every enum position (a snapshot with `turn: "future_turn"` parses loose, fails strict). Since #31 the package also ships `fixtures/views/*.json`, the 43 golden cells as committed `ViewDoc`s, and `packages/contracts/test/views-fixtures.test.ts` parses every file with `ViewDocLooseSchema` (the files are the only coupling; contracts still imports no engine). #167 adds `packages/contracts/test/talk.test.ts` (exact eight-id catalog, strict payload) and the `players[].talk` strict/loose assertions in `view.test.ts` |
| Limits export | `MAX_SEATED`, `MAX_TOTAL_JOINS` (50), `MAX_VOTES` (1500) and `TEXT_LIMITS` (`{name:24, card:80, pitch:140}`) are exported from the index; `WIRE_TEXT_MAX` exceeds every `TEXT_LIMITS` value; `DETAIL_BY_CODE.ROOM_FULL` is `["join_cap"]`, `VARIANT_UNAVAILABLE` is `["vote_cap"]`, `NOT_AUTHORIZED` contains `seat_revoked`; the Engine imports the constants (no literal 50 or 1500 in its `join`/`castVote`) |
| Push schemas | `RegisterPushRequestSchema` accepts and rejects at the exact boundaries of the LLD 6 regexes (`deviceId` 8 and 40 chars; `fcmToken` 50 and 4096) |
| Error closure | Every `DETAIL_BY_CODE` value is in the `RejectionSchema` enum; every Engine `Rejection.detail` string appears in `DETAIL_BY_CODE[code]` (scan of the Engine's `reject()` call sites) |
| No authority fields (A2) | No request schema has a key named `role`, `uid`, `hostId`, `isHost`, `actor`, `isJudge` |
| Reserved callables (not built) | The names in 3.1 (`saveDeck`, `listDecks`, `deleteDeck`, `importDeck`) are absent from `CALLABLES` and `exports.json`; a `RESERVED_CALLABLES` guard test is future work (M10) |
| Isolation | `package.json` dependencies are exactly `{zod}`; the module graph imports no `node:*`, `bun:*`, `firebase*`; the schemas run in a browser context (Playwright `evaluate` smoke) |

### 10.2 Callable integration (Auth + Firestore + Functions emulators against the Node bundle, LLD 0 P9)

| Case | Setup | Expected |
|---|---|---|
| Auth missing | `command` with no ID token | `HttpsError unauthenticated`; no Firestore write (document `updateTime`s unchanged) |
| Guest on a non-guest callable | same for `spectate` | `unauthenticated` |
| Wrong principal | spectator sends `pickWinner`; seat sends `createGame`; spectator sends `reissueRejoinLink` | body `NOT_AUTHORIZED`, `version: 0`, no state read for the game |
| Cross-game seat | seat of g1 calls `command` for g2 | `NOT_AUTHORIZED`; g2 aggregate never read (ID2) |
| Revoked seat | remove player, immediate old-token `command` | `NOT_AUTHORIZED` without waiting for token expiry (ID3) |
| Server-only command types | `command` with `type: "deleteGame" \| "join" \| "createGame" \| "markReminded" \| "importDeck"` | `invalid-argument`; nothing written |
| Version gate | `v: 0` (below `MIN_V` in a test build) | `failed-precondition` with details `CLIENT_OUTDATED`; body not parsed (send a garbage body) |
| Skew tolerance | request with an extra unknown field and `v` above server | accepted, field stripped |
| STALE | judge sees JUDGING; host `passJudging`; judge `pickWinner` with the old `expectedVersion` and a new key | body `STALE`, no state change; same pick with a fresh view version succeeds |
| STALE after ledger | accept `pickWinner`, round advances, resend same key and old `expectedVersion` | `ok:true, replay:true`, `version` = original, `view.version` greater |
| Replay | same key twice; 8 parallel same key | one version bump, identical `version`, one ledger doc; `replay` true on all but one |
| Key reuse | same key, different payload | `invalid-argument`; first command's effect unchanged (API5) |
| Missing `expectedVersion` | `pickWinner` without it | `invalid-argument` |
| Rate limit | 601st `command` in an hour for one uid; N+1 for each row of 7.3 | `RATE_LIMITED`, `retryAfterMs > 0`, then success after the clock advances past the lock; counter ids contain no raw values. Since #39 the `consume` half is proven on the emulator (§7.4); #40 proves `command`'s three rows through the callable (a crafted counter, see below); the identity rows land with #42/#44 |
| Shared NAT | 10 joins from one IP by code | all succeed, `code_ip` count 0 after refunds; 31 misses lock the IP, `lobbyInfo` and `joinGame` both `RATE_LIMITED` |
| App Check missing | token validity cannot be checked in the emulator, which only requires the header to be present (LLD 0 section 6) | unit: registry introspection asserts `enforceAppCheck: true` on every `defineCallable`; staging smoke: call without a token must fail |
| Non-leak equality | `pickWinner` with an unknown id vs an id from a past round; `confirmSubmission` with an unknown id vs another player's card id | responses byte-identical, including `detail` absence |
| Hidden-state sentinels | full game with sentinel names, card text, emails, secrets (LLD 0 P19) | no sentinel in any response body outside the caller's own view, nor in any log line; no `HttpsError` message contains input |
| Outcome mapping | inject `faults` for `CONTENTION`, `UNAVAILABLE`, `INVARIANT`, oversize aggregate | `aborted`, `unavailable`, `internal`, `resource-exhausted`; none is a body with `reason` |
| Output strictness | handler stub returning an extra field or a view with `uid` | `internal`; the field never reaches the client (API8) |
| `deleteGame` | host with a revoked session; repeat call | `NOT_AUTHORIZED`-class refusal for the revoked session (LLD 4 ID12); repeat returns `NOT_FOUND` (never `replay:true`; no `replay` field in the success body) which the helper maps to success |
| `registerPush` shape | `deviceId` of 7 or 41 chars or containing `.`; `fcmToken` of 49 or 4097 chars or containing a space; omitted `deviceId` | `invalid-argument` for each violation; omitted `deviceId` accepted |
| Seat revoked detail | removed seat calls `command` | body `NOT_AUTHORIZED`, `detail: "seat_revoked"`, `version: 0` |
| `rejoin` malformed input | `secret` missing, a number, 10 KB, or a non-GameId `gameId` | body `NOT_FOUND`, `version: 0`, byte-identical to a wrong secret; one failure counted; never `invalid-argument` |
| Join key replay | `joinGame` commits; room code then released; retry same key before any sign-in; then sign in and retry again | first retry `ok:true, replay:true` with the same seat; second `NOT_FOUND`; no log line contains the key or its hash |
| Rejection `version` | identity-callable rejections with and without a game read (rate limit, unknown code, `NAME_TAKEN`) | every body has `version`; `0` without a game read, the decision version with one |
| `rejoin_fail_game` lock | 30 bad-secret `rejoin` calls (distinct IPs) for one gameId, then a correct secret | 31st call `RATE_LIMITED`; the correct secret is also `RATE_LIMITED` until 15 min pass; signed-in seats still work (API13) |

**Proven in #41 (over HTTP, Auth + Firestore + Functions emulators against the Node bundle).** The host rows: the email-link contract (send, cross-device redeem, single use, wrong email, a clean continue URL); `ensureHostProfile` created once by `hostProfile`, `createGame` and `listGamesByHost` with the same `createdAt` and no email; `createGame`'s six documents, host player under `hostId`, `inviteUrl = {APP_ORIGIN}/g/{gameId}`, same-key replay, a typed bad-name rejection and both create buckets at N+1; `listGamesByHost`'s caller-only rows, newest-first order, released code as null, keyset paging across a filtered deleting game and `limit: 51` as invalid-argument; `signOutEverywhere` idempotent with `tokensValidAfterTime` advancing and the 6th call RATE_LIMITED; and a seat/spectator/guest refused on all four with no domain write. The per-IP email bucket's production mapping is proven by `emailIpBucket`'s unit table (normalize, hash once, `email_ip` 20/h, no raw address) and H6's handler table; the emulator's blocking event carries no usable client IP in the suite, so the integration send does not assert a counter. The emulator loads the blocking export (Phase 0); real invocation on a real send and the effective GCIP deadline are not proven here.

**Proven in #43 (over HTTP, Auth + Firestore + Functions emulators against the Node bundle).** The six identity files in `functions/test-integration/identity/` cover V13-V23: rejoin (same uid, no view/aggregate write, uniform failures, malformed bodies, IP and game locks), reissue (old secret/session/token refused, new secret, unchanged version and view, `tokensValidAfterTime` advanced, `pushSubs` gone, before-first-sign-in, the same-second boundary, refusals, `reissue_uid` N+1), removal through the deployed `identityOutbox` trigger, `deleteGame` and the deployed `deletionRunner` (every collection empty, LOBBY leaver tombstone purged, host user intact, signed-out host refused, `delete_uid` N+1), `spectate` (the table, unknown/deleting, N+1), and the M4 exit demo from LOBBY to ENDED with joinGame-minted seats, a second device and a host reissue. Every body is strict-parsed with `sv`. **Not proven here:** real App Check enforcement, real custom-token signing, the deployed trigger/runner shapes (the merge `deploy-staging` proves the deployed shape only); trigger redelivery and the 540 s budget are not observed there either — the smoke never calls `deleteGame` or watches a trigger, so they stay unproven until the first real `deleteGame` on staging (or the M7 redrive); the disabled-user sign-in refusal on a real project (4.7's extended probe); the forged `X-Forwarded-For` probe (4.7, section 10.5); the client/server compatibility snapshot (4.7's `bun run test:compat`).

**Proven in #167 (over HTTP, Auth + Firestore + Functions emulators against the Node bundle).** `functions/test-integration/table-talk.test.ts` covers `setTableTalk` through the real `command` callable: strict payload refusals (unknown id, wrong type, extra payload key, missing emote) return `functions/invalid-argument`/`INVALID_REQUEST` before any aggregate version change; each of the eight catalog ids is accepted across two rounds (four seats each), the caller's view and every stored live view carry `players[].talk`; a second emote in the same round is `ALREADY_TALKED` with keys `ok, reason, sv, version` and no `detail`; the resolved `rounds/1` doc and aggregate `history` carry no talk; after `pickWinner` opens round 2 every stored live view has `talk: null`; and the game's subcollections gain no talk collection. **Not proven here:** the picker/bubbles/whitespace/announcement/a11y/reduced-motion and LLD 7 7.1a whitelist (6.11, untouched), real device/i18n, staging rollback/backfill of pre-rev-7 view docs, dedicated talk rate limiting, and no new Firestore rules proof (no rule changed).

**Proven in #40 (over HTTP, Auth + Firestore + Functions emulators against the Node bundle).** A scripted game: a verified-email host and three `seat:` sessions (custom tokens carrying `ep: 0`, seats written by the emulator-only `storeHarness` `testSeat` recipe) play `startGame` → every writer's `saveDraft`/`finishWriting` → submissions → `closeSubmissions` → `pickWinner` … → `endGame` to `ENDED`; every body parses `CommandResponseSchema` with `sv === CONTRACT_V`, the aggregate `version` never decreases, each viewer's `view.version` never goes backwards and never exceeds the aggregate it came from, and the phases include `WRITING`, `PLAYING` and `FINISHED`. The rows ticked by that suite and its smaller games: Auth missing; Wrong principal (a spectator's non-`castVote` is `NOT_AUTHORIZED`, `version: 0`, and `vote_uid` is spent); Cross-game seat; Revoked seat; Server-only command types; Version gate (before the body); Skew tolerance; STALE; STALE after ledger; Replay (serial and 8-parallel: one bump, identical `version`, one ledger doc, seven `replay:true`); Key reuse; Missing `expectedVersion`; Rate limit (a crafted `cmd_uid` counter at 600 denies with `retryAfterMs` and no write); Seat revoked detail; Rejection `version` (`0` for `NOT_AUTHORIZED`/`RATE_LIMITED`, the decision version for `STALE` and the Engine's guard-0 `INVALID_ARGUMENT`). The response is strict on every arm, and `bun run test:integration:logs` scans the run for the suite's `NAME-SENTINEL-*`/`CARD-SENTINEL-*` values. Not claimed here: real App Check enforcement, real custom-token signing (`signBlob`) and the deployed runtime shapes (staging/deploy); `shared NAT` and the remaining identity rows (#42/#44); `Non-leak equality`'s byte-for-byte pair (identity callables, #42); `Outcome mapping` and `Output strictness` stay unit (the StoreError table and the wrapper).

### 10.3 Registry tests (unit, `bun test functions/src/api`)

`REGISTRY` equals `functions/exports.json` for callables; every spec declares `allow` and `limits`; every `limits(...)` key builder returns no raw IP (hashed in `consume`, never in the spec); the pipeline order is asserted with a spy handler (a request failing step N never reaches step N+1). Landed in #12 (`functions/src/api/callable.test.ts`): registry keys equal the callable subset of `exports.json`, `allow` present, options and `__endpoint`, the auth-presence check and the `internal` mapping. Completed in #38: every spec declares `allow`, `limits`, `input`, `output` and `runtime`; `limits` builders return no raw IP (the ctx carries `ipHash`, not the address, and every registry builder's `raw` is checked); the gate (`v < MIN_V` before the parse, an unknown field stripped, `v > CONTRACT_V` accepted), the shape failure (paths only in the log), the rejection bodies, the `StoreError` table (also against the Store's own forced-ABORTED mapping, `functions/src/api/store-mapping.test.ts`), the strict output, the `api.done` fields and the seat cross-check each have a case; and a per-step spy proves a request failing at step N reaches no step after it. Completed in #39: `consume` with `NO_LIMITS` reads no secret and an empty salt fails closed, step 4 derives a 32-hex salted `ipHash` and never gives a builder the address, `ip.unresolved` fires only for an IP-keyed bucket (so `ping` and `gate` never trip it); a `#40`-shaped builder using `bucket()` works unmodified and every registry builder's `raw` carries no IP. The emulator `gate` probe proves the gate over HTTP against the bundle; since #39 its G3 case asserts that a callable with no buckets writes no counter, because the limiter now writes the counter collection. Completed in #40: the deployed callable set is exactly `{command, ping}` (the callable subset of `exports.json`); each callable's runtime shape and secret bindings are asserted on the registry entry and on the built `__endpoint` — `command` is 512MiB / 30 s / 20 / 40 with both salts, `ping` and the exported `gateSpec` are 256MiB / 10 s / 3 / 20 with none; `command`'s builder returns the §7.3 row (`draft_uid`, `vote_uid` or `cmd_uid`) with the caller's uid as its only key; and the real `defaultSeatGuard` is the one every game-scoped spec uses, with `rejectingGuards` still exported. `CommandResponseSchema`'s strict arms and the one-row `CALLABLES` are asserted in `packages/contracts/test/callables.test.ts`. **#41** adds the four host pairs' strict arms and the five-row `CALLABLES` (`packages/contracts/test/host.test.ts`), each host spec's `allow: ["host"]`, `RT.host` and both salts on the registry entry and the built `__endpoint`, and `beforeEmailSent`'s `us-central1` endpoint, 5 s timeout and both salts. The guard's fail-open/fail-closed table and `emailIpBucket` mapping are `functions/src/api/emailGuard.test.ts`; the ID1 principal table is `functions/src/api/principal.test.ts`. **#43** adds the four callables' shapes and both salts (`RT.rejoin`, `RT.spectate`, `RT.reissue`, `RT.delete`) to the registry and `__endpoint` tables, asserts the final 12-callable/15-export list, and pins `allow` per spec; `rejoin` and `spectate` have no `gameIdOf`. The pure rejoin/rotation/revoke/purge/subs/delete tables are `functions/src/identity/*.test.ts` and `functions/src/notify/subs.test.ts`.

### 10.4 Client/server compatibility test

1. **Schema diff gate** (`bun run test:compat`, every PR): regenerates JSON Schema for every request and response from the current `CALLABLES` and compares it with `compat/v{CONTRACT_V}.json` using the additive rules of 2.6: a request may gain optional properties only; no required request property added or removed; response and view properties may only be added (never removed or retyped); enum members may be added in responses and views, never removed anywhere; a failure is fixed by bumping `CONTRACT_V` and keeping an adapter, not by editing the snapshot. Snapshots are committed with the tag's `CONTRACT_V`.
2. **Old-client fixtures**: for each frozen version, recorded request fixtures (`compat/fixtures/v{N}/*.json`, one per callable and command type) are replayed against the current bundle in the emulator suite and must succeed (or return the same typed rejection); recorded response fixtures are parsed with the **old** loose schemas (kept in the snapshot) and must pass.
3. **Outdated-client path**: a build with `MIN_V` raised answers an old fixture with `CLIENT_OUTDATED` and the web test double shows the reload screen (Playwright, LLD 7).
4. **View skew**: a `ViewDoc` with `schema` above the client's `VIEW_SCHEMA` produces the hard block; a doc with extra fields renders.

**As built (#44).** Item 1 is `scripts/compat.ts`; its rules, generator options and per-version files are §2.6's. It runs as its own `verify` step (`bun run test:compat`) before `git diff --exit-code` (`scripts/ci-policy.test.ts` asserts the order); its unit half (`scripts/compat.test.ts`, CT1-CT19: CT13 covers `anyOf` and the `oneOf` a `z.discriminatedUnion` fixture generates, both sides; CT18 fails closed on a keyword the comparator does not implement; CT19 pins the response `items` removal; CT14 asserts the option object itself) is part of `bun run test`, and `test:policy` is deliberately unchanged: it is the lint/CI-invariant subset, while the gate needs the contracts package and the committed snapshot. A violation names the callable, the side (`request`/`response`) and the JSON path. The gate is read-only; the `git diff --exit-code` step is the second half of that proof. Item 2 is **deferred to the first release tag** (ruling 2): before v1 ships there is no old client and nothing to replay, so no `compat/fixtures/` exists yet; the tag that first ships `v1` owns it. Items 3 and 4 remain future (3 belongs to the first web release after `MIN_V` moves; 4 to LLD 7's skew handling). **5.12 (#136)** regenerated `compat/v1.json` for the new optional request `pack` and required view `pack`; the gate passed at `CONTRACT_V` 1. The gate is structural only: it cannot see that a handler ignores a newly added optional field, nor a narrowing `superRefine` (CT17's known gap).

### 10.5 Smoke (LLD 0 `scripts/smoke.ts`)

**As built (#44).** One run proves, on the deployed project:

- `ping` with an App Check token is `ok:true` on Node 22; the same call without a token is rejected with `unauthenticated`/`failed-precondition`.
- `lobbyInfo({v, target:{code}})` for one random valid 4-letter code with no game is `ok:true, joinable:false` with the token; the same call without a token is rejected. The code is random so a real game cannot collide and the `code_code` bucket does not accumulate, and the unit test draws three runs and requires distinct codes (a hard-coded code fails it); the body is exactly `{v, target:{code}}`.
- The forged-`X-Forwarded-For` probe of §7.2: 12 `rejoin` calls on one random absent game id, each with a different forged leftmost entry, made with the App Check token and a 22-character base64url secret (so the hash path runs). Calls 1-11 answer `NOT_FOUND`; call 12 answers `RATE_LIMITED`. A call before the 12th that is already `RATE_LIMITED` — a residual count from an earlier run within the hour, or shared-runner traffic — is one `inconclusive` line naming that possibility and does not fail, because only the 12-call boundary proves the assumption; a 12th `NOT_FOUND` or any unexpected code fails, and the 12th `NOT_FOUND` message names the last-entry assumption and the alternative (the front end did not append). Side effect: the probe locks the runner's IP bucket for an hour.
- The signer-gated identity probe, only when `SMOKE_IDENTITY_SIGNER` names the signing service account (`fn-runtime`): assemble a custom token for a fresh `smoke-<uuid>` uid with `{ep: 0}` and have IAM `signBlob` sign it through the ambient keyless credential; sign in through the project's web API key **with the App Check token's `X-Firebase-AppCheck` header** (Identity Toolkit is App Check-enforced on staging, LLD 0 V7; without a token — the debug-token exchange failed — the probe logs a skip line rather than sign in tokenless); assert the ID token's `ep` claim is `0`; disable the user through the Auth admin REST API; assemble and sign a **fresh** token and assert that sign-in is refused with `USER_DISABLED`; delete the user and look it up absent, in a `finally` that runs once a sign-in has been **attempted**, so a 2xx without an `idToken`, a dropped connection or a later failure all still delete the account (deleting an absent uid is a no-op). A failed delete fails the run with the uid redacted. Without the variable the probe logs `identity probe: skipped (SMOKE_IDENTITY_SIGNER unset)` and the run does not fail. Side effect: one real Auth user is created and irreversibly deleted per run. The custom token's header is `{alg: RS256, typ: JWT}` with no `kid`, matching firebase-admin's `FirebaseTokenGenerator` (the header is signed before IAM returns the key id); the probe asserts `signBlob` returned a key id but does not insert it.
- Every declared query (LLD 3 section 4) still runs with `limit 1` through the Firestore REST `runQuery`; `listGamesByHost` included.
- An App Check debug token is minted, registered and deleted when `APPCHECK_DEBUG_TOKEN` is unset; the token is exchanged for a real App Check JWT before any call.

**Not proven until the merge run of `deploy-staging`:** the probes themselves against a real front end, the real `signBlob` mint and disabled-user refusal, App Check enforcement, and the declared indexes. The IAM binding and `SMOKE_IDENTITY_SIGNER_STAGING` are operator actions after the merge (`provision-staging.sh iam`; `verify-staging.sh` V8 asserts the binding once the variable is set).

## 11. Invariants

### 11.1 HLD A1 to A4

| # | Mechanism | Tests |
|---|---|---|
| **A1** every request resolves to exactly one `Principal` or is rejected before any other component | Steps 2 and 5 of the pipeline; `principalOf` is total (LLD 4 ID1); handlers receive `principal` and cannot run without it; `guest` only where `allow` says | auth-missing, wrong-principal rows of 10.2; pipeline-order spy test |
| **A2** commands authorized by role in the game, not client claims | No role field exists in any request schema; `toActor` carries `uid` only; the Engine's `actorRole` decides; spectators limited to `castVote`; server-only commands unreachable (API4) | no-authority-fields test; wrong-principal rows; Engine E1 matrices |
| **A3** responses contain only Projector output or an explicit DTO | Strict output schemas parsed on every response (API8); views come from `makeProjector` and are re-parsed with `GameViewSchema`; non-game callables return named DTOs | output-strictness and sentinel rows |
| **A4** join and sign-in endpoints rate-limited per IP and per code | Section 7.3 buckets; `beforeEmailSent` for email sends where available (8.1); sign-in beyond that is Firebase's | Rate-limit rows; shared-NAT row; LLD 4 ID11 |

### 11.2 New API invariants

| # | Invariant | Mechanism and tests |
|---|---|---|
| **API1** | Every deployed callable is registered through `defineCallable` with an explicit `allow`, `limits`, `runtime`, and `enforceAppCheck: true`; `REGISTRY`, `exports.json` and the bundle's exports agree | Registry tests (10.3); LLD 0 check-bundle; lint P12 |
| **API2** | The pipeline order of 4.1 is fixed: no handler runs before auth presence, version gate, parse, rate limit and principal resolution; the only Firestore reads before the limiter are none | Spy-handler order test; emulator read-count assertion for a malformed request (zero reads) |
| **API3** | Every response body is one arm of a strict schema; `detail`, when present, belongs to `DETAIL_BY_CODE[reason]`; `HttpsError` messages are fixed strings; no response or error echoes request values | Output-strictness, error-closure, non-leak equality tests |
| **API4** | `command` accepts exactly the 16 client command types; `createGame`, `join`, `deleteGame`, `importDeck`, `markReminded` are unreachable through it; a spectator principal can send only `castVote` | Server-only-type rows; type test on `ClientCommandType` |
| **API5** | `(actor, idempotencyKey)` is applied at most once per game; a replay returns the original `version` and the caller's current view; reuse of a key with a different command is an error and applies nothing | Replay, STALE-after-ledger and key-reuse rows (with LLD 3 ST3) |
| **API6** | `expectedVersion` is required for the five round commands and only ever passed through untouched; the ledger is consulted before `STALE` | Schema test; STALE rows |
| **API7** | Limits are consumed before any lookup that differentiates cases; multi-bucket consumption is atomic; counters hold only keyed hashes and expire; a locked bucket denies without incrementing | Limiter tests (7.4); no-raw-values scan |
| **API8** | Every success body is strict-parsed before it leaves; an unparseable body is an `internal` failure, never sent | Output-strictness row |
| **API9** | Within a `CONTRACT_V` changes are additive; `v < MIN_V` yields `CLIENT_OUTDATED` before body parsing; every body carries `sv`; a view schema above the client's is detected client-side | Compat gate, outdated-client and view-skew tests |
| **API10** | Logs and errors never contain bodies, idempotency keys (nor the join key hash), command payload ids, tokens, secrets, raw IPs, emails, room codes, names or card text | Sentinel scan (LLD 0 P19) extended with idempotency keys and fingerprints |
| **API11** | Rejections are never thrown or classified as failures; failures never carry an `ErrorCode` body; retryable failures are distinguishable from definitive ones by `HttpsError` code | Outcome-mapping row; classification test on logs |
| **API12** | `@dc/contracts` depends only on zod and runs in Node and browsers with no Node, Bun or Firebase import | Isolation test; lint P5 |
| **API13** | `rejoin_fail_game` is a deliberate, bounded DoS: an invite holder can lock new-device rejoin for one game for 15 min, never affecting signed-in seats or other games; the lock expires by itself | `rejoin_fail_game` lock row |
| **API14** | Caps and text limits have one source: `MAX_TOTAL_JOINS`, `MAX_VOTES`, `TEXT_LIMITS` are exported from contracts and imported by Engine and web; `join_cap`, `vote_cap`, `seat_revoked` are in `DETAIL_BY_CODE`; `registerPush` inputs are shape-checked per LLD 6 2.2 | Limits-export, push-schema, seat-revoked rows |
| **API15** | A replay of `deleteGame` is `NOT_FOUND`, never `replay:true`; the client treats it as success | `deleteGame` row |

## Open questions / conflicts

1. **`callable()` vs `defineCallable`. Resolved (C-CALLABLE).** The wrapper is `defineCallable` in `functions/src/api/callable.ts`; `callable` is a deprecated alias from the same file. LLD 0's lint exception, file tree and P12 move to this path and name and list `allow`, `limits`, `gameIdOf`, strict output parsing and `sv` (L0 aligns).
2. **`idemKey` vs `idempotencyKey`.** HLD 4.2 and this LLD use `idempotencyKey` on the wire; LLD 4's `JoinInput` writes `idemKey`. Resolved (C-IDEM) to `idempotencyKey` for every request and handler; `idemKey` remains only an internal Store field name. LLD 4's `JoinInput` and handler code take the one-word change.
3. **Client IP.** LLD 4 conflict 11 assumed `rawRequest.ip`. This LLD uses the last `X-Forwarded-For` entry (adjustable `TRUSTED_HOPS`) and skips per-IP buckets when unresolved. The forged-header smoke probe is built (#44, section 10.5) and is designed to resolve it, but this conflict stays **open** until the merge `deploy-staging` smoke passes at the first staging deploy; if the assumption is false, the derivation changes in one function.
4. **`code_ip` semantics differ from LLD 4's table.** LLD 4 says 30/h "all lookups" (shared by `lobbyInfo` and `joinGame`). Here hits are refunded, so the bucket counts misses. Rationale: a household of 10 would otherwise consume 20 of 30 and two games a night would lock them out. Guessing economics (LLD 4 8.3) are unchanged to within `1 - p` where `p` is about 0.001; the extra hit load is bounded by `join_ip`, `join_game_code` and `code_code`. Resolved: LLD 4 8.3 adopts "counts misses, refunds hits" (fix plan).
5. **Logger fields.** LLD 0's typed field set lacks `callable`, `principalKind`, `clientV`, `replay`, `bucket`, `retryAfterMs`, and the events `api.done`, `api.detail.stripped`, `ip.unresolved`. LLD 0 section 9 adds them (plus `rowId`, `kind`, `recipients`, `devices`, `eventToFcmMs`, `result` and the `api.*`/`notify.*` events), and its `outcome`/`reason` description allows the log-only reasons of section 9. Open until LLD 0 lands.
6. **Engine additions requested.** (a) **Resolved (C-CAPS, LLD 1 7.1):** `join_cap` (`totalJoins >= 50`, `ROOM_FULL`) and `vote_cap` (`votes.length >= 1500`, `VARIANT_UNAVAILABLE`) with those exact `detail` strings, constants imported from contracts; (b) `Rejection.detail` strings enumerated closed in `DETAIL_BY_CODE`; any new detail in the Engine must be added here first (error-closure test fails otherwise); (c) the Engine to import `Command`, `ClientCommand`, `ErrorCode` and the enum tuples from `@dc/contracts`; (d) `updateSettings.patch` for nested `variants`/`spectators`: resolved, LLD 1 replaces them, does not merge (fix plan 15); the contract sends them whole (conflict 10).
7. **HLD 4.3 amendment.** The taxonomy gains `NOT_PLAYABLE`, `INVALID_ARGUMENT`, `VARIANT_UNAVAILABLE` (adopted from LLD 1) and the gate-only `CLIENT_OUTDATED`. HLD sections 4.2/5 also need: `v`/`sv`, the separate `createGame`/`deleteGame` callables, and `replay`.
8. **Replay response (resolved).** Replay returns original `version` and the caller's current view, so `version` can be below `view.version` (LLD 3 conflict 10, LLD 2 8.4). Documented as part of the contract; LLD 7 orders by `view.version`.
9. **`hostProfile`.** LLD 4 creates `hosts/{uid}` lazily inside `createGame` and `listGamesByHost`. A `hostProfile` bootstrap callable is added here because the task lists a host profile callable and the client benefits from a server-verified post-sign-in call; it can be dropped without effect on the rest. **Built in #41** (`functions/src/identity/host.ts`), with all three creating call sites sharing `ensureHostProfile` and returning the original `createdAt`.
10. **Settings patch.** LLD 1 types `patch: Partial<Settings>`; whether nested objects merge is unspecified. The contract requires complete `variants` and `spectators` objects when present, which behaves the same under either reading.
11. **Edge validation vs Engine ranges.** `WIRE_TEXT_MAX` (400 UTF-16 units) and `WIRE_DRAFT_MAX` (40) must stay above the Engine's limits, including a late joiner's `writeTarget`, which can exceed 10 red (LLD 1 9.4). `CardId` alphabet was left open by LLD 1 ("base-32"); the regex accepts `a-z0-9`.
12. **Game existence oracle.** A spectator-level caller can distinguish a real game (`NOT_AUTHORIZED`) from an unknown one (`NOT_FOUND`) through `command`. Ids are 119-bit unguessable and the ids are already in every invite link; accepted. Making both `NOT_FOUND` would break the Engine's guard order.
13. **`pushSubs` keyed by `{uid}_{gameId}`** (LLD 3, tech-stack) allows one FCM token per seat per game; a player with two devices (rejoin on a second phone, LLD 4) would overwrite the first. `registerPush` takes an optional `deviceId` so LLD 6 can switch to an array or `{uid}_{gameId}_{deviceId}` without a contract change. **Resolved by LLD 6 section 2:** doc id stays `{uid}_{gameId}` with a `devices` map keyed by `deviceId` (max 5); the `deviceId`/`fcmToken` constraints are in 3.3. LLD 6 owns membership validation inside `registerPush`.
14. **Runtime option support. Resolved (issue #6, proven in #15).** `cpu: 1` with `memory: 256MiB`, `concurrency: 80`, `consumeAppCheckToken: false`, `enforceAppCheck: true` and a `minInstances` param (`COMMAND_MIN_INSTANCES`) deploy on the pinned `firebase-functions` 7.4.0: the deployed functions report exactly that shape (`256Mi`, `cpu: 1`, `maxInstanceRequestConcurrency: 80`, `minInstanceCount: 0`, `serviceAccountEmail: fn-runtime@deepcuts-staging.iam.gserviceaccount.com`). One correction, corrected again by #87: `serviceAccount` is `fn-runtime@{{ params.PROJECT_ID }}.iam.gserviceaccount.com`, resolved by the CLI to the full email; the earlier `fn-runtime@` form reached the functions API but is passed verbatim to Secret Manager's `setIamPolicy` once a function binds a secret, which rejects it (400 `Invalid service account (fn-runtime@)`). A bare `"fn-runtime"` still makes the CLI drop the function with an empty error message. `minInstances: 1` on prod `command` adds a small fixed monthly cost; revisit after measuring.
15. **Preview channels. Resolved (issue #8).** Decision #8 accepted LLD 0 conflict 1: previews call staging functions from `main`. The `v` gate (proven by #38's emulator `gate` probe) and the additive-only rules of 2.6 make a web preview newer than staging safe for compatible changes; a breaking contract change cannot be previewed end to end until `CONTRACT_V` handling is deployed to staging first.
16. **Hot counter documents.** A shared-NAT burst (10 joins at once) writes `join_ip` ten times within a second, above Firestore's ~1 write/s/document guideline. Transactions retry and the burst is short, so it is accepted; if contention shows in `txn.retry`-like metrics for `consume`, shard the counter (not designed here).
17. **Per-email `beforeEmailSent`. Resolved (issues #7 and #41).** The pinned `firebase-functions` 7.4.0 supports `beforeEmailSent`, the deploy accepts it and the CLI registers it in Identity Platform (`blockingFunctions.triggers.beforeSendEmail`). #41 builds it in `us-central1` (the default is `us-east1`) with both limiter salts; the Phase 0 spike proved the Functions emulator loads a blocking export, and H6 proves the handler's fail-open/fail-closed table with an injected limiter. The pinned event has no recipient address, so only `email_ip` is applied and `email_addr` is removed (8.1). Whether Identity Platform invokes it on a real email-link send is still unproven: the first staging deploy and the LLD 4 §13 probe. Deleting it leaves the Identity Platform registration behind (clear it with a `blockingFunctions` PATCH).
18. **Timeout vs transaction time.** The 30 s function limit is shorter than the Store's worst case of 8 pessimistic-lock attempts under heavy contention; the outcome on timeout is "unknown", resolved by same-key retry. If contention metrics show timeouts, reduce `maxAttempts` or raise the limit.

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 0 Platform | `defineCallable`/`callable` (P12), `functions/exports.json` entries for every callable plus `beforeEmailSent`, the reserved callable names of 3.1 (not guarded yet), runtime options per callable (3.2), params (`COMMAND_MIN_INSTANCES`, `TRUSTED_HOPS`, limit numbers), `lobbyInfo` as the smoke target, metric and alert definitions of section 9, `contracts` package rules (zod only, Node and browser) | Logger fields and events of conflict 5; `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT`, `SEAT_DERIVATION_KEY` bound per function; `rateLimits` TTL policy; emulator `clock()` and `faults` (P9); App Check enforcement per callable plus the smoke test; support for the runtime options in conflict 14; Identity Platform for the blocking function |
| 1 Engine | Authoritative zod for every client command payload; exported `Command`, `ClientCommand`, `ErrorCode`, enum tuples, `MAX_TOTAL_JOINS`, `MAX_VOTES`, `TEXT_LIMITS`, `DETAIL_BY_CODE`; the envelope-to-command mapping `toEngineCommand`; `RATE_LIMITED` produced only here | `decide` unchanged; `join_cap` (`totalJoins`) and `vote_cap` checks (conflict 6, resolved); `Rejection.detail` strings within `DETAIL_BY_CODE`; types imported from contracts; `expectedVersion` semantics of LLD 1 5.3 step 3 |
| 2 Projector | `GameViewSchema`, `ViewDocSchema`, `RoundDocSchema` (strict) and loose twins; strict re-parse of the response view (API8); enum equality tests | `project` returns the contracts `GameView`; field-for-field fidelity of the LLD 2 4.2 text to the schema; `PROJECTOR_REV` bumps on content change; `makeProjector(next)(viewerFor(...))` result in `CommandOutcome.view` |
| 3 Store | A single caller of `runCommand` per command, with `meta.fp`; `createGame` and `deleteGame` callables around LLD 3 6.1 and 6.4; `listGamesByHost` handler over the declared query; the `StoreError` to `HttpsError` table; limiter stored under `rateLimits` | `CommandOutcome` as in 5.1 (including `meta` echo and `replay`); `StoreError` kinds and `fp`-compatible `meta` (<= 1 KiB); ledger-before-`STALE`; `listGamesByHost` query and index; `rateLimits` TTL (ST11); `AGGREGATE_TOO_LARGE`/`TOO_MANY_WRITES` kept as failures |
| 4 Identity | Pipeline calling `principalOf` then `assertSeatLive`; `allow` lists per callable (3.1); schemas and callables for `joinGame`, `lobbyInfo`, `rejoin`, `spectate`, `reissueRejoinLink`, `signOutEverywhere`; `limits.consume/refund/fail`; section 7.3 buckets including LLD 4's numbers; `beforeEmailSent` | `principalOf`, `toActor`, `assertSeatLive`, `ensureHostProfile`, deterministic join minting, handlers that return bodies or throw `RejectionError` (`reject()` is the throwing form of a body); LLD 4's acceptance of conflicts 2 and 4; `deleteGame` session recheck (ID12) called from the `deleteGame` handler |
| 6 Notifications & Scheduler | `registerPush`/`unregisterPush` request and response schemas, auth (seat or host), limits (`push_uid`); the Scheduler is not a client and uses `{kind:"system"}` with `markReminded`, which is not in the client envelope | Storage and membership validation behind `registerPush` (device model, conflict 13); `Notifications.registerSubscription`/`unregisterSubscription` signatures taking `(uid, gameId, fcmToken, deviceId?)`; no card text in push (N2) |
| 7 Web Client | Typed `call()` helper generated from `CALLABLES`; `CONTRACT_V`/`sv`/`VIEW_SCHEMA` handling rules (2.6); retry table (6.5); key generation rules (6.3); `expectedVersion = view.version` rule (6.2); loose view schemas; default branches for unknown enums; error rendering per code and `detail` | Sends `v` on every call; serializes and debounces `saveDraft`; persists keys until a definitive answer; hard-block screen for `CLIENT_OUTDATED` and unknown `ViewDoc.schema`; soft banner on `sv` above its own; submits code and name together to `joinGame`; treats `deleteGame` `NOT_FOUND` as success; orders view snapshots by `(version, viewsRev)` and command responses by `view.version`; keeps the `joinGame` key only in `sessionStorage` until the response is persisted, never logged (6.3); initializes App Check before any call or listener |
