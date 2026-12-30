# Deep Cuts: LLD 5, Command API & Contracts

Status: Built: contracts, callables, the request pipeline, errors, `command`, the rate limiter, observability and tests (sections 1–11). Designed only: `registerPush` and `unregisterPush` (sections 2–4, 7, 10) (M7); vote and variant commands behind their schemas (sections 2, 3, 6, 8) (M8); the Auth email-volume alert (section 8) (no milestone).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1), [02-view-projector.md](./02-view-projector.md) (LLD 2), [03-game-store.md](./03-game-store.md) (LLD 3), [04-identity-sessions.md](./04-identity-sessions.md) (LLD 4). Specifies callables, `packages/contracts`, pipeline/`defineCallable`, `command` handler, rate limiter, observability and tests. LLDs 0-4 names/types unchanged; HLD A1-A4 kept; new ones **API1 onward**. "Must" statements testable. Code in `functions/src/api/` and `packages/contracts/`.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Rejection vs failure | Domain **rejection** = HTTP-success `{ok:false, reason, ...}`; gates (no auth, bad shape, outdated) and infrastructure **failures** = `HttpsError`s | HLD 4.2; "game said no" vs "system broke"; retry differs |
| Create/delete games | Separate `createGame`/`deleteGame`; `command` rejects `createGame`, `join`, `deleteGame`, `markReminded` at schema | Need no aggregate, host-only principal, Auth check (`deleteGame`), own limits/ledgers (LLD 3 6.1, 6.4) |
| Wire names | `idempotencyKey` on wire (HLD 4.2); `idemKey` internal Store name | One name; conflict 2 |
| Request schemas | Non-strict (`z.object`, unknown keys stripped), except strict `setTableTalk` payload (`z.strictObject({emote})`, 2.4). **Server response/view strict** (`z.strictObject`, PJ2); client lenient | Deploy-skew compat vs fail-closed redaction; closed talk catalog |
| Version signal | `v` request, `sv` response, `ViewDoc.schema`/`viewsRev` docs | 2.5 |
| Rate limiter | Fixed window, transactional bucket counter, hashed keys, lockout, TTL | 7 |
| `consumeAppCheckToken` | Not adopted; `enforceAppCheck: true` every callable | LLD 4 conflict 13 resolved |
| Deck callables | Schemas in [LLD 8](./08-deck-library.md); `saveCard`/`editDeck` ship in 10.4 and `startClaim`/`previewClaim`/`claimCards` in 10.5; all five pairs are in `CALLABLES` | M10 |

## 2. `packages/contracts`

### 2.1 Layout and build

```
packages/contracts/
  package.json         # "@dc/contracts"; exports { ".": "./src/index.ts" }; dependency: exact zod 4.x only
  tsconfig.json        # lib ["ES2023"], types [] (LLD 0 section 5)
  src/
    index.ts           # only public entry; re-exports all below
    version.ts         # CONTRACT_V, MIN_V, view SCHEMA constants
    ids.ts             # GameId, PlayerId, CardId, Uid, IdempotencyKey schemas/regexes
    limits.ts          # MAX_SEATED, MAX_TOTAL_JOINS, MAX_VOTES, deck caps, text caps
    deck.ts            # DeckId/Ticket/cardKey, DeckDoc/SavesDoc types, deck/claim request/response schemas (LLD 8)
    errors.ts          # ERROR_CODES, REJECTION_DETAILS, DETAIL_BY_CODE, RejectionSchema, GATE_REASONS
    settings.ts        # command-patch settings pieces (2.4); view.ts has strict/loose public copies pinned by `contracts/test/view.test.ts`
    talk.ts            # TALK_EMOTES (eight literal ids), TalkEmoteSchema, TalkEmoteId; no free-text/slug/label map
    commands.ts        # payload schemas, CommandEnvelopeSchema, toEngineCommand, SERVER_ONLY_COMMANDS, command types
    view.ts            # GameView/ViewDoc/RoundDoc schema factories (strict/loose), enum tuples, DraftSchema
    callables.ts       # request/response schemas, CALLABLES
    json-schema.ts     # pinned z.toJSONSchema wrapper for compat gate (build-time, not a wire type)
  test/                # schema, compat, fixture tests (bun:test)
  compat/              # frozen JSON-Schema snapshots per CONTRACT_V, compared by `bun run test:compat`
```

- All sixteen shipped v1 pairs in `callables.ts` (the eleven earlier rows plus `saveCard`, `editDeck`, `startClaim`, `previewClaim` and `claimCards`). `compat/v1.json` written only by `bun run contracts:snapshot`; tests in `test/` (`tsconfig.test.json`). Consumed as TS source (LLD 0 section 3), never built separately (`functions` bundles, Vite compiles for `web`); types from `z.infer`, no duplicate wire types.
- Dependency **zod only** (4.6.7, `bun.lock`); no `firebase*`/`node:*`/`bun*`/`@dc/*` (LLD 0 P5), no `Date`/`crypto`/`fetch`. Runs unchanged in Node 22/browsers; Playwright `evaluate` smoke and Node 22 run deferred to #45; isolation asserted by dependencies + source scan.
- `index.ts` exports **values** and **types**; no exported I/O.

### 2.2 Identifiers, caps, versions

```ts
// ids.ts
export const GameIdSchema   = z.string().regex(/^[A-Za-z0-9]{20}$/);
export const PlayerIdSchema = z.string().regex(/^p_[a-z2-7]{8}$/);          // alphabet ratified by LLD 4 2.1
export const CardIdSchema   = z.string().regex(/^c_[a-z0-9]{10}$/);         // LLD 1 says "base-32"; accept a-z0-9 so an alphabet choice cannot break old clients (conflict 11)
export const IdempotencyKeySchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);  // lowercase UUIDv4
export const RoomCodeSchema = z.string().trim().toUpperCase().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/);   // alphabet from LLD 3 2.4

// limits.ts: DoS guards at the edge; the Engine remains the semantic authority (X1, M-rules)
export const VIEW_DOC_BUDGET_BYTES = 64 * 1024, VIEW_DOC_MAX_BYTES = 512 * 1024;   // PJ14; the cap is enforced inside the Engine's fanOut
export const MAX_SEATED = 10, MAX_TOTAL_JOINS = 50, MAX_VOTES = 1500;      // last two are Engine-enforced via totalJoins and votes.length (section 8.2)
export const TEXT_LIMITS = { name: 24, card: 80, pitch: 140 } as const;     // code points; the Engine's semantic limits; LLD 7 imports it for input maxlength and counters
export const WIRE_TEXT_MAX = 400;     // UTF-16 units per card/name/pitch string at the edge; deliberately above every TEXT_LIMITS value
export const WIRE_DRAFT_MAX = 40;     // strings per color in saveDraft, and per shared list at the edge; Engine cap is writeTarget / SHARE_CAP
export const MAX_DECKS = 20, MAX_DECK_CARDS = 500, MAX_HELD_CARDS = 100, SHARE_CAP = 10;   // LLD 8 section 2; handlers/Engine enforce
// deck.ts
export const DeckIdSchema = z.string().regex(/^[A-Za-z0-9]{20}$/);   // 20-char alphanumeric deck id
export const TicketSchema = z.string().min(1).max(WIRE_TEXT_MAX);    // opaque claim ticket, bounded at the edge
export function cardKey(text: string): string;                        // NFC, trim, collapse whitespace, lowercase; no leet fold (LLD 8 section 2)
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

Every rejection body has `version`. `ALREADY_TALKED` = closed 15th code (second `setTableTalk` same round/epoch), no `detail`, additive within `CONTRACT_V` 1. Identity callables send decision version when a game was read, else `0` (rate limits, unresolved codes, uniform `NOT_FOUND`, principal refusals). `RATE_LIMITED` API-only; `CLIENT_OUTDATED` is a gate answer, not `ErrorCode`.

### 2.4 Command envelope and payloads

**Not built (M8).** The Engine handlers for `writeIn`, `redraw` and `castVote`: their schemas parse, and the Engine answers `INVALID_ARGUMENT`.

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
  env("saveDraft",         { red: z.array(Text).max(WIRE_DRAFT_MAX), green: z.array(Text).max(WIRE_DRAFT_MAX), shared: z.array(Text).max(WIRE_DRAFT_MAX).optional() }),
  env("finishWriting",     {}),
  env("confirmSubmission", { cardId: CardIdSchema, pitch: Pitch }, true),
  env("writeIn",           { text: Text, pitch: Pitch }, true),
  env("redraw",            {}),
  env("closeSubmissions",  {}, true),
  env("pickWinner",        { submissionId: CardIdSchema }, true),
  env("passJudging",       {}, true),
  env("castVote",          { round: z.number().int().positive(), submissionId: CardIdSchema }),
  env("setTableTalk",      { emote: TalkEmoteSchema }, false, true),   // the one strict payload
  env("endGame",           {}),
]);
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;
export type ClientCommandType = CommandEnvelope["type"];
export const SERVER_ONLY_COMMANDS = ["createGame", "join", "deleteGame", "markReminded"] as const;

// SettingsPatchSchema: targetOverride int 2..10 | null; profanity "on"|"off"; pack "family"|"adult"; variants and spectators as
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
| `saveDraft` | `{red[], green[], shared?[]}` — absent `shared` leaves the stored list unchanged, `[]` clears; edge max `WIRE_DRAFT_MAX`, Engine guard 7 `SHARE_CAP`/duplicate `cardKey` and guard 8 Moderation of red then green then shared (LLD 8 section 5.1) | optional, ignored |
| `castVote` | `{round, submissionId}` | optional, ignored |
| `setTableTalk` | `{emote}` — strict: one of the eight contracts `TALK_EMOTES` literals; no other payload key | optional, ignored |
| `confirmSubmission` | `{cardId, pitch?}` | **required** |
| `writeIn` | `{text, pitch?}` | **required** |
| `closeSubmissions`, `passJudging` | `{}` | **required** |
| `pickWinner` | `{submissionId}` | **required** |

**Table talk (only strict payload).** `TALK_EMOTES` (`talk.ts`) = eight literal ids (`Ha!`, `Nice`, `Ouch`, `Hmm…`, `Hurry up`, `Good luck`, `Wow`, `GG`); no free-text/slug/label map. `setTableTalk` = `z.strictObject({ emote: TalkEmoteSchema })`: bad id/type/missing/extra key → `invalid-argument`/`INVALID_REQUEST` before handler/write; envelope non-strict. Talk changes only add enum members.

Command schemas strict only; server-only commands are plain types (`ServerOnlyCommand`), `SERVER_ONLY_COMMANDS` disjoint from envelope types, union = LLD 1 section 7 list. `ClientCommand` = flattened envelope + optional `expectedVersion`; `Command = ClientCommand | ServerOnlyCommand`; server-only shapes carry `expectedVersion?`. Required five = LLD 1 5.3 step 3 `STALE` commands. Exports: `Command`/`ClientCommand`/`ErrorCode`/server-only; Engine imports.

### 2.5 `GameView`, `ViewDoc`, `RoundDoc`

LLD 2 section 4.2 and 7.1 are normative for every field name, nullability and meaning; this LLD owns the zod. The schemas are built by a factory so the server gets strict and the client gets lenient parsing from one definition:

```ts
// view.ts (the file is the reference for every field, LLD 2 4.2 and 7.1 for meaning)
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

- **Types.** Strict inferred; loose `WidenEnums` makes `phase`/`status`/`turn`/`profanity`/`pack`/`reason`/`talk` `string` (nullable keeps `null`), discriminators literal. `PublicSettings` leaf; `DraftSchema`/`Draft` strict with optional `shared?: string[]` (LLD 8 section 5.1); loose draft region accepts it optionally and unknown keys (2.5). Enum tuples (`PHASES`/`PLAYER_STATUSES`/`ROUND_PHASES`/`YOU_TURNS`/`DEPARTED_REASONS`) each `...Schema`+type; `PlayerPublic.talk`: strict `TalkEmoteSchema.nullable()`, loose `en(...).nullable().default(null)`; `RoundDoc` no talk key.
- **Null/numbers.** `ViewDoc.draft`/`draftSeq`/`PlayerView.host` omitted; empty fields `null`; `draft` nullable. Counts/`version`/`viewsRev`/`generatedAt`/`resolved`/`score`/`votes`/`joinOrder` ≥0; `round.number`/`target`/`podium.round`/`RoundDoc.round` >0; `podium.rank` 1-3; `myVotes` keys `/^[1-9][0-9]*$/`; `fanOut` 512 KiB cap (PJ14); `roomCode` uses `ROOM_CODE_RE` untransformed; `ViewDoc.version == view.version`; `enabled == false` iff `view == null`.

**Loose-schema rule (LLD 7 open question 21).** Unknown keys accepted (`looseObject`); every enum position (`phase`, `status`, `turn`, `profanity`, `pack`, departed `reason`, `pause.cause`, `players[].talk`, later via `en()`) parses as `z.string()`. Server schemas closed. `audience`/`schema` exact; loose failure = "Update needed" (LLD 7 4.1).

- Enum tuples `as const`; pack enum in `settings.ts`. Engine literal types equal tuples (`contracts-view-enums.test.ts`, `Equal<>` + exhaustive maps, LLD 2 11.6 `_d`); Engine imports `ErrorCode`.
- `project()` returns contracts `GameView` (unlisted field = compile error); strict parse (PJ2) runtime half; tests assert `JSON.parse(JSON.stringify(game))` fails `GameViewSchema`.
- **Unknown enums.** View-enum `switch`es default to "update needed" (2.6); additions additive, removals/renames breaking.

### 2.6 Versioning and compatibility

Client and server deploy at different times (functions first, then Hosting, LLD 0 P16; previews run new web against staging `main`, LLD 0 conflict 1; phones cache old bundles), so the server is newer in production:

| Mechanism | Rule |
|---|---|
| **`v` (request)** | Request carries `v = CONTRACT_V`. `v < MIN_V`: `HttpsError("failed-precondition", "CLIENT_OUTDATED", { reason: "CLIENT_OUTDATED", minV, sv })` **before** body parse. Higher `v` served normally; unknown fields stripped |
| **`sv` (response)** | Every body carries `sv = CONTRACT_V`; `sv > CONTRACT_V` shows non-blocking "new version, reload" banner + service worker update (LLD 7) |
| **Hard block** | `CLIENT_OUTDATED` or `ViewDoc.schema` > client `VIEW_SCHEMA`: full-screen "reload to continue", stops calls; reload fetches new bundle (Hosting `no-cache` for `index.html`/`sw.js`, LLD 0 section 4) |
| **Additive-only in a `v`** | Allowed: new optional request fields; new response/view fields (lenient clients); new callables; new `ErrorCode`/enum values (default branches). Forbidden without bump: removing/renaming, making optional required, changing type, narrowing accepted set, changing meaning |
| **Breaking request/response** | Bump `CONTRACT_V`; one release accepts both (`MIN_V` old, adapter on `input.v` in `functions/src/api/compat/`), then raise `MIN_V` |
| **Breaking view (`ViewDoc.schema`)** | One doc/viewer, no dual serve: (1) web parses N and N+1; (2) server writes N+1 + `rebuildViews` (LLD 3 6.5, bumps `viewsRev`); (3) drop N. Old clients hard-block |
| **`PROJECTOR_REV`** | Content change within a schema (LLD 2 8.2), not compatibility; golden change needs bump + pin in `privacy-test/rev-pins.json` (`rev.test.ts`) |

Compat gate (10.4) enforces additive rules from frozen `compat/v{N}.json` per `CONTRACT_V`; a bump commits the new file (missing fails naming `contracts:snapshot`), higher files fail; `contracts:snapshot` sole writer (byte-idempotent), `test:compat` read-only. Bodies: zod 4.6.7 `z.toJSONSchema` draft 2020-12, `unrepresentable: "throw"`, `reused: "inline"`, request input/response output, sorted keys.

Comparison is **byte-identical**. `anyOf`/`oneOf` **side-aware**: request may gain an arm if old arms fit new; response may not gain an arm, each new arm fits an old one. Response array/record losing `items`/`propertyNames` is removal. Unimplemented keywords (`allOf`, `not`, `prefixItems`, `if`, `patternProperties`, `$ref`, `$defs`, tuple `items`) fail naming callable/side/path.

`ping` exempt (`EXEMPT_CALLABLES`), absent from `compat/v1.json`. Responses may add properties under `additionalProperties: false`; client parses leniently (`CommandResponseLooseSchema` for `command`, `LOOSE_RESPONSES` else, LLD 7 5.1; neither in `CALLABLES`).

## 3. Callable reference

All callables: region `us-central1`, service account `fn-runtime` (both from `setGlobalOptions`, LLD 0), `enforceAppCheck: true`, wrapped by `defineCallable` (section 4), exported by name from `functions/src/index.ts` and listed in `functions/exports.json`. Principal kinds are LLD 4 section 2.2.

### 3.1 Behavior

| Callable | Purpose | Principals (`allow`) | Request (3.3) | Success body | Rejection reasons in body | Idempotency | Buckets (7.3) |
|---|---|---|---|---|---|---|---|
| `command` | In-game commands (2.4) | seat, host, spectator (`castVote`) | `CommandEnvelope` | `{ok:true, version, view, draftSeq?, replay}` | all `ErrorCode`; `RATE_LIMITED` | ledger `(uid, idempotencyKey)` per game (LLD 3 5.4), required | `cmd_uid`; `draft_uid` (`saveDraft`); `vote_uid` (spectator `castVote`). `castVote` not built (M8). |
| `createGame` | Create game, room code, host seat | host | `{v, idempotencyKey, hostName, settings?}` | `{ok:true, gameId, roomCode, inviteUrl, replay}` | `CONTENT_REJECTED`, `INVALID_ARGUMENT`, `RATE_LIMITED` | `hosts/{uid}/idem`; replay same ids | `create_uid`, `create_ip` |
| `deleteGame` | Phase 0 of S5, cascade follows | host | `{v, gameId, idempotencyKey}` | `{ok:true, deleting:true}` (no `replay`) | `NOT_AUTHORIZED`, `NOT_FOUND` (absent/deleting: client success), `RATE_LIMITED` | none: replay `NOT_FOUND`, never `replay:true`; helper maps success | `delete_uid` |
| `joinGame` | Join by code/invite; mint seat | guest, spectator, host, seat | LLD 4 4.1 (`target`, `displayName`, `idempotencyKey`) | `{ok:true, gameId, playerId, customToken, rejoinUrl, version, replay}` | `NOT_FOUND`, `NAME_TAKEN`, `ROOM_FULL`, `CONTENT_REJECTED`, `WRONG_PHASE`, `RATE_LIMITED` | `joinIdem/{sha256(idempotencyKey)}` checked before code resolve, so retry recovers seat after code expiry; replay credentials only while `seats/{playerId}.firstSignInAt` is null, else `NOT_FOUND`; code-target retry whose live code names another game is `NOT_FOUND` (unresolved code still replays) (LLD 4 4.2, 6.3) | code: `code_ip`, `join_ip`, `join_game_code`; id: `invite_ip`, `join_ip`, `join_game_invite` |
| `lobbyInfo` | Pre-join peek; never `gameId` | guest, spectator, host, seat | `{v, target:{code}\|{gameId}}` | `{ok:true, joinable:false}` or `{ok:true, joinable:true, playerCount}` | `RATE_LIMITED`; `NOT_FOUND` (`CODE_LOOKUP_ENABLED` kill switch) | read-only | code: `code_ip`, `code_code`; id: `invite_ip` |
| `rejoin` | New-device seat recovery | guest, spectator, host, seat | `{v, gameId, secret}`, permissive (3.3): malformed = `NOT_FOUND`, never `invalid-argument` | `{ok:true, playerId, customToken}` | `NOT_FOUND` (uniform), `RATE_LIMITED` | none (token mint) | `rejoin_fail_ip`, `rejoin_fail_game` (failure) |
| `spectate` | Spectator doc available; voting? | spectator, host, seat | `{v, gameId}` | `{ok:true, available, vote}` | `RATE_LIMITED` | read-only | `spectate_ip` |
| `registerPush` | Store FCM token (seat/host) | seat, host | `{v, gameId, fcmToken, deviceId?}` (3.3) | `{ok:true}` | `NOT_AUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED` | upsert `pushSubs/{uid}_{gameId}` | `push_uid`. Not built (M7). |
| `unregisterPush` | Remove it | seat, host | `{v, gameId, fcmToken}` | `{ok:true}` | as above | natural | `push_uid`. Not built (M7). |
| `reissueRejoinLink` | Rotate player link | host | `{v, gameId, playerId}` | `{ok:true, rejoinUrl}` | `NOT_AUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED` | **not idempotent** (LLD 4 6.1) | `reissue_uid` |
| `signOutEverywhere` | Revoke host refresh tokens | host | `{v}` | `{ok:true}` | `RATE_LIMITED` | naturally idempotent | `signout_uid` |
| `listGamesByHost` | Host's game list (LLD 3 OQ4) | host | `{v, limit?<=50, after?}` | `{ok:true, games:[{gameId, roomCode\|null, phase, playerCount (seated), createdAt}], next}` | `RATE_LIMITED` | read-only | `list_uid` |
| `hostProfile` | Post-sign-in `ensureHostProfile` → `{hostId, createdAt}`; no email | host | `{v}` | `{ok:true, hostId, createdAt}` | `RATE_LIMITED` | idempotent upsert | `profile_uid` |
| `saveCard` | Hold or release a card for a seat, any phase | seat, host (with live seat) | `{v, gameId, text, saved}` | `{ok:true}` | `NOT_AUTHORIZED`, `NOT_FOUND` (missing/deleting game), `CONTENT_REJECTED`, `INVALID_ARGUMENT` (cap), `RATE_LIMITED` | add/remove by `cardKey`; duplicate add or absent remove writes nothing; no aggregate change | `save_uid` |
| `editDeck` | Create, rename, delete, add, remove a deck | host | `{v, op}` | `{ok:true, deckId}` for `create`; `{ok:true}` for the others | `NOT_FOUND` (missing or another account's deck), `CONTENT_REJECTED`, `INVALID_ARGUMENT` (caps), `RATE_LIMITED` | **`create` is not idempotent** (client reconciles via listener); the other ops are natural or no-op on a duplicate `cardKey` | `deck_uid` |
| `startClaim` | Start a one-time claim ticket for held cards | seat, host (the game's host) | `{v, gameId}` | `{ok:true, ticket, sv}` | `NOT_AUTHORIZED`, `NOT_FOUND` (missing/deleting game), `RATE_LIMITED` | one random 128-bit ticket per call; never replayed | `claim_uid` |
| `previewClaim` | Preview the current held texts for a ticket | host | `{v, ticket}` | `{ok:true, cards, sv}` | `NOT_FOUND` (uniform), `RATE_LIMITED` | read-only; same-account after claim returns the live held list | `claim_uid` |
| `claimCards` | Move chosen held cards into the caller's decks and consume the ticket | host | `{v, ticket, adds:[{deckId, cards}]}` | `{ok:true, sv}` | `NOT_FOUND` (ticket/game/deck), `INVALID_ARGUMENT` (unheld/cap), `RATE_LIMITED` | same-account repeat is a no-op ignoring `adds`; empty `adds` consumes the ticket without touching saves | `claim_uid` |
| `beforeEmailSent` (blocking, not callable) | Per-IP cap on host sign-in emails; per-email unenforceable on pinned SDK | n/a (Identity Platform) | provider event (`ipAddress`, no recipient) | allow or throw | n/a | n/a | `email_ip` (8.1) |

**Host callables.** `createGame` = `ensureHostProfile` + Store `createGame` (replay same ids); `listGamesByHost` = profile + `gamesByHost`; `hostProfile` returns profile; `signOutEverywhere` revokes refresh tokens. `allow` = `["host"]`; non-host refused `NOT_AUTHORIZED` body.

**Identity callables.** `rejoin`/`spectate` lack `gameIdOf`; `deleteGame` returns `{ok:true, deleting:true}`, no `replay`. Deployed: `claimCards, command, createGame, deleteGame, editDeck, hostProfile, joinGame, listGamesByHost, lobbyInfo, ping, previewClaim, reissueRejoinLink, rejoin, saveCard, signOutEverywhere, spectate, startClaim`; non-callable: `beforeEmailSent`, `identityOutbox`, `deletionRunner` (20 `exports.json` names).

**`command`.** Spectator non-`castVote` → `NOT_AUTHORIZED` (`version: 0`) before Engine; `castVote` reaches Engine (currently `INVALID_ARGUMENT` guard 0 until M8). Accepted `{ok:true, version, view, draftSeq?, replay}` (strict, own view); Engine rejection = strict `Rejection` (decision version); differing-fingerprint replay = `invalid-argument`/`INVALID_REQUEST`. All rows reject `NOT_AUTHORIZED`. Body `INVALID_ARGUMENT` = Engine rejected shape-valid range/count; malformed shape = `HttpsError("invalid-argument")` (§5).

**Built-in pack.** Settings field: `createGame.settings.pack: "family"|"adult"` (default `"family"`); `updateSettings.patch` LOBBY-only, later non-`profanity` key = `WRONG_PHASE`; frozen at play start; no server pairing `adult` + `profanity:"off"`; views carry `settings.pack`.

**Deck callables.** `saveCard` and `editDeck` ship in 10.4, and the three claim callables (`startClaim`, `previewClaim`, `claimCards`) in 10.5: all five request/response schemas are in `packages/contracts/src/deck.ts` (3.3), all five pairs are in `CALLABLES` and the compat snapshot, `functions/exports.json` lists all five, and all five deploy with `RT.host` (LLD 8 sections 3.1, 3.2 and 4). `saveCard` is one transaction over the game and `games/{gameId}/saves/{uid}`: a missing or deleting game is `NOT_FOUND`, a host principal needs a live player entry (`uid` match, not left or removed) or `NOT_AUTHORIZED`, text passes `check(text, "card", "off")` and is stored cleaned, add/remove match by `cardKey`, a new card over `MAX_HELD_CARDS` is `INVALID_ARGUMENT`, rejections carry `version: 0`, and nothing else changes (no aggregate, version, event or view). `editDeck` is one transaction over `hosts/{uid}/decks` and its server-only per-host counter guard `hosts/{uid}/deckMeta/count` (read and written by `create` and `delete`, so concurrent creates conflict and retry; an absent counter is seeded from the collection): `create` checks `MAX_DECKS` in its transaction and is not idempotent (the client reconciles via its listener); rename/delete/add/remove require the caller's own deck (`NOT_FOUND` otherwise); add/remove skip duplicate `cardKey`s and cap at `MAX_DECK_CARDS`; bad names/cards are `CONTENT_REJECTED`; rejections carry `version: 0`; and it never calls `ensureHostProfile`. `startClaim` returns a 16-random-byte base64url (22-char) ticket and stores only its lower-case hex unsalted SHA-256 hash at `claims/{hash}` with `{gameId, uid, expiresAt (7 days), claimedBy: null}`; it never reads saves, and the game read and claim write are one transaction, so a concurrent delete conflicts and answers `NOT_FOUND`. A live seat (pipeline guard) or the game's host (`game.hostId === uid`) may call it in any non-deleting phase; a missing/deleting game is `NOT_FOUND`, a non-host account or another game's seat is `NOT_AUTHORIZED`, and the host needs no live seat. `previewClaim` and `claimCards` are account-only (`allow: ["host"]`), read the claim and game first, and answer a byte-identical `NOT_FOUND` (`version: 0`, no detail) for an unknown, expired (`now >= expiresAt`), malformed, missing/deleting-game or other-account-claimed ticket; the game check precedes the claimed-by check, so a gone game is `NOT_FOUND` even for the same account. `previewClaim` returns the current live held list from `saves/{claim.uid}` (stored order, malformed saves empty) and succeeds for a same-account claimed ticket. `claimCards` is one transaction over the claim, game, `saves/{claim.uid}` and each unique target deck `hosts/{uid}/decks/{deckId}`: a same-account repeat returns `{ok:true}` with no writes ignoring `adds`; requested cards match the live held list by `cardKey` and store/remove the stored cleaned text; an unheld text rejects the whole call `INVALID_ARGUMENT`; a missing or other-account deck is `NOT_FOUND`; duplicate `deckId` entries apply in order with the atomic `MAX_DECK_CARDS` cap; changed decks preserve `{name, cards, createdAt}` and set `updatedAt`; only the claimed texts are removed from saves; `claimedBy` is set; empty or duplicate `adds` are allowed, and empty `adds` consumes the ticket without touching saves; aggregate, version, events and views do not change. The earlier server-only deck-import type is retired (LLD 8 section 5.3); there is no deck-import command or event. Packs are in-repo `getPack` content.

### 3.2 Runtime settings

| Callable | memory / cpu | `timeoutSeconds` | `minInstances` | `maxInstances` | `concurrency` | Secrets bound |
|---|---|---|---|---|---|---|
| `command` | 512MiB / 1 | 30 | param `COMMAND_MIN_INSTANCES` (staging 0, prod 1) | 20 | 40 | `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT` |
| `createGame` | 256MiB / 1 | 20 | 0 | 5 | 20 | rate salt, log salt |
| `deleteGame` | 256MiB / 1 | 30 | 0 | 5 | 20 | rate salt, log salt |
| `joinGame` | 256MiB / 1 | 20 | 0 | 10 | 40 | `SEAT_DERIVATION_KEY`, rate salt, log salt |
| `lobbyInfo`, `spectate` | 256MiB / 1 | 10 | 0 | 10 | 80 | rate salt, log salt |
| `rejoin` | 256MiB / 1 | 15 | 0 | 10 | 40 | rate salt, log salt |
| `registerPush`, `unregisterPush` | 256MiB / 1 | 10 | 0 | 5 | 80 | rate salt, log salt. Not built (M7). |
| `reissueRejoinLink`, `signOutEverywhere`, `listGamesByHost`, `hostProfile`, `saveCard`, `editDeck`, `startClaim`, `previewClaim`, `claimCards` | 256MiB / 1 | 10 (reissue 20) | 0 | 3 | 20 | rate salt, log salt |

1 vCPU, concurrency 40-80 (`concurrency > 1` needs cpu >= 1 gen2); `command` 512MiB (bundle + up to 40 `GameDoc`s); 30 s timeout covers 8-attempt retry loop (LLD 3 5.2), timeout = "maybe committed" → same-key retry; only `command` warm. `RT.command` = row + salts; `RT.probe` (256MiB / 10 s / 0 / 3 / 20, no secrets) for `ping`/`gate`; `RT.rejoin` (256MiB / 15 s / 0 / 10 / 40, salts); `RT.reissue` (256MiB / 20 s / 0 / 3 / 20); `RT.delete` (256MiB / 30 s / 0 / 5 / 20); `RT.host` (256MiB / 10 s / 0 / 3 / 20, salts: `createGame`, `hostProfile`, `listGamesByHost`, `signOutEverywhere`, `saveCard`, `editDeck`, `startClaim`, `previewClaim`, `claimCards`). `beforeEmailSent`: `us-central1`, `fn-runtime`, 5 s (cap 7 s), salts. Triggers: `identityOutbox` (`us-central1`, `fn-runtime`, `retry: true`, 60 s), `deletionRunner` (same, 540 s). Salts read at call time; unbound fails closed.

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
// rejoin: permissive; any/missing value parses (`.catch("")`), handler answers uniform NOT_FOUND (version 0), counts failure;
// only `v` is gated (CLIENT_OUTDATED).
export const RejoinRequestSchema = z.object({ ...V, gameId: z.string().max(WIRE_TEXT_MAX).catch(""), secret: z.string().max(WIRE_TEXT_MAX).catch("") });
export const CommandResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), version: Int, view: GameViewSchema, draftSeq: Int.optional(), replay: z.boolean(), sv: Int }),
  RejectionSchema]);
// ...one Request/Response pair per row of 3.1, same pattern; all response arms are strictObject and end with RejectionSchema.
export const CALLABLES = { command: { req: CommandEnvelopeSchema, res: CommandResponseSchema }, joinGame: {...}, /* ... */ } as const;
```

**Not built (M7).** The push schemas below are not in `callables.ts`.

```ts
// registerPush / unregisterPush constraints, copied from LLD 6 section 2.2 (deviceId is a Firestore map key)
const DeviceId = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
const FcmToken = z.string().regex(/^[A-Za-z0-9_:\-]{50,4096}$/);
export const RegisterPushRequestSchema = z.object({ ...V, gameId: GameIdSchema, fcmToken: FcmToken, deviceId: DeviceId.optional() });  // omitted: server derives t_ + 20 chars of base64url(sha256(token))
export const UnregisterPushRequestSchema = z.object({ ...V, gameId: GameIdSchema, fcmToken: FcmToken });
```

Violations = shape failure (`invalid-argument`). Responses `{ok:true, sv}`; `NOT_AUTHORIZED` includes unseated principals (LLD 6 conflict 5). U1 notifications (WritingStarted, JudgeChanged, unpause) are server-side `NOTIFY_EVENTS` only. Client helper from `CALLABLES`: `call<K extends keyof typeof CALLABLES>(name, req: In<K>): Promise<Out<K>>`.

`callables.ts`: `CommandResponseSchema`, `CALLABLES` (16 v1 rows: the eleven earlier rows plus `saveCard`, `editDeck`, `startClaim`, `previewClaim` and `claimCards`). `host.ts`: `CreateGame`/`HostProfile`/`ListGamesByHost`/`SignOutEverywhere`/`DeleteGame` pairs, strict arms with `sv`, no authority fields (body `hostId`/`uid` stripped). `createGame` `{v, idempotencyKey, hostName, settings?}` → `{ok:true, gameId, roomCode, inviteUrl, replay, sv}`; `settings` = `SettingsPatchSchema`, bad `pack` fails early, stored `settings.pack`. `listGamesByHost` `{v, limit? (1..50), after?: {createdAt, gameId}}` → `{ok:true, games:[{gameId, roomCode|null, phase, playerCount, createdAt}], next: {createdAt, gameId}|null, sv}`; `next` = last raw doc read (filtered rows advance cursor); `__name__ DESC`; `playerCount` = seated. `hostProfile`: `{v}` → `{ok:true, hostId, createdAt, sv}`; `signOutEverywhere`: `{v}` → `{ok:true, sv}`; `deleteGame` no `replay`.

`identity.ts`: `Rejoin`/`Spectate`/`ReissueRejoinLink`/`Join`/`Lobby` pairs. Rejoin catches any/missing → `""` → uniform `NOT_FOUND`; non-object only `CLIENT_OUTDATED` at gate. `joinGame` `{v, target, displayName, idempotencyKey}` → `{ok:true, gameId, playerId, customToken, rejoinUrl, version, replay, sv}`; `lobbyInfo` `{v, target}` → `{ok:true, joinable:false, sv}` or `{ok:true, joinable:true, playerCount, sv}`. Code permissive; both/neither target keys fails shape; `lobbyInfo` never `gameId`; `rejoinUrl` only secret.

`deck.ts` (LLD 8 sections 2-4): `saveCard` `{v, gameId, text, saved}` → `{ok:true, sv}`; `editDeck` `{v, op}` with `op = z.discriminatedUnion("type", [strictObject({type:"create", name}), strictObject({type:"rename", deckId, name}), strictObject({type:"delete", deckId}), strictObject({type:"add", deckId, cards}), strictObject({type:"remove", deckId, card})])` → `{ok:true, deckId, sv}` for `create` or `{ok:true, sv}` for the other ops; `startClaim` `{v, gameId}` → `{ok:true, ticket, sv}`; `previewClaim` `{v, ticket}` → `{ok:true, cards, sv}`; `claimCards` `{v, ticket, adds: [{deckId, cards}]}` → `{ok:true, sv}`. `deckId` is a 20-char alphanumeric `DeckIdSchema`; `ticket` is opaque and bounded 1..`WIRE_TEXT_MAX`; edge bounds: `name`/`card`/every card string ≤ `WIRE_TEXT_MAX`, `add.cards` ≤ `MAX_DECK_CARDS`, `previewClaim.cards` and each `claimCards.adds[].cards` ≤ `MAX_HELD_CARDS`, `claimCards.adds` ≤ `MAX_DECKS`. Every success arm is a `strictObject` ending in `sv`, carries no authority field, and pairs with `RejectionSchema`; requests are non-strict `z.object` except the strict `op` arms. All five deck and claim pairs are in `CALLABLES`. Semantic `TEXT_LIMITS`, moderation, `SHARE_CAP` and duplicate-`cardKey` checks belong to the Engine/handlers (10.2/10.4/10.5).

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

Step 4 (§7) normalizes IP (last `X-Forwarded-For`, `TRUSTED_HOPS`), passes 32-hex `ctx.ipHash`, consumes buckets in one transaction before any principal exists; the only Firestore reads before limiter; empty bucket/all-unresolved IP writes nothing; runs before case-distinguishing lookups (ID11); shape validation precedes stateful work (LLD 4 2.2).

### 4.2 Wrapper shape (`functions/src/api/callable.ts`)

`defineCallable` lives here; `callable` is a deprecated alias (conflict 1; LLD 0 P12). Only module importing `onCall`.

**Implementation.** Steps 2-7 in order; handler gets stripped parse output. Rejection = body (`RejectionError`/`reject()`: decision `version`, `0` if no state; `sv`; `retryAfterMs` only `RATE_LIMITED`); failure = §5.1 `HttpsError` (`StoreError` table in wrapper). Returned rejection logged `rejected`; one `api.done`/call; unknown reason → `internal`. `HttpsError` keeps code, non-fixed message replaced, `details` only gate `{reason, minV, sv}` (`passthroughErrors` emulator harness). Shape log `INVALID_REQUEST:<paths>`; `invalidRequest()` logs `INVALID_REQUEST`; duplicate `name` throws. `onCall`: region, serviceAccount `fn-runtime@{{ params.PROJECT_ID }}.iam.gserviceaccount.com`, `enforceAppCheck: true`, `consumeAppCheckToken: false`, `runtime`/`secrets`.

`deps` = Store `Deps` (`{clock, newSeed, mintId, faults?}`, LLD 3 5.1). The emulator-only `gate` probe carries `RT.probe` and is the only emulator callable with `v` (V3). `defaultSeatGuard` (LLD 4 §2.2 checks; stamps `firstSignInAt`), `assertSeatLive(db, p, gameId, now)`. Step 4 `ipHash` lazy (`ping` no salt); `consume` takes clock/salt/log hashes via `LimiterDeps`; empty `RATE_LIMIT_HASH_SALT` fails closed (`internal`/`api.error`), missing `LOG_HASH_SALT` drops denial hashes. `HandlerBody<O>` = output minus `sv` arm-wise. `principalOf` per LLD 4 ID1 (guest, `custom` seat uid + safe-int `ep`, `anonymous`, verified-email host), no I/O. Unit proofs use built `run`; App Check via emulator `gate` + `command` HTTP suite.

```ts
export type PrincipalKind = Principal["kind"];

export interface CallableSpec<I extends { v: number }, O extends { ok: boolean }> {
  name: string;
  input: z.ZodType<I>;
  output: z.ZodType<O | Rejection>;                     // strict; every arm strictObject
  allow: readonly PrincipalKind[];                      // explicit, no default (API1); "guest" only pre-membership callables
  gameIdOf?: (i: I) => GameId;                          // present => assertSeatLive against this game
  limits: (c: LimitCtx<I>) => LimitSpec[];              // step 4: uid, provider kind, ipHash, input only
  runtime: { memory: "256MiB" | "512MiB"; cpu: 1; timeoutSeconds: number; minInstances?: number | Param<number>; maxInstances: number;
             concurrency: number; secrets?: SecretParam[] };
  handler: (c: { input: I; principal: Principal; deps: Deps; limits: LimitHandle; req: CallableRequest }) => Promise<HandlerBody<O>>;  // Omit<O,"sv">, arm by arm
  // returns body or throws RejectionError / StoreError / failure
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

`finish` strict-parses `s.output` (API8; unparseable = `internal`), applies `DETAIL_BY_CODE`, logs `api.done`. `fail` maps §5. Handlers never build `HttpsError`s, read `req.data`, or log bodies (no `console.*`; `log.ts` no free-form object). `limits` has `refund`/`fail` (§7).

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

Rejections **never** `HttpsError`s; failures **never** `reason` bodies (LLD 3 5.8, API11). `ErrorCode` gRPC analogue is dashboards-only (`NOT_AUTHORIZED` permission-denied, `NOT_FOUND` not-found, `RATE_LIMITED` resource-exhausted, `INVALID_ARGUMENT` invalid-argument, rest failed-precondition); logs carry `reason`, not wire.

**Key reuse.** Differs from stored `meta.fp` → `invalidRequest()` (`HttpsError("invalid-argument", "INVALID_REQUEST")`, no details), logged once `outcome:"rejected"`, `reason:"INVALID_REQUEST"`; first effect unchanged; fixed client message.

### 5.2 Never leaking hidden state (HLD 4.3, R1)

1. **Engine guard order first** (LLD 1 5.3): non-members learn only `NOT_AUTHORIZED`; `pickWinner` unknown vs other-round `submissionId` both `NOT_FOUND`, no `detail`; `confirmSubmission` non-held card `NOT_IN_HAND` whether or not it exists elsewhere.
2. **Constant shape.** Strict schema objects; `detail` in `DETAIL_BY_CODE[reason]` or absent (others dropped, `api.detail.stripped`); no ids/counts/card text/names; fixed `HttpsError` messages; `details` only `{reason, minV, sv}` or `{retryAfterMs}`.
3. **Equal cost/time.** Hidden-state-differing rejections share the path: `decide` pure, `runCommand` reads same two docs (LLD 3 5.3). 10.2 compares bytes.
4. **No echo.** Request values never enter errors, logs or responses; zod `issues` paths only.
5. **Game existence.** Spectator/non-seat `command`: `NOT_FOUND` for unknown `gameId`, `NOT_AUTHORIZED` for real unless `castVote`; 119-bit IDs accepted (conflict 12). Cross-game seat `NOT_AUTHORIZED` before any read (ID2).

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
    if (principal.kind === "spectator" && i.type !== "castVote") throw reject("NOT_AUTHORIZED");        // LLD 4 2.2
    const cmd = toEngineCommand(i);                                       // pure; expectedVersion untouched
    const fp = fingerprint(i.type, i.payload);                            // 12 hex SHA-256(type + canonical payload)
    const out = await runCommand(db, deps, { gameId: i.gameId, cmd, actor: toActor(principal), idemKey: i.idempotencyKey, meta: { fp } });
    if (out.kind === "rejected") return { ok: false, reason: out.rejection.code, detail: out.rejection.detail, version: out.version };
    if (out.kind !== "accepted" || out.view === null) throw new Error("unreachable for a client command");   // not a client command
    if (out.replay && out.meta?.fp !== fp) throw invalidArgument();       // key reuse (API5)
    return { ok: true, version: out.version, view: out.view, ...(out.draftSeq === undefined ? {} : { draftSeq: out.draftSeq }), replay: out.replay };
  },
});
```

- **Envelope** (step 3, discriminated `type`): non-client types fail schema; `createGame`/`join`/`deleteGame`/`markReminded` unreachable (API4).
- **Actor.** `toActor` → `{kind:"user", uid}` (LLD 4 2.2); no client role/`playerId`/`isHost`; Engine resolves role from `uid` (A2). `markReminded` Scheduler-only `{kind:"system"}`.
- **Seat freshness.** `assertSeatLive` (step 5): one `seats/{playerId}` read outside txn; `ep` claim ≠ `seats/{uid}.epoch` or `authTime <= notBefore` → `NOT_AUTHORIZED`/`seat_revoked` (ID3); host/spectators skip.
- **Store.** One `runCommand` (LLD 3 5.2); `expectedVersion` never interpreted here.
- **`ok:true`.** `view` = caller's `GameView` from `makeProjector(next)(viewerFor(next, uid))` (LLD 2 8.5): spectator/tombstone; `version` = aggregate version; text-only `saveDraft` keeps `version`/`view`, sets new `draftSeq`; wrapper strict-parses `GameViewSchema` (API8).
- **Replay.** Ledger hit `{ok:true, replay:true, version: <original committed version>, view: <caller's current view>}` (LLD 3 5.4, conflict 8); **`version` can be < `view.version`**; client orders by `view.version` (LLD 2 8.4). Original view not stored (64 KiB cap), stale.

**Implementation.** Handler `functions/src/command.ts`; seam `{run, db}` injects `runCommand`/Firestore handle; `deleting`/null view → `internal`; differing `meta.fp` → `invalidRequest()`. Spectator branch first: non-`castVote` `NOT_AUTHORIZED` (`version: 0`) before Engine. `toEngineCommand` only mapping; `expectedVersion` untouched.

**Table talk.** Rides `command` (arm, `fingerprint("setTableTalk", {emote})`, Store txn, `cmd_uid`, response); no new callable/bucket/collection/rules. Strict payload parsed before handler/Firestore; accepted returns view with `players[].talk`; second emote `ALREADY_TALKED` (`version`, `sv`, no `detail`); Store writes aggregate, one `events/{version}` (`events: []`), ledger, fan-out; no extra limit.

### 6.2 `expectedVersion` and STALE

- **Required** for `confirmSubmission`, `writeIn`, `closeSubmissions`, `pickWinner`, `passJudging` (LLD 1's five `STALE` commands); optional/ignored elsewhere; schema-enforced.
- **Value.** `view.version` when user acted (not response `version`); Engine compares `round.changedAtVersion` (changes only on round judge/phase/membership, LLD 1 5.3 step 3); unrelated commands stay fresh; clients can't read `changedAtVersion` (PJ7).
- **Skip-unchanged safe.** `view.version` may lag aggregate (LLD 2 8.4), but judge/phase changes alter public `round` in every view, rewriting docs `>= changedAtVersion`.
- **Ledger order.** Ledger before `STALE` (LLD 3 5.4): retry of accepted `pickWinner` replays; **new** key with old `expectedVersion` is `STALE`.
- **On `STALE`** client keeps selection, waits for listener view, asks again; never auto-resends with new `expectedVersion`. `rejection.version` is decision-time aggregate version; never compare with `view.version` (LLD 2 8.4).

### 6.3 Idempotency key: format and scope

- **Format.** Lowercase UUIDv4 (`crypto.randomUUID()`), generated **per user intent**, persisted (memory + `sessionStorage`) until definitive answer; new tap = new key.
- **Scope.** `(gameId, actor uid, key)`: Store hashes `actor \0 key` into `games/{g}/idem/{hash}` (LLD 3 2.4); `createGame` uses `hosts/{uid}/idem`; retention 7 days.
- **Reuse.** Ledger stores `meta.fp` (12-hex SHA-256 of `type` + canonical payload); differing fingerprint → `invalid-argument` (API5); fingerprint only in server-only ledger doc, never logged.
- **`joinGame` credential.** Replay can return token + rejoin secret before first sign-in (LLD 4 4.2); client keeps key only in `sessionStorage` until persisted, then deletes (LLD 7); handler hashes at boundary (`keyHash = sha256(idempotencyKey)`, id `joinIdem/{keyHash}`/join ledger). Raw key/hash never logged; `log.ts` redacts `idempotencyKey` (API10).
- Only accepted commands recorded (LLD 3 5.4); rejected may retry same key; new intents new keys.

**Fingerprint.** `fingerprint(type, payload)` = 12 lowercase hex of SHA-256 over `type`, NUL, canonical JSON (keys sorted recursively, absent/`undefined` identical, array order); reordered keys tested; stored only as `meta.fp`, never logged.

### 6.4 Timeouts

Function limit 30 s (3.2); Firestore retries use SDK backoff within it. Web client `httpsCallable(fn, { timeout: 35_000 })` so server answer wins; client timeout = "unknown outcome" → retry with **same** key (6.5).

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

- **Store/hash.** `rateLimits/{kind}_{keyHash}` (`RateLimitDoc`: `{kind, windowStart, count, lockedUntil, expiresAt}`), Admin SDK only. `keyHash = hex(HMAC-SHA256(RATE_LIMIT_HASH_SALT, kind + "\0" + raw))` truncated to 32 hex; `raw` = normalized IP/code/`gameId`/uid/email, never in doc id/field/log.
- **Fixed window.** Aligned `windowStart = floor(now / windowMs) * windowMs`, one transaction/call: **1R+1W**/bucket, ≤3 buckets/call.
- **Atomicity.** `consume(specs)` writes only if **every** bucket allows; on denial only its `lockedUntil` writes (`join_ip` does not burn `join_game_code`).

```ts
export interface LimitSpec { kind: string; raw: string | null /* null = skip */; limit: number; windowMs: number;
  lockMs: number; mode: "attempt" | "failure"; cost?: number }
// attempt: counted by consume() before work. failure: consume() checks lock only; handler calls handle.fail(kind) after failed lookup.

export function step(d: RateLimitDoc | undefined, s: LimitSpec, now: number): { allow: boolean; doc: RateLimitDoc; retryAfterMs?: number } {   // pure
  if (d && d.lockedUntil !== null && d.lockedUntil > now) return { allow: false, doc: d, retryAfterMs: d.lockedUntil - now };
  const ws = Math.floor(now / s.windowMs) * s.windowMs;
  // lock is a cooldown: past lock resets count in the same window
  const base = d && d.windowStart === ws
    ? d.lockedUntil !== null && d.lockedUntil <= now ? { ...d, count: 0, lockedUntil: null } : d
    : { ...(d ?? blank(s)), windowStart: ws, count: 0, lockedUntil: null };
  if (s.mode === "failure") return { allow: true, doc: base };
  const count = base.count + (s.cost ?? 1);
  if (count > s.limit) { const until = now + (s.lockMs || (ws + s.windowMs - now)); return { allow: false, doc: { ...base, lockedUntil: until, expiresAt: ttl(until + s.windowMs) }, retryAfterMs: until - now }; }
  return { allow: true, doc: { ...base, count, expiresAt: ttl(ws + 2 * s.windowMs) } };
}
```

- **Lockout.** Over-limit sets `lockedUntil = now + lockMs` (window end if 0); locked denied without increment; `retryAfterMs` rounded up. Lock is a **cooldown**: past in same window, `step` clears it and resets `count` to 0 (else next call re-locks). Ceiling/window ≤ `limit × (window / lock + 1)`; caps burst rate.
- **Response.** `{ok:false, reason:"RATE_LIMITED", version:0, retryAfterMs, sv}`, HTTP success, all callables; reveals only lock.
- **TTL.** `expiresAt = windowEnd + windowMs` (lock end + window if locked); `step` ignores stale docs (older `windowStart` resets, past `lockedUntil` ignored). Clock `deps.clock()` (LLD 0 P9).
- **Refund on hit.** Counts lookup before work (ID11); `handle.refund(kind)` decrements one (floor 0) on live-game **hit**, measuring *misses*; extra write/hit. `CODE_LOOKUP_ENABLED=false` skips attempt, so `lobbyInfo` refunds `code_ip`+`code_code` and `joinGame` refunds `code_ip` there; misses stay charged.
- **Failure buckets** (`rejoin_*`): `consume` checks locks only; `handle.fail` runs attempt-mode `step` after failure; successes free.

**Implementation.** `api/limits.ts`: `step` pure; `consume` one transaction (all allow writes `attempt` docs, else first denial lock only), `RATE_LIMITED` after commit, fault-tolerant `rate.limited`, `maxAttempts: 10`. Null raw skipped; no key → no txn/secret; empty `RATE_LIMIT_HASH_SALT` fails closed, missing `LOG_HASH_SALT` omits denial hashes. `consumeMore` handles after-work keys (`join_game_code`, extra hit txn, LLD 4 8.3); code-target `joinIdem` replay refunds `code_ip`. Double HMAC for IP; other keys once. `BUCKETS` = 24 `defineInt` rows; `bucket()` only path; `isIpBucket` gates `ip.unresolved`.

### 7.2 IP derivation and privacy

```ts
export function clientIp(headers: IpHeaders, hops: number): string | null {
  const xff = String(headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const raw = xff[xff.length - 1 - hops] ?? null;  // default TRUSTED_HOPS = 0; no entry or too many hops is unresolved
  return raw ? normalizeIp(raw) : null;      // strip port/brackets, lowercase, IPv4-mapped to IPv4, IPv6 reduced to its /64
}
```

- **Header.** Cloud Run front end **appends** observed address to `X-Forwarded-For`; leftmost spoofable, so last entry adjusted by `TRUSTED_HOPS`. **Proof:** smoke 12 `rejoin` calls with forged leftmost entries: 1-11 `NOT_FOUND`, 12th `RATE_LIMITED`; locks runner IP bucket 1 h, re-runs `inconclusive`. Resolves LLD 4 conflict 11 once merge smoke passes; conflict 3 open.
- **Unresolved IP.** `clientIp` null without entry or too many hops; socket never fallback (front-end address, shared hash). Per-IP specs skipped; per-code/game/uid apply; log `ip.unresolved`. Fail open; App Check/other buckets remain.
- **Privacy.** Raw IP memory-only; counters keyed hash only (~3 h); logs under `LOG_HASH_SALT`, 12 hex (LLD 0). Rotating `RATE_LIMIT_HASH_SALT` resets counters.

`api/ip.ts` pure: strip brackets/ports, lowercase, IPv4-mapped → IPv4, IPv6 → /64; missing/too many hops/unparseable → null. `ip.unresolved` logged **only** for IP-keyed bucket with no IP (`ping`/uid-only never, V6).

### 7.3 Buckets and limits

Window 1 h unless stated; `lock` 0 = "to window end". LLD 4 numbers are those LLD 4 section 9 asked for; others are this LLD's.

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
| `vote_uid` | uid (any anonymous caller) | 60 | 0 | attempt | `command` — any anonymous caller, any command (`castVote` intended; refused spectator `startGame` also spends it, V12; V9 pins `saveDraft`) |
| `cmd_uid` | uid | 600 | 5 min | attempt | `command` except anonymous callers and `saveDraft` |
| `draft_uid` | uid | 900 | 5 min | attempt | `command` `saveDraft` by a non-anonymous caller |
| `create_uid` | host uid | 10 | 0 | attempt | `createGame` |
| `create_ip` | ipHash | 30 | 1 h | attempt | `createGame` |
| `delete_uid` | host uid | 30 | 0 | attempt | `deleteGame` |
| `list_uid`, `profile_uid` | host uid | 60 | 0 | attempt | `listGamesByHost`, `hostProfile` |
| `push_uid` | uid | 20 | 0 | attempt | `registerPush`, `unregisterPush`. Bucket defined; its callables are not built (M7). |
| `email_ip` | ipHash | 20 | 1 h | attempt | `beforeEmailSent` |
| `save_uid` | uid | 120 / min (60 s window) | 0 | attempt | `saveCard` |
| `deck_uid` | uid | 60 / min (60 s window) | 0 | attempt | `editDeck` |
| `claim_uid` | uid | 20 | 0 | attempt | `startClaim`, `previewClaim`, `claimCards` (one shared bucket) |

**Accepted DoS: `rejoin_fail_game`.** Keyed by claimed `gameId`, invite holder locks new-device rejoin 15 min via 30 bad secrets. Accepted: signed-in players unaffected, lock expires, per-IP `rejoin_fail_ip` 10/h caps; removing it drops distributed-guessing cap. Tests: API13.

**Malformed `gameId` shares `""`.** `.catch("")` maps non-string/missing/over-`WIRE_TEXT_MAX` to `""` (bounded; no raw key). Pinned by `identity/rejoin.test.ts` (V4). `join_game_code` consumed after resolve (extra hit-path transaction), revealing no code existence. All numbers `defineInt` params.

**Implementation.** `BUCKETS` = 24 `defineInt` rows unit-tested against table and `functions/.env.deepcuts-staging` keys (including `RATE_LIMIT_SAVE_UID=120`, `RATE_LIMIT_DECK_UID=60` and `RATE_LIMIT_CLAIM_UID=20`); the two deck rows use a one-minute window and `claim_uid` a one-hour window shared by the three claim callables. `command`: `vote_uid` anonymous (even refused `saveDraft`), `draft_uid` non-anonymous `saveDraft`, `cmd_uid` otherwise; no `email_addr`; `cmd_uid` 600/h = 10/min sustained.

**Failure N+1.** `rejoin_*` `mode: "failure"`: lock check only; `handle.fail` records attempt-mode failure. N failures count, N+1th uncounted and locks, next refused: `rejoin_fail_ip` 10 → 11th locks, 12th `RATE_LIMITED`; `rejoin_fail_game` 30 → 31st locks 15 min, next (even correct) `RATE_LIMITED`. `identity/rejoin.test.ts`.

**Effective cap.** `limit × (window / lock + 1)`: `cmd_uid` 600×13 = **7,800/h** (`draft_uid` 900×13 = 11,700; 15-min locks ×5); runaway cap, stopped 5 min/burst.

**Shared NATs** (one `ipHash`): 10 code-joins → `code_ip` refunded, `join_ip` 10/20, `join_game_code` 10/15 (`invite_ip` 60 via link); five typos use 5 of 30 miss-units; >20 joins/h hit `join_ip`; `lobbyInfo` optional; CGNAT collateral accepted; IPv6 /64 shared.

**Cost**/call: `lobbyInfo` code 2R+2W+1 `roomCodes` (+aggregate on hit); `joinGame` code 4-5R/W + txn; `command` +1R+1W over LLD 3; `saveDraft` 3/3→4/4. Cents/month.

### 7.4 Testing the limiter

Pure `step` tests (boundary `limit`/`limit+1`, rollover, lock expiry, refund floor, failure mode, stale TTL); `consume` emulator with controlled clock (atomicity, 50 requests = 50, refund, no raw values in `rateLimits`); bucket-table test runs every 7.3 row via callable at N/N+1 (ID11, API7).

**Suites.** V1 `step`; V2 hashes over sentinels; V3 `consume` (50 with ten in flight = 50, refund floor, failure N+1, skipped no-op vs undeclared throw, throwing log sink still `RATE_LIMITED`, zero specs/null key/empty salt write nothing); V4 table + staging env; V5 IP parsing; V6/V7 step 4 wrapper (32-hex salted `ipHash`, `ip.unresolved` IP-only, no socket fallback, both salts, empty salt fail-closed); V10 no raw IP from builders (§10.3). Wrapper denial via crafted `command` counter (§10.2, V13).

**Command buckets.** `command` spends `cmd_uid`/`draft_uid`/`vote_uid` under hmac ids; spectator's two calls both spend `vote_uid`; crafted `cmd_uid` 600 denies with whole-second `retryAfterMs`, no aggregate write.

**Identity buckets.** N/N+1 per row, `code_ip` refund on ten hits, shared-NAT row in `identity/limits.test.ts` (J21); host rows in host suite; forged-header probe in smoke. **Not proven:** simultaneous 50-wide run and hot-counter contention (OQ16).

## 8. Per-email limits and Engine caps

### 8.1 Host sign-in email limits (A4): what is enforceable

`sendSignInLinkToEmail` is called by the client SDK directly against the Auth backend, so no callable sees the request:

| Control | Enforceable? | Status |
|---|---|---|
| Per-email/per-IP caps on client-SDK path | Per-email no; per-IP via `beforeEmailSent` | Per-email needs recipient (absent) or server route (contradicts N5); per-IP is blocking function below |
| Firebase built-in email quota / per-IP throttles | Yes (infrastructure) | relied on; unchanged |
| App Check on Auth endpoints | Yes, after Identity Platform upgrade | required by LLD 4 section 13 |
| **`beforeEmailSent`** applying `email_ip` (20/h) via `limits.consume` | Yes; emulator loads; real invocation staging probe | `functions/src/api/emailGuard.ts`, in `exports.json`, `us-central1`, `fn-runtime`. Cap hit throws `HttpsError("resource-exhausted")` (`LIMIT_REACHED`) → "try again later". Infrastructure errors fail open, log `email.guard.error` (blocking error would block all host sign-in) |
| Per-email cap (`email_addr`, 5/h) | **No** on pinned SDK | `firebase-functions` 7.4.0 `beforeSendEmail` has `ipAddress`, `userAgent`, `emailType`, **no recipient**. `email_addr`/`RATE_LIMIT_EMAIL_ADDR` removed; residual = Firebase quota. The LLD 0 alert is not built (no milestone). |
| Client cooldown (60 s, 5/h/browser) | UX only | LLD 4 3.3 |
| Auth email-volume alert | Yes | LLD 0 `ops/`. Not built (no milestone): `ops/alerts` has none. |

Per-email residual = third-party inbox spam via Firebase sender, accepted v1 (LLD 4 conflict 1) with quota as tripwire; the alert is not built (no milestone). Guard reads no recipient; event type names only `ipAddress`. GCIP deadline is a deploy observation (§10.5, R9).

### 8.2 Engine caps raised by earlier LLDs

| Cap | Raised by | Enforced where | Rejection | Notes |
|---|---|---|---|---|
| `MAX_TOTAL_JOINS = 50` | LLD 2 q9, LLD 3 q8 | **Engine** `join`: `totalJoins >= 50`, monotonic never-decremented counter (removed LOBBY leavers count), plus seated >= 10 | `ROOM_FULL`, `join_cap` | Bounds `players[]`/tombstones/writes (LLD 3 5.7); `lobbyInfo` reports `joinable:false` |
| `MAX_VOTES = 1500` | LLD 1 q9, LLD 3 q8 | **Engine** `castVote`: `votes.length >= 1500` and not a replacement | `VARIANT_UNAVAILABLE`, `vote_cap` | Bounds aggregate (LLD 3 2.5). Not built (M8). |
| Votes/spectator/hour | LLD 4 | **API** `vote_uid` 60/h | `RATE_LIMITED` | Slows vote floods before cap |
| Payload/array size | LLD 1 X1 | **API schema** (`WIRE_TEXT_MAX`, `WIRE_DRAFT_MAX`); **Engine** `TEXT_LIMITS` (24/80/140 code points, `writeTarget`) | `invalid-argument` vs `INVALID_ARGUMENT`/`CONTENT_REJECTED` | Edge caps looser than Engine |
| Aggregate size/writes | LLD 3 | **Store** `AGGREGATE_TOO_LARGE`, `TOO_MANY_WRITES` | `resource-exhausted` | Backstop if Engine caps missing |

`MAX_TOTAL_JOINS`/`MAX_VOTES` live in `contracts/limits.ts`; LLD 1 enforces and returns both details (conflict 6a resolved).

## 9. Observability

Extends LLD 0 section 9. Wrapper logs one line/call via typed logger (`log.ts`); Store logs `command.done`/`command.rejected`/`txn.retry` (LLD 3). `dc_command_total`/`dc_command_latency_ms` from Store; API metrics from `api.done`.

| Field | Where | Meaning |
|---|---|---|
| `event` | all | `api.done` (every callable, once), `rate.limited`, `api.detail.stripped`, `ip.unresolved` |
| `callable`, `principalKind` (`host`\|`seat`\|`spectator`\|`guest`\|`none`), `clientV` | `api.done` | **New fields; LLD 0's typed logger must add them** (conflict 5) |
| `outcome` (`ok`\|`rejected`\|`error`), `reason` | `api.done` | `ErrorCode` or log-only `INVALID_REQUEST`, `UNAUTH`, `CLIENT_OUTDATED`, `INTERNAL`, `CONTENTION`, `UNAVAILABLE`, `LIMIT_REACHED` |
| `latencyMs`, `replay` | `api.done` | end-to-end wrapper time; `replay` true on ledger hit |
| `bucket`, `retryAfterMs`, `ipHash`, `uidHash` | `rate.limited` | HMAC with `LOG_HASH_SALT`, 12 hex (LLD 0); never raw |
| `gameId`, `version`, `playerId`, `commandType` | game-scoped lines | allowed as in LLD 0 |

**Implementation.** `api.done.replay` true only when body has `replay: true` (`ping`/rejections omit). Key-reuse refusal logs `outcome:"rejected"`, `reason:"INVALID_REQUEST"` (no id/key/payload). `CLIENT_OUTDATED` carries refused `clientV` (0 if absent/malformed). No `api.gate` event. Returned rejections normalise like thrown: `retryAfterMs` only `RATE_LIMITED`, ≥1 s, rounded up.

**Metrics** (log-based, `ops/metrics/*.yaml`, applied by `ops-apply`; LLD 0 P20):

| Metric | Definition | Labels |
|---|---|---|
| `dc_api_total` | counter, `event="api.done"` | `callable`, `outcome`, `reason` |
| `dc_api_latency_ms` | distribution of `latencyMs` on `api.done` | `callable` |
| `dc_ratelimit_total` | counter, `event="rate.limited"` | `bucket` |
| `dc_api_invalid_total` | counter, `api.done` with `reason="INVALID_REQUEST"` | `callable` |
| `dc_client_outdated_total` | counter, `api.done` with `reason="CLIENT_OUTDATED"` | `clientV` |
| `dc_idem_replay_total` | counter, `api.done` with `replay=true` | `callable` |
| `dc_appcheck_denied_total` | counter from Cloud Run request logs (`httpRequest.status=401`), not our lines; every edge 401, not only App Check denials, so the alert is an aggregate edge-denial rate | `callable` (Cloud Run service name) |

**Alerts** (LLD 0 channel): `dc_api_invalid_total` >1%/15 min; `dc_client_outdated_total` nonzero >24 h after `MIN_V` raise; any `ip.unresolved`; any `api.detail.stripped`; `dc_ratelimit_total{bucket=code_ip}` spike; `dc_appcheck_denied_total` above baseline.

**Classification.** *Rejection* (`outcome=rejected`): `ok:false` body, `RATE_LIMITED`, gates; INFO (gates WARNING), plain line, **never** `Error`/Error Reporting. *Failure* (`outcome=error`): `INVARIANT`/`internal`/`resource-exhausted`/output schema/unknown → `Error` objects (Error Reporting; LLD 0 "new group"); unknown emit `event="api.error"`, `dc_api_error_total` feeds function-failure alert; retryable `CONTENTION`/`UNAVAILABLE` are WARNING `outcome=error` without `Error` (counted by >2% alert, no page).

**Never logged** (extends LLD 0 P19, incl. `HttpsError` messages): bodies; `idempotencyKey`/fingerprint; payload ids (`cardId`/`submissionId`/`playerId`; `playerId`+card id breaks E9); `pitch`, card text, drafts, display names, deck names, deck ids, room codes, emails; seat secrets, rejoin URLs, tokens, endpoints; raw IPs; zod issue **values** (paths only); `view`.

## 10. Testing

### 10.1 Contract tests (`packages/contracts/test`, `packages/engine/test/contracts-compat.test.ts`)

| Test | Assertion |
|---|---|
| Command table | Each client command fixture parses `CommandEnvelopeSchema`; `toEngineCommand` deep-equals LLD 1 section 7; required-`expectedVersion` set = `{confirmSubmission, writeIn, closeSubmissions, pickWinner, passJudging}` |
| Engine round trip (`engine/test`) | Every client-command `legalCommands` entry (LLD 1 15.1 random scenarios): wrap, JSON round trip, parse, `toEngineCommand`, deep-equal |
| Type equality | `ClientCommandType \| ServerOnly` = `Command["type"]`; `ErrorCode`/`Phase`/`PlayerStatus`/`RoundPhase` = Engine's (`YouTurn` exhaustive; Engine `youTurn` returns contracts type); `project` returns contracts `GameView` (LLD 2 11.6) |
| View schemas (per-audience fixtures; extra/missing keys at every path; PJ7 fields; loose rule; enum tuples; settings pinned to `settings.ts`; `JSON.parse(JSON.stringify(game))` in `engine/test/view-schema-vs-game.test.ts`; 43 goldens + 7 envelope cells strict/loose in `privacy-test/golden-loose.test.ts`) | LLD 2 11.5 goldens parse strict+loose; strict rejects extra/missing keys, `uid`, `scorePile`, JSON round trip; loose accepts extra keys and `turn:"future_turn"`. `fixtures/views/*.json` (43 golden `ViewDoc`s) parsed with `ViewDocLooseSchema` by `views-fixtures.test.ts` (no engine import); `talk.test.ts` pins eight ids + strict payload; `view.test.ts` pins `players[].talk` |
| Limits export | `MAX_SEATED`, `MAX_TOTAL_JOINS` (50), `MAX_VOTES` (1500), `MAX_DECKS` (20), `MAX_DECK_CARDS` (500), `MAX_HELD_CARDS` (100), `SHARE_CAP` (10), `TEXT_LIMITS` (`{name:24, card:80, pitch:140}`) exported; `WIRE_TEXT_MAX` > all `TEXT_LIMITS`; `DETAIL_BY_CODE.ROOM_FULL = ["join_cap"]`, `VARIANT_UNAVAILABLE = ["vote_cap"]`, `NOT_AUTHORIZED` has `seat_revoked`; Engine imports constants (no literal 50/1500) |
| Push schemas | `RegisterPushRequestSchema` boundaries on LLD 6 regexes (`deviceId` 8/40; `fcmToken` 50/4096). Not built (M7). |
| Error closure | Every `DETAIL_BY_CODE` value in `RejectionSchema` enum; every Engine `Rejection.detail` in `DETAIL_BY_CODE[code]` (`reject()` site scan) |
| No authority fields (A2) | No request `role`/`uid`/`hostId`/`isHost`/`actor`/`isJudge` |
| Deck contracts (`deck.test.ts`, `callables.test.ts`, `ids-limits-errors.test.ts`, `commands.test.ts`, `view.test.ts`; Engine `writing.test.ts`, `moderation-wiring.test.ts`) | `DeckIdSchema` 20-char alnum, `TicketSchema` opaque bounded; `cardKey` NFC, trim, collapse whitespace, lowercase, idempotent, empty-safe, near-spellings distinct; strict success/rejection arms and bounds for `saveCard`/`editDeck`/`startClaim`/`previewClaim`/`claimCards`, no authority fields; all five are in `CALLABLES`, `functions/exports.json` and the additions-only compat snapshot, and web `LOOSE_RESPONSES` covers all five; `saveDraft.shared` and strict/loose `Draft.shared` optional and additive (the snapshot adds those five callables plus the optional `shared` property); `saveDraft` guard 7 cap/duplicate `cardKey` and guard 8 red-then-green-then-shared moderation, stored draft omits empty `shared` and preserves it when absent |
| Isolation | Deps exactly `{zod}`; no `node:*`/`bun:*`/`firebase*` imports; browser context (Playwright `evaluate`) |

### 10.2 Callable integration (Auth + Firestore + Functions emulators against the Node bundle, LLD 0 P9)

| Case | Setup | Expected |
|---|---|---|
| Auth missing | `command` no ID token | `unauthenticated`; no Firestore write |
| Guest on non-guest callable | same `spectate` | `unauthenticated` |
| Wrong principal | spectator `pickWinner`; seat `createGame`; spectator `reissueRejoinLink` | body `NOT_AUTHORIZED`, `version: 0`, no game read |
| Cross-game seat | g1 seat calls `command` for g2 | `NOT_AUTHORIZED`; g2 aggregate never read (ID2) |
| Revoked seat | remove, immediate old-token `command` | `NOT_AUTHORIZED` before expiry (ID3) |
| Server-only types | `command` `deleteGame`\|`join`\|`createGame`\|`markReminded` | `invalid-argument`; nothing written |
| Version gate | `v: 0` below `MIN_V` test build | `failed-precondition` `CLIENT_OUTDATED`; body unparsed (garbage) |
| Skew tolerance | extra field, `v` above server | accepted, field stripped |
| STALE | host `passJudging`; judge old-`expectedVersion` `pickWinner`, new key | body `STALE`, no state change; fresh version succeeds |
| STALE after ledger | `pickWinner` accepted, round advances, same key + old `expectedVersion` | `ok:true, replay:true`, original `version`, higher `view.version` |
| Replay | same key twice; 8 parallel | one bump, identical `version`, one ledger doc; `replay` all but one |
| Key reuse | same key, different payload | `invalid-argument`; first effect unchanged (API5) |
| Missing `expectedVersion` | `pickWinner` without | `invalid-argument` |
| Rate limit | 601st `command`/hour/uid; N+1 per 7.3 row | `RATE_LIMITED`, `retryAfterMs > 0`, success after lock; no raw ids. `consume` emulator (§7.4); `command` rows via crafted counter; identity in `identity/limits.test.ts` |
| Shared NAT | 10 joins/one IP by code | all succeed, `code_ip` 0 after refunds; 31 misses lock IP, both callables `RATE_LIMITED` |
| App Check missing | emulator only requires header (LLD 0 section 6) | unit asserts `enforceAppCheck: true`; staging smoke no-token fails |
| Non-leak equality | unknown vs past-round `pickWinner`; unknown vs other card `confirmSubmission` | byte-identical, no `detail` |
| Sentinel | full game sentinel names/card text/emails/secrets (LLD 0 P19) | none outside caller view/in logs; `HttpsError` no input |
| Outcome mapping | injected `CONTENTION`/`UNAVAILABLE`/`INVARIANT`/oversize | `aborted`/`unavailable`/`internal`/`resource-exhausted`; never `reason` body |
| Output strictness | extra field or `uid` view stub | `internal`; never reaches client (API8) |
| `deleteGame` | revoked session; repeat | `NOT_AUTHORIZED` (LLD 4 ID12); repeat `NOT_FOUND` (no `replay`), helper success |
| `registerPush` shape | `deviceId` 7/41/`.`; `fcmToken` 49/4097/space; omitted | `invalid-argument` each; omitted accepted. Not built (M7). |
| Seat revoked detail | removed seat `command` | `NOT_AUTHORIZED`, `detail:"seat_revoked"`, `version: 0` |
| `rejoin` malformed | missing/number/10 KB secret or non-GameId `gameId` | `NOT_FOUND`, `version: 0`, identical to wrong secret; one failure; never `invalid-argument` |
| Join key replay | commit, release code, retry pre-sign-in, sign in, retry | first `replay:true` same seat; second `NOT_FOUND`; logs lack key/hash |
| Rejection `version` | identity rejections with/without game read | always `version`; `0` without read, decision version with |
| `rejoin_fail_game` lock | 30 bad secrets (distinct IPs) then correct | 31st `RATE_LIMITED`; correct also locked 15 min; signed-in seats work (API13) |

**Host suites.** 10.2 host rows over HTTP: email-link contract; profile once; `createGame` six docs, `inviteUrl`, replay, bad-name rejection, buckets N+1; `listGamesByHost` ordering/null code/keyset/`limit: 51`; `signOutEverywhere` idempotent + 6th `RATE_LIMITED`; non-host refusals. `emailIpBucket` + H6 prove `email_ip`; real invocation/GCIP unproven.

**Identity suites.** `identity/` (V13-V23): rejoin (same uid, no view/aggregate write, uniform failures, malformed inputs, locks), reissue (old credentials refused, new secret, unchanged version/view, `tokensValidAfterTime`, `pushSubs` gone, same-second boundary, `reissue_uid` N+1), `identityOutbox`, `deleteGame`/`deletionRunner` (empty collections, tombstone purged, host intact, signed-out refused, `delete_uid` N+1), `spectate`, M4 demo; bodies strict-parsed with `sv`. App Check/signing/disabled-user/trigger shapes in smoke. **Not proven:** trigger redelivery/540 s budget; no `deleteGame`/trigger in smoke until first staging `deleteGame`/M7 redrive.

**Table-talk suite.** `table-talk.test.ts`: strict refusals pre-version; eight ids over two rounds; caller/stored live views carry `players[].talk`; second emote `ALREADY_TALKED` (`ok, reason, sv, version`, no `detail`); `rounds/1`/`history` no talk; round 2 `talk: null`; no talk collection. Picker/bubbles/a11y LLD 7 (§7.1a). **Not proven:** devices/i18n, staging backfill of pre-rev-7 docs, dedicated talk limit.

**Command suite.** Verified-email host + three `seat:` sessions (`ep: 0`, emulator-only `storeHarness` `testSeat`) play `startGame` → `saveDraft`/`finishWriting` → submissions → `closeSubmissions` → `pickWinner` → `endGame`; parses `CommandResponseSchema` (`sv === CONTRACT_V`), aggregate `version` nondecreasing, viewer `view.version` never backwards/over aggregate, phases `WRITING`/`PLAYING`/`FINISHED`; covers 10.2 rows, Replay (serial/8-parallel), crafted `cmd_uid` 600, Rejection `version`; strict arms; logs scan `*-SENTINEL-*`. App Check/`signBlob`/runtime shapes in smoke; `Shared NAT`/identity in identity suites; `Outcome mapping`/`Output strictness` unit. **Not proven over HTTP:** byte-for-byte `Non-leak equality`.

**Deck suites.** `functions/test-integration/deck/save-card.test.ts` and `edit-deck.test.ts` over the Node bundle: `saveCard` add/remove by `cardKey`, cleaned text, near-spelling separation, every phase including FINISHED/ENDED, host live seat under its host uid, missing/deleting `NOT_FOUND`, spectator/guest/host-without-live-seat/other-game-seat refusals, `MAX_HELD_CARDS` and `CONTENT_REJECTED`, another seat's saves doc untouched, no aggregate/version/event/view change, `save_uid` N+1 `RATE_LIMITED`; `editDeck` five ops, cleaned name/card, duplicate `cardKey` no-op, `MAX_DECKS`/`MAX_DECK_CARDS` caps including concurrent attempts, missing/another-account `NOT_FOUND` with owner decks untouched, bad text `CONTENT_REJECTED`, `deck_uid` N+1 `RATE_LIMITED`, no host profile created. `claim.test.ts` covers the two-identity seat-save/`startClaim`/`previewClaim`/`claimCards` flow including post-ticket saves, same-account preview and no-op repeat, byte-identical `NOT_FOUND` for unknown/expired/malformed/missing-or-deleting-game/other-account-claimed tickets, atomic unheld `INVALID_ARGUMENT` and missing/other-account deck `NOT_FOUND`, atomic `MAX_DECK_CARDS` including concurrent adds, duplicate/empty `adds` and same-deck order, `startClaim` seat/host/phase/deletion rules, role refusals, concurrent different-account and same-account claims, and the shared `claim_uid` 20/h bucket at N+1. Card text, deck name, deck id and dynamically recorded tickets carry sentinels for the log scan; rejection bodies echo none. Unit `functions/src/deck/deck.test.ts` and `claim.test.ts` own the pure deck and claim helpers. **Not proven here:** the 10.6 web bookmark controls, shared lazy saves listener and seat leave warning (owned by the web tests, LLD 8 section 9); remaining web screens, claim/sort/share and e2e (10.7–10.10).

### 10.3 Registry tests (unit, `bun test functions/src/api`)

Registry = `exports.json` callables; specs declare all fields; builders raw-IP-free; spy proves order. `callable.test.ts`: keys, options/`__endpoint`, auth presence, `internal`, builder no IP, gate, shape failure (paths only), rejections, `StoreError` table (+ forced-ABORTED `store-mapping.test.ts`), strict output, `api.done`, seat cross-check; `consume` `NO_LIMITS` no secret, empty salt fail-closed, 32-hex `ipHash`, `ip.unresolved` IP-only. Emulator `gate` proves HTTP gate (G3 bucketless writes none). Shapes/salts pinned on registry/`__endpoint`: `command` 512MiB/30 s/20/40 + salts; `ping`/`gateSpec` 256MiB/10 s/3/20 none; `command` builder = 7.3 row; `defaultSeatGuard`/`rejectingGuards`; contract schema arms (`callables.test.ts`/`host.test.ts`); host `allow`/`RT.host`/salts; `beforeEmailSent` `us-central1`/5 s/salts; `emailGuard.test.ts`, `principal.test.ts` (ID1); identity shapes/salts (`RT.rejoin`/`RT.spectate`/`RT.reissue`/`RT.delete`), 17-callable/20-export list, per-spec `allow`, no `gameIdOf` on `rejoin`/`spectate`/`editDeck`, `saveCard`/`startClaim` `gameIdOf`; the five deck/claim callables' `RT.host` shapes, `allow`/`gameIdOf` and `claim_uid` builders, and `index.test.ts` entry exports; pure `identity/*.test.ts`, `deck/*.test.ts`, `notify/subs.test.ts`.

### 10.4 Client/server compatibility test

1. **Schema diff gate** (`bun run test:compat`, every PR): regenerates JSON Schema for every `CALLABLES` request/response, compares `compat/v{CONTRACT_V}.json` per 2.6: request gains optional props only; required props unchanged; response/view props only added; enum members added in responses/views, never removed; failure bumps `CONTRACT_V` with adapter, never edits snapshot.
2. **Old-client fixtures**: per version, recorded requests (`compat/fixtures/v{N}/*.json`) replay against current bundle (or same typed rejection); recorded responses parse with old loose schemas.
3. **Outdated-client path**: raised `MIN_V` answers old fixture `CLIENT_OUTDATED`; web shows reload screen (Playwright, LLD 7).
4. **View skew**: `ViewDoc.schema` > client `VIEW_SCHEMA` hard-blocks; extra fields render.

**Implementation.** Item 1: `scripts/compat.ts` (§2.6), own `verify` step before `git diff --exit-code` (`test:compat`); unit `compat.test.ts` CT1-CT19 (CT13 `anyOf`/`oneOf`, CT14 options, CT18 fail-closed keyword, CT19 `items` removal) in `bun run test`. Violations name callable/side/path; gate read-only. Item 2 **deferred to first release tag** (ruling 2); items 3-4 future. Structural only: misses ignored optional fields and narrowing `superRefine` (CT17 gap).

### 10.5 Smoke (LLD 0 `scripts/smoke.ts`)

One deployed run proves:
- `ping` with App Check token `ok:true` on Node 22; without fails `unauthenticated`/`failed-precondition`.
- `lobbyInfo({v, target:{code}})` random valid 4-letter code: `ok:true, joinable:false` with token, rejected without; random avoids collisions/`code_code` accumulation (unit test requires 3 distinct codes).
- §7.2 forged-`X-Forwarded-For` probe: 12 `rejoin` calls on one absent game id, different forged leftmost, App Check, 22-char base64url secret; 1-11 `NOT_FOUND`, 12th `RATE_LIMITED`; earlier `RATE_LIMITED` → `inconclusive`; 12th `NOT_FOUND` fails. Locks runner IP bucket 1 h.
- Signer-gated identity probe if `SMOKE_IDENTITY_SIGNER` names `fn-runtime`: custom token `smoke-<uuid>` `{ep: 0}` via IAM `signBlob`; sign in **with `X-Firebase-AppCheck`**; assert `ep` 0; disable via Auth admin REST; fresh token fails `USER_DISABLED`; delete + verify absent in `finally` after any sign-in **attempt** (2xx without `idToken`/dropped connection still deletes); failed delete fails run, uid redacted; unset skips. One real Auth user per run. Header `{alg: RS256, typ: JWT}`, no `kid`.
- Every declared query (LLD 3 section 4) runs `limit 1` via Firestore REST `runQuery`, including `listGamesByHost`.
- App Check debug token minted/registered/deleted when `APPCHECK_DEBUG_TOKEN` unset; exchanged for real JWT before calls.

**Not proven until merge run of `deploy-staging`:** probes against real front end, real `signBlob` mint/disabled-user refusal, App Check enforcement, declared indexes; IAM binding and `SMOKE_IDENTITY_SIGNER_STAGING` are post-merge operator actions (`verify-staging.sh` V8).

## 11. Invariants

### 11.1 HLD A1 to A4

| # | Mechanism | Tests |
|---|---|---|
| **A1** one `Principal` per request or rejected before other components | Steps 2/5; `principalOf` total (LLD 4 ID1); no handler without `principal`; `guest` only where `allow` | 10.2 auth-missing/wrong-principal rows; pipeline-order spy |
| **A2** commands authorized by in-game role, not client claims | No role field in request schemas; `toActor` carries `uid`; Engine `actorRole` decides; spectators only `castVote`; server-only unreachable (API4) | no-authority-fields; wrong-principal rows; Engine E1 |
| **A3** responses contain only Projector output or named DTO | Strict output parse every response (API8); `makeProjector` views re-parsed with `GameViewSchema`; non-game callables return named DTOs | output-strictness, sentinel rows |
| **A4** join/sign-in rate-limited per IP and code | 7.3 buckets; `beforeEmailSent` where available (8.1); rest is Firebase's | rate-limit rows; shared-NAT; LLD 4 ID11 |

### 11.2 New API invariants

| # | Invariant | Mechanism and tests |
|---|---|---|
| **API1** | Deployed callables use `defineCallable` with explicit `allow`/`limits`/`runtime`, `enforceAppCheck: true`; `REGISTRY`/`exports.json`/bundle agree | Registry tests (10.3); check-bundle; P12 |
| **API2** | 4.1 order fixed: no handler before auth presence, gate, parse, rate limit, principal; zero reads before limiter | Spy order test; malformed-request zero-read |
| **API3** | Response body one strict arm; `detail` in `DETAIL_BY_CODE[reason]`; fixed `HttpsError` messages; no echoed values | Output-strictness, error-closure, non-leak tests |
| **API4** | `command` accepts exactly 16 client types; server-only set unreachable; spectator only `castVote` | Server-only-type rows; `ClientCommandType` test |
| **API5** | `(actor, idempotencyKey)` at most once/game; replay returns original `version` + current view; different command with same key errors, applies nothing | Replay, STALE-after-ledger, key-reuse rows |
| **API6** | `expectedVersion` required for five round commands, passed untouched; ledger before `STALE` | Schema test; STALE rows |
| **API7** | Limits before case-distinguishing lookup; multi-bucket atomic; counters keyed hashes only, expire; locked denies uncounted | Limiter tests (7.4); no-raw-values scan |
| **API8** | Success bodies strict-parsed before leaving; unparseable = `internal`, never sent | Output-strictness row |
| **API9** | Within `CONTRACT_V` additive only; `v < MIN_V` → `CLIENT_OUTDATED` pre-parse; every body `sv`; higher view schema detected client-side | Compat gate; outdated-client/view-skew tests |
| **API10** | Logs/errors never contain bodies, keys (or join hash), payload ids, tokens, secrets, raw IPs, emails, room codes, names, card text | Sentinel scan (LLD 0 P19) + keys/fingerprints |
| **API11** | Rejections never failures; failures never `ErrorCode` body; retryable vs definitive by `HttpsError` code | Outcome-mapping row; log classification |
| **API12** | `@dc/contracts` depends only on zod; no Node/Bun/Firebase import; Node + browsers | Isolation test; lint P5 |
| **API13** | `rejoin_fail_game` bounded DoS: invite holder locks one game's new-device rejoin 15 min, not signed-in seats/other games; self-expires | `rejoin_fail_game` row |
| **API14** | Caps/text limits single-sourced (`MAX_TOTAL_JOINS`/`MAX_VOTES`/`TEXT_LIMITS`); `join_cap`/`vote_cap`/`seat_revoked` in `DETAIL_BY_CODE`; `registerPush` shape per LLD 6 2.2 | Limits-export, push-schema, seat-revoked rows |
| **API15** | `deleteGame` replay is `NOT_FOUND`, never `replay:true`; client treats as success | `deleteGame` row |

## Open questions / conflicts

1. **`callable()` vs `defineCallable`. Resolved (C-CALLABLE).** `defineCallable` in `functions/src/api/callable.ts`; `callable` deprecated alias; LLD 0 aligns.
2. **`idemKey` vs `idempotencyKey`. Resolved (C-IDEM).** Wire `idempotencyKey`; `idemKey` internal Store only.
3. **Client IP (open).** LLD 4 conflict 11 assumed `rawRequest.ip`; here last `X-Forwarded-For` entry (`TRUSTED_HOPS`), per-IP skipped if unresolved. Open until merge `deploy-staging` smoke (10.5) passes.
4. **`code_ip`. Resolved.** Counts misses, refunds hits (LLD 4 8.3 adopts); guessing economics within `1 - p` (`p` ~0.001); hit load bounded by `join_ip`/`join_game_code`/`code_code`.
5. **Logger fields (open).** LLD 0 typed set lacks `callable`, `principalKind`, `clientV`, `replay`, `bucket`, `retryAfterMs`, events `api.done`, `api.detail.stripped`, `ip.unresolved`; section 9 adds them + log-only reasons. Open until LLD 0 lands.
6. **Engine additions.** (a) Resolved (C-CAPS, LLD 1 7.1): `join_cap` (`totalJoins >= 50`, `ROOM_FULL`), `vote_cap` (`votes.length >= 1500`, `VARIANT_UNAVAILABLE`), exact details/constants. (b) Details closed in `DETAIL_BY_CODE`. (c) Engine imports contracts types/tuples. (d) Resolved: `variants`/`spectators` whole; LLD 1 replaces (conflict 10).
7. **HLD 4.3 amendment.** Adds `NOT_PLAYABLE`/`INVALID_ARGUMENT`/`VARIANT_UNAVAILABLE`, gate-only `CLIENT_OUTDATED`; HLD 4.2/5 need `v`/`sv`, separate create/delete, `replay`.
8. **Replay. Resolved.** Original `version` + current view; may be < `view.version` (LLD 3 conflict 10, LLD 2 8.4); LLD 7 orders by `view.version`.
9. **`hostProfile`.** Server-verified callable (`functions/src/identity/host.ts`); shares `ensureHostProfile`; droppable.
10. **Settings patch.** Complete `variants`/`spectators` when present; same under merge or replace.
11. **Edge vs Engine ranges.** `WIRE_TEXT_MAX`/`WIRE_DRAFT_MAX` (400/40) above Engine limits incl. late-joiner `writeTarget` (>10 red); `CardId` accepts `a-z0-9`.
12. **Game existence oracle.** Spectator `command` distinguishes real (`NOT_AUTHORIZED`) vs unknown (`NOT_FOUND`); 119-bit IDs in invite links; accepted (guard order).
13. **`pushSubs` key. Resolved by LLD 6 2.** `{uid}_{gameId}` + `devices` by `deviceId` (max 5); optional `deviceId` (3.3).
14. **Runtime options. Resolved (issue #6).** `cpu: 1`, 256MiB, concurrency 80, `consumeAppCheckToken: false`, `enforceAppCheck: true`, `COMMAND_MIN_INSTANCES` deploy on `firebase-functions` 7.4.0; `serviceAccount` CLI-resolved (bare form fails Secret Manager with a secret); prod `minInstances: 1` costs a little.
15. **Preview channels. Resolved (issue #8).** Previews call staging `main` (LLD 0 conflict 1); `v` gate + 2.6 safe for compatible changes; breaking changes deploy `CONTRACT_V` handling first.
16. **Hot counters.** Shared-NAT burst writes `join_ip` 10×/s (>~1 write/s/doc); retries + short burst accepted; shard if contention appears.
17. **Per-email `beforeEmailSent`. Resolved (issues #7 and #41).** Supported by `firebase-functions` 7.4.0; `us-central1`, both salts, Identity Platform `beforeSendEmail`; no recipient → only `email_ip` (`email_addr` removed, 8.1); real invocation unproven until staging deploy + LLD 4 §13 probe; deleting leaves IP registration (PATCH to clear).
18. **Timeout vs transaction time.** 30 s limit shorter than worst-case 8 lock attempts; timeout = "unknown", same-key retry resolves; lower `maxAttempts` or raise limit if needed.

## Interfaces to other LLDs

| LLD | This LLD provides | Expects |
|---|---|---|
| 0 Platform | `defineCallable`/`callable` (P12), `exports.json` callables + `beforeEmailSent`, reserved names (3.1), runtime options (3.2), params, `lobbyInfo` smoke target, section 9 metrics/alerts, `contracts` rules | Logger fields/events (conflict 5); salts/`SEAT_DERIVATION_KEY`; `rateLimits` TTL; emulator `clock()`/`faults` (P9); App Check + smoke; runtime options (conflict 14); blocking function |
| 1 Engine | Authoritative zod payloads; `Command`/`ClientCommand`/`ErrorCode`/enum tuples/`MAX_TOTAL_JOINS`/`MAX_VOTES`/`TEXT_LIMITS`/`DETAIL_BY_CODE`; `toEngineCommand`; `RATE_LIMITED` only here | `decide` unchanged; `join_cap`/`vote_cap` (conflict 6); details in `DETAIL_BY_CODE`; types from contracts; `expectedVersion` per LLD 1 5.3 step 3 |
| 2 Projector | Strict/loose `GameView`/`ViewDoc`/`RoundDoc` schemas; response view strict re-parse (API8); enum equality tests | `project` returns contracts `GameView`; LLD 2 4.2 fidelity; `PROJECTOR_REV` bump; `makeProjector(next)(viewerFor(...))` in `CommandOutcome.view` |
| 3 Store | One `runCommand` per command (`meta.fp`); `createGame`/`deleteGame` (LLD 3 6.1/6.4); `listGamesByHost` query; `StoreError`→`HttpsError`; limiter under `rateLimits` | `CommandOutcome` (5.1, `meta` echo, `replay`); `StoreError` kinds; `fp`-compatible `meta` ≤1 KiB; ledger-before-`STALE`; index; TTL (ST11); size/write caps as failures |
| 4 Identity | `principalOf` then `assertSeatLive`; per-callable `allow` (3.1); schemas/callables for identity set; `limits.consume/refund/fail`; 7.3 buckets + LLD 4 numbers; `beforeEmailSent` | `principalOf`, `toActor`, `assertSeatLive`, `ensureHostProfile`, deterministic join minting, body/`RejectionError` handlers; conflicts 2/4; `deleteGame` session recheck (ID12) |
| 6 Notifications & Scheduler | `registerPush`/`unregisterPush` schemas, auth (seat/host), `push_uid`; Scheduler uses `{kind:"system"}` + `markReminded` | Validation behind `registerPush` (conflict 13); subscription signatures `(uid, gameId, fcmToken, deviceId?)`; no card text (N2) |
| 7 Web Client | Typed `call()` from `CALLABLES`; `CONTRACT_V`/`sv`/`VIEW_SCHEMA` rules (2.6); retry table (6.5); key generation (6.3); `expectedVersion = view.version` (6.2); loose view schemas; enum default branches; per-code/`detail` errors | Sends `v`; serializes/debounces `saveDraft`; persists keys until definitive; hard block `CLIENT_OUTDATED`/unknown schema; soft banner higher `sv`; code+name to `joinGame`; `deleteGame` `NOT_FOUND` = success; orders snapshots `(version, viewsRev)`, responses `view.version`; `joinGame` key only `sessionStorage` until persisted; App Check first |
