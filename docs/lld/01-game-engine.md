# Deep Cuts: LLD 1, Game Engine

Status: Built: the engine, moderation mechanism, shared-card draft and selectors (sections 1–15). Designed only: `writeIn`, `redraw` and `castVote` (sections 5.5, 7, 8.4, 15) (M8); the real wordlist (section 12) (M8).

Companion: [gameplay.md](../gameplay.md) (rules source), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0). Specifies `packages/engine` (`@dc/engine`) minus Projector (LLD 2): pure deterministic core, Moderation, tests. gameplay.md silences carry one-line rationale; gaps in "Open questions". "Must" = testable. Invariants: E1–E18, M1–M4; Engine laws X1+.

## 1. Scope and principles

- Engine = pure `decide` + pure selectors; no I/O, clock, ambient randomness, Firebase (LLD 0 P5).
- Knows nothing of idempotency keys, transactions, Firestore docs, tokens, views; takes `Game`, command, `ctx`; returns new `Game`, events, side-doc instructions, or `Rejection`.
- Variability only via `ctx`: `now`, `rng`, `mintId`, `actor`, `drafts`; equal inputs (same `mintId`) -> byte-identical output (X3).
- `Game` plain JSON: no `Map`/`Set`/`Date`/`undefined`/classes (X2); survives JSON roundtrip + Firestore.
- Rules never branch on `now` (HLD 4.4, T3); timestamps recorded, two scheduler fields derived (4.2).

## 2. Package layout and constraints

```
packages/engine/
  package.json              # @dc/engine; exports "." -> "./src/index.ts"; deps: @dc/contracts only
  tsconfig.json             # lib ["ES2023"], types [] (LLD 0 5)
  tsconfig.test.json
  src/
    index.ts                # only public entry (2.1)
    types.ts                # domain types (3)
    errors.ts               # EngineInvariantError, reject() typed by DETAIL_BY_CODE
    rng.ts                  # makeRng(seed), rngFromRaw (raw uint32 sampling)
    registry.ts             # CommandSpec, CreateSpec, Registry, REGISTRY (5.5)
    decide.ts               # makeDecide(registry), decide = makeDecide(REGISTRY); guards 0-9
    settle.ts               # ordered settle slots (8.2)
    roles.ts                # actorRole, seatUid
    commands/               # lobby, writing, rounds, stalls, waiting, cards, delete, text (guard 8 helpers textRejection, cleanedText)
    rules/                  # playability, rounds, cards, membership, waiting, awards
    moderation/             # index (check, clean, nameKey), normalize (fixed-point fold, normalize, collapseRuns), wordlist (terms, allowlist; placeholder tokens until M8)
    selectors.ts            # read-only helpers for Projector/tests
    project/                # LLD 2
  test/                     # *.test.ts (bun:test + fast-check); helpers test/support/
```

- Lint/type (LLD 0 P5): no `firebase*`, `node:*`, `bun*`, `process`, `crypto`, `Date.now()`, `new Date()`, `Math.random()`, `setTimeout` in `src`; `Intl`, `String.prototype.normalize` allowed.
- Deps: `@dc/contracts` only (command/error types, `TEXT_LIMITS`; envelope validated there, no `zod`). Engine re-validates semantic ranges for safety (X1).
- Type ownership: `Command`, `ErrorCode`, payload shapes from `@dc/contracts` (LLD 5 zod; this LLD fixes fields). Domain types Engine-owned, never imported by `apps/web` (LLD 0 P5, open question 5 there).

### 2.1 Public exports

```ts
export { decide } from "./decide";                 // = makeDecide(REGISTRY); makeDecide internal for tests
export { EngineInvariantError } from "./errors";   // the one thing decide may throw; app maps to internal error
export { actorRole, seatUid } from "./roles";
export { makeRng } from "./rng";
export { check as checkText } from "./moderation";
export { PACK_IDS, getPack } from "./content";
export type { Pack, PackId } from "./content";
export * from "./selectors";          // section 14: every selector
export * as playability from "./rules/playability";
export type { Game, GameDrafts, Draft, Player, Card, Round, RoundSummary, RoundRecord, Settings, Vote,
              DomainEvent, Accepted, DraftChange, Phase, PlayerStatus, RoundPhase, Pools, Submission, Rejection, Ctx, Rng, Actor, Roles, CardKind, Result, Awards, Podium } from "./types";
export { project, makeProjector, viewerFor, viewersOf, docIdOf, fanOut, draftRegion, toRoundDoc, projectFeed, PROJECTOR_REV, VIEW_REGION_FIELDS, DRAFT_REGION_FIELDS } from "./project";   // LLD 2
export { REMINDER_INTERVAL_MS } from "./rules/waiting";
// MAX_TOTAL_JOINS, MAX_VOTES from @dc/contracts (9.1)
```

Also exports `isSeatedStatus`, `isDepartedStatus`, `TalkEmoteId` (`@dc/contracts`), `playability` namespace (`MIN_PLAYERS`,`HAND`,`NEW_DECK_RED`,`rMin`,`gMin`,`defaultTarget`,`totals`,`meetsMinimums`,`writeCounts`), Projector types `Viewer`/`ViewTarget`/`ViewWrite` (LLD 2 2; internal test seams `fanOutWith`,`assertViewDoc`,`utf8Length` not exported), `PACK_IDS` (`["family","adult"]`), `getPack`, `Pack`/`PackId`; `Settings`/id types from `@dc/contracts`; `Rejection` Engine's own (5.3). Raw pack arrays (`FAMILY_RED`,`FAMILY_GREEN`,`ADULT_RED`,`ADULT_GREEN`) internal; `getPack` returns frozen data: family, or adult (family arrays then extras), equal each call; `src/index.test.ts` pins. Internal: commands are registry rows via `decide`; `draw`,`topUp`,`activateReady`,`nextJudge`,`openRound`,`beginPlay`,`closeRound`,`resolveRound`,`voidRound`,`clearTalk` are `rules/` helpers; `seedPack` internal to `commands/writing.ts`; `TALK_EMOTES`/`TalkEmoteSchema` in contracts (LLD 5 2.1).

## 3. Domain model

### 3.1 Identifiers and cards

```ts
// GameId, PlayerId, CardId, SubmissionId, Uid, Settings from @dc/contracts (re-exported).
type GameId = string; type PlayerId = string; type CardId = string; type Uid = string;
type SubmissionId = CardId;
type CardKind = "red" | "green";
interface Card { kind: CardKind; text: string }
```

- **PlayerId**: `p_` + 8 base-36 (`[a-z0-9]{8}`), app-minted for `join` (seat uid/token need it first, 6); host PlayerId supplied in `createGame`.
- **CardId**: `c_` + 10 base-36 (`[a-z0-9]{10}`) from `ctx.mintId()` (CSPRNG, 5.2). Collision with `cards`: retry up to 16 then `EngineInvariantError` (`mintCardId(ctx,cards)`, `rules/cards.ts`; malformed id throws at once; caller registers each before next mint). Never from replayable `rng`. Non-sequential; `finishWriting` reshuffles pools and rebuilds `Game.cards` in sorted-key order so batches cannot leak authorship (E8, test-pinned).
- **SubmissionId = CardId of played card.** Opaque, uncorrelated with owners. Votes/`pickWinner` carry `(round,cardId)`; round implicit for current round.
- Text lives once in `Game.cards`; zones hold ids. E5 is a set check; text stays out of events.

### 3.2 Aggregate

```ts
type Phase = "LOBBY" | "WRITING" | "PLAYING" | "FINISHED" | "ENDED";
type RoundPhase = "SUBMITTING" | "JUDGING";
// writing: not finished; ready: finished (awaiting play/boundary); active: in play with hand; left|removed: departed
type PlayerStatus = "writing" | "ready" | "active" | "left" | "removed";

interface Player {
  id: PlayerId; uid: Uid;                 // hostId for host seat else seatUid(gameId,id)
  name: string; joinOrder: number;        // monotonic per game, never reused
  status: PlayerStatus;
  hand: CardId[]; scorePile: CardId[];    // scorePile = green
  writeTarget: { red: number; green: number } | null; // null in LOBBY
  writeProgress: { red: number; green: number };      // saved-draft counts (4.1); full draft === writeTarget
  powerUsage: { writeIn: boolean; redraw: boolean };  // server-only once-per-game (E16); owner-only projection (K-A)
  departure?: { round: number | null; withdrawn: boolean }; // evictPlayer: open round (null WRITING), had played; absent seated; public (LLD 2 5.1)
  talk?: TalkEmoteId;                      // emote this round/epoch (TALK_EMOTES); cleared by openRound/FINISHED/endGame/eviction; public live (LLD 2 5.1)
}

// Settings from @dc/contracts (SettingsSchema).
interface Settings {
  targetOverride: number | null;          // 2..10; null = defaultTarget(N at start)
  profanity: "on" | "off";                // names/cards/pitches (M2)
  pack: "family" | "adult";               // built-in pack; LOBBY-only, materialised at startGame
  variants: { pitch: boolean; writeIn: boolean; redraw: boolean; peoplesChoice: boolean };
  spectators: { enabled: boolean; vote: boolean };    // vote meaningful only with peoplesChoice
  writeCountsOverride: { red: number; green: number } | null;  // unused by any command; compat-pinned (9.3)
}

interface Pools { redDeck: CardId[]; redReserve: CardId[]; redDiscard: CardId[]; greenDeck: CardId[]; greenDiscard: CardId[] }
// redReserve = pack red tail: after redDeck empty, before discard reshuffle (8.4). greenDiscard unused, always empty (Q6). Queues: draw index 0; returned appended.

interface Submission { playerId: PlayerId; cardId: CardId; pitch?: string;
  writeIn?: true }                        // server-only, only while open; never events/records/other views (K-A)

interface Round {
  number: number;                         // history.length+1; voided rounds reuse number
  judgeId: PlayerId | null;               // null only paused after judge evicted with no other active (8.3)
  judgeReassigned: boolean;               // set by reassignJudge not rotation; void keeps judge (8.3)
  greenCardId: CardId;
  phase: RoundPhase;
  roster: PlayerId[];                     // active at open (judge incl.); fixed
  submissions: Submission[];              // owners recorded, hidden pre-resolution (E9)
  revealOrder: CardId[] | null;           // set once at close (E10)
  played: PlayerId[];                     // snapshot by closeRound (submission order); [] in SUBMITTING; pruned by evictPlayer/reassignJudge not removeCard; authors only (OQ20, #28)
  openedAt: number;
  changedAtVersion: number;               // last judge/phase/voiding change or removeCard touching revealed play/green (STALE, 5.3, 8.6)
}

interface RoundSummary { round: number; judgeId: PlayerId; greenCardId: CardId;
  plays: { playerId: PlayerId; cardId: CardId }[]; winnerCardId: CardId; winnerId: PlayerId }

// games/{id}/rounds/{round}; immutable (S3); returned by decide, not in Game.
interface RoundRecord extends RoundSummary {
  green: { id: CardId; text: string };
  playsDetail: { playerId: PlayerId; cardId: CardId; text: string; pitch?: string }[];  // revealOrder
  absent: PlayerId[];                     // non-judge roster non-players
  resolvedAt: number;
}

interface Vote { round: number; voter: string; cardId: CardId }   // "p:{playerId}" | "s:{uid}"

interface Game {
  id: GameId; roomCode: string; hostId: Uid; createdAt: number;
  version: number;
  totalJoins: number;                     // +1 per successful join, never decremented (LOBBY leavers incl.); 0 at createGame (host not a join)
  phase: Phase; paused: boolean;          // derived but stored for scheduler
  settings: Settings;                     // settings.pack = built-in pack; only source
  target: number | null;                  // frozen at startGame
  writeCounts: { red: number; green: number } | null;   // per-player counts, frozen at startGame
  cards: Record<CardId, Card>;            // registry; card in exactly one zone (E5)
  players: Player[];
  pools: Pools;
  round: Round | null;                    // non-null only PLAYING
  judgeCursor: number | null;             // joinOrder of most recent judge (survives leaving)
  history: RoundSummary[];
  votes: Vote[];
  winnerId: PlayerId | null;              // set on FINISHED
  waitingOn: PlayerId[]; waitingSince: number | null; reminderDueAt: number | null; episode: string | null;
  episodeGen: number;                     // +1 per episode start (incl. un-pause); 0 at createGame (K-E)
}

// Not in Game; games/{id}/drafts/{playerId}; only place authorship exists (E8). `shared` is written only when non-empty.
interface Draft { red: string[]; green: string[]; shared?: string[] }
type GameDrafts = Readonly<Record<PlayerId, Draft>>;
```

**Zones.** `hand(p)`, `scorePile(p)` (green), `redDeck`, `redReserve`, `redDiscard`, `greenDeck`, `greenDiscard`, `round.submissions[].cardId`, `round.greenCardId`; each registry card in exactly one (E5). `redReserve` never `existing` for write counts (9.3).

**Derived** (selectors; stored only where noted): `seated = status in {writing,ready,active}`; `active`; `N = seated.length`; `paused` (stored); `expected = round.roster ∩ active − judge`; `waitingOn`.

## 4. Mapping to Firestore (high level; LLD 3 owns the schema)

### 4.1 What lives where

| Engine concept | Stored in | Notes |
|---|---|---|
| `Game` (3.2) | `games/{gameId}` | Includes `cards`, `history` (id-only summaries), `votes`. Worst case 10 players, 180 written cards, ~90 rounds: well under 1 MiB. Votes capped `MAX_VOTES`. |
| `Draft` per player | `games/{gameId}/drafts/{playerId}` | Engine never holds drafts in `Game`; app reads actor's draft doc in transaction, passes `ctx.drafts`. `Draft.shared?` (up to `SHARE_CAP`; omitted when empty) is the player's optional shared-card list from the deck library (LLD 8 5.1). |
| `RoundRecord` | `games/{gameId}/rounds/{n}` | Returned in `Accepted.roundRecords` by `pickWinner` only; never edited (S3). |
| Domain events | `games/{gameId}/events/{version}` | One doc per `aggregateChanged:true` accepted command (versions contiguous; `events` may be `[]` for `markReminded`, count-only `saveDraft`, `setTableTalk`). `{version,at,commandType,events[]}` + `seed` + `actorPlayerId?`, omitted for `finishWriting`/`writeIn` (C-EV, E8). `writeIn` records `commandType:"confirmSubmission"` (K-A). |
| `Draft` changes | drafts doc | `Accepted.draftChanges` (`draft:null` = delete). |

`writeProgress` mirrors draft counts on aggregate so host/player see "cards still to write" without drafts; `saveDraft` bumps aggregate only when counts change (typing/editing does not), avoiding per-keystroke fan-out; other effects go to drafts doc.

### 4.2 Scheduler denormalization (T1, T3)

Engine maintains these top-level fields in `settle` (8.2) after every accepted command:

| Field | Meaning |
|---|---|
| `waitingOn` | WRITING: seated `writing`. SUBMITTING: `expected` without submission. JUDGING: `[judgeId]` (`[]` if null). PLAYING adds every seated `writing` (late joiners). Else `[]`. Computed even paused. Single definition (K-E); LLD 3/6 use it. |
| `episode` | Wait key: `"writing"` in WRITING, `"{round}:{roundPhase}:{judgeId}"` in SUBMITTING/JUDGING; `null` paused, `waitingOn` empty, or other phase. |
| `episodeGen` | +1 on new episode start (triggers below, incl. un-pause), never otherwise. Distinguishes same-key episodes. Reminder rows/sweep compare `(episode,episodeGen)`. |
| `waitingSince` | `ctx.now` at episode start; `null` if `episode` null. Late joiner `writing` joins `waitingOn` any phase without changing episode/`episodeGen`/`waitingSince`: next reminder, no push (in app). |
| `reminderDueAt` | `waitingSince + REMINDER_INTERVAL_MS` (24 h) at episode start; `markReminded` advances to `ctx.now + REMINDER_INTERVAL_MS` (7.4); `null` when `episode` null. |

New episode starts on writing start, round open, close (JUDGING), judge change, void, un-pause. `rules/waiting.ts` `waitingFields(game,now,episodeStarted)` implements: starts when caller says (`episodeStarted`: void/reopen may repeat key) or computed key differs from stored `episode` (covers writing start, un-pause, open, close, judge change); `episodeGen` +1 exactly then. Submitting/finishing/late-join changes `waitingOn` but not episode. Query `reminderDueAt <= now` on single-field index, no `paused`/`phase` filter; non-null only while waiting (WRITING/PLAYING, not paused), so exact (LLD 3 7).

Scheduler never writes fields (HLD T1). `markReminded` (7.4) via ordinary transaction; no domain event; aggregate change makes Store write one `Reminder` outbox row same txn (LLD 3 7), delivered LLD 6.

## 5. `decide`: signature, ports, ordering

### 5.1 Signature

```ts
declare function decide(state: Game | null, cmd: Command, ctx: Ctx): Result<Accepted, Rejection>;
// state null only for createGame; other commands with null state -> NOT_FOUND.

type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

interface Ctx {
  now: number;                 // epoch ms; only time input (T3)
  rng: Rng;                    // per-command; shuffles and first judge only
  mintId: () => CardId;        // CSPRNG, non-replayable; only card-id source (5.2)
  actor: Actor;
  drafts: GameDrafts;          // read-only snapshot needed by command (actor's only, saveDraft/finishWriting)
}
type Actor = { kind: "user"; uid: Uid } | { kind: "system" };   // system only markReminded

interface Accepted {
  state: Game;                 // version = old+1 iff aggregateChanged
  aggregateChanged: boolean;   // false only saveDraft changing no counts
  events: DomainEvent[];       // section 11
  draftChanges: { playerId: PlayerId; draft: Draft | null }[];
  roundRecords: RoundRecord[];
  seed: string;                // ctx.rng.seed
  redactEnvelope: boolean;     // true finishWriting/writeIn: app writes neither seed nor actorPlayerId (C-EV)
  deleteGame?: true;           // deleteGame only: app performs S5 instead of committing state
}
```

- `decide` never throws for any input (X1); malformed payloads `INVALID_ARGUMENT`. Internal invariant violations (bug, e.g. empty green deck) throw `EngineInvariantError`; app maps to internal error, nothing commits.
- Never mutates `state`/`cmd`/`ctx` (X4); returns structurally shared copies; tests deep-freeze inputs.
- Rejection returns no partial state (E1,E2).

### 5.2 The `Rng` port

```ts
interface Rng {
  readonly seed: string;
  int(maxExclusive: number): number;          // uniform [0,max), rejection-sampled, no modulo bias
  shuffle<T>(xs: readonly T[]): T[];          // Fisher-Yates, new array
}
declare function makeRng(seed: string): Rng;  // xmur3(seed) -> sfc32; pure, no globals
```

`int(1)`=0 no draw; invalid max (not integer 1..2^32) throws `EngineInvariantError`. `rngFromRaw(seed,nextU32)` same sampling over raw uint32 source; tests pin rejection sampling/draw order with scripted source; `test/rng.test.ts` golden vectors pin `makeRng` stream (in-test copy of algorithm).

- App draws fresh 128-bit seed/request from CSPRNG, calls `makeRng(seed)`, stores `seed` in EventDoc for non-id-minting commands. Repeating `decide(stateBefore,cmd,{now,rng:makeRng(seed),...})` reproduces shuffles/first judge (debugging). Card ids from `ctx.mintId()` never stored with seed. `finishWriting`/`writeIn` EventDocs omit `seed` and `actorPlayerId` (replaying known appended batch would reveal author, E8). Payload not logged; reproducing needs client payload or idempotency ledger.
- Draw order = algorithms in 8; non-shuffling/non-minting commands never touch `rng`.
- Uses: deck shuffles (`beginPlay`, `finishWriting`, red reshuffle, returned hands/piles), first judge (`rng.int(active.length)` over actives by `joinOrder`), `revealOrder` at close.
- Tests: `scriptedRng`, counter `mintId`.

### 5.3 Guard order (fixed, for testability and non-leakage)

Order; first failure rejects.

0. **Known command.** Non-object `cmd` or `type` not own registry key: `INVALID_ARGUMENT`, before anything (junk learns nothing, not even `NOT_FOUND`).
1. **Existence/terminal.** `state===null` (non-create): `NOT_FOUND`. `ENDED` rejects all except `deleteGame` with `WRONG_PHASE` (no detail). `createGame`: non-null state `WRONG_PHASE` (no detail), then only steps 2,7,8.
2. **Actor class.** Eligible (host-only/seated-only/anyone)? Else `NOT_AUTHORIZED`; non-member learns nothing else.
3. **Staleness.** `expectedVersion` present, round command (`confirmSubmission`,`writeIn`,`closeSubmissions`,`pickWinner`,`passJudging`), `state.round` exists, `expectedVersion < state.round.changedAtVersion`: `STALE`. Missing/non-integer skipped; guard 7 rejects `INVALID_ARGUMENT` for stale commands (cannot bypass). Judge/phase/voiding change bumps (not others' version bump); `removeCard` bumps on revealed play removal/current green replacement (8.6); eviction removing submission does not (8.5 step 1).
4. **Phase** `WRONG_PHASE`.
5. **Pause** `PAUSED` for "needs play" commands (7.1).
6. **Fine role** (judge/non-judge, roster): `NOT_AUTHORIZED`.
7. **Payload shape/ranges**: `INVALID_ARGUMENT`.
8. **Moderation**: `CONTENT_REJECTED` (detail reason, never matched word).
9. **State preconditions**: `NOT_IN_HAND`, `ALREADY_SUBMITTED`, `NAME_TAKEN`, `ROOM_FULL`, `NOT_FOUND`, `NOT_PLAYABLE`, `VARIANT_UNAVAILABLE`.

Rejections never reveal hidden state (HLD 4.3): `pickWinner` unknown/not-in-round both `NOT_FOUND` no detail; `confirmSubmission` not-held `NOT_IN_HAND` whether card exists elsewhere or not.

```ts
type ErrorCode = /* HLD 4.3 */ "NOT_AUTHORIZED" | "WRONG_PHASE" | "STALE" | "NOT_IN_HAND" | "ALREADY_SUBMITTED"
  | "ROOM_FULL" | "NAME_TAKEN" | "CONTENT_REJECTED" | "PAUSED" | "RATE_LIMITED" | "NOT_FOUND"
  /* PROPOSED additions, open question 1 */ | "NOT_PLAYABLE" | "INVALID_ARGUMENT" | "VARIANT_UNAVAILABLE";
interface Rejection { code: ErrorCode; detail?: string }   // short fixed enum, never hidden state
```
Engine `Rejection` != wire `Rejection` in `@dc/contracts` (adds `ok`,`version`,`sv`,`retryAfterMs`; LLD 5 maps). `ErrorCode` and `DETAIL_BY_CODE` are contracts'; `reject(code,detail?)` in `errors.ts` types detail per code (`tsc` enforces). `RATE_LIMITED` never produced.

### 5.4 Time (T3)

`ctx.now` read only to write `createdAt`, `Round.openedAt`, `RoundRecord.resolvedAt`, `waitingSince`, `reminderDueAt`. `REMINDER_INTERVAL_MS=86_400_000`. No guard/transition/selection depends on `now` (X5).

### 5.5 Registry and `CommandSpec` (1.2)

`decide=makeDecide(REGISTRY)`. `registry.ts` one row per command: five lobby, `startGame`, `saveDraft`, `finishWriting`, `confirmSubmission`, `closeSubmissions`, `pickWinner`, `passJudging`, `endGame`, `markReminded`, `removeCard`, `deleteGame`, `setTableTalk`; `writeIn`/`redraw`/`castVote` M8 (unregistered -> guard 0 `INVALID_ARGUMENT`; E16, heavy-redraw X6, castVote-X9 proofs deferred with them, #54). Ladder also proved via `makeDecide(fixtureRegistry)`.

Row maps 5.3 to `actor`(2), `stale`(3), `phases`/`phase`(4), `needsPlay`(5), `role`(6), `payload`(7), `moderation`(8), `preconditions`(9), `handle`. `handle` returns `{state,events,draftChanges,roundRecords,redactEnvelope,aggregateChanged}` (optional `deleteGame`,`episodeStarted`); `decide` runs `settle` with `ctx.now`/`ctx.rng` and bumps `version` once; handlers set `round.changedAtVersion=state.version+1` and never touch `version`. Guard 2 reads `cmd` defensively. `createGame` is `CreateSpec` (no state; guards 2,7,8; handler `version:0`, `decide` sets 1). No catch-all `try/catch`: only `EngineInvariantError` escapes.

## 6. Roles

```ts
interface Roles {
  host: boolean;                 // actor.uid === game.hostId
  playerId: PlayerId | null;     // seated (not left/removed) matching uid
  status: PlayerStatus | null;
  judge: boolean;                // playerId === round.judgeId
  spectator: boolean;            // no seat; includes departed and unseated host
}
declare function actorRole(game: Game, actor: Actor): Roles;
declare function seatUid(gameId: GameId, playerId: PlayerId): Uid;   // `seat:${gameId}:${playerId}` (tech-stack 4; LLD 4 ratifies)
```

- System actor (`markReminded`): no seat, not host, not `spectator`.
- Resolution by `uid` only; host seat `uid=hostId`; host powers never need seat (host may `leave` as player).
- Rejoin on new device keeps uid (LLD 4); no Engine sessions.
- `join` actor not yet member: app mints `playerId` + seat uid; Engine requires `actor.uid === seatUid(game.id, payload.playerId)` else `NOT_AUTHORIZED`.

## 7. Commands

Payload types (contracts turns these into zod). Every command carries `expectedVersion?: number` and app envelope fields; Engine ignores all except `expectedVersion`.

```ts
type Command =
  | { type: "createGame"; gameId: GameId; roomCode: string; hostId: Uid; hostPlayerId: PlayerId; hostName: string; settings?: Partial<Settings> }
  | { type: "updateSettings"; patch: Partial<Settings> }
  | { type: "join"; playerId: PlayerId; name: string }
  | { type: "leave" }
  | { type: "removePlayer"; playerId: PlayerId }
  | { type: "removeCard"; cardId: CardId }
  | { type: "startGame" }
  | { type: "saveDraft"; red: string[]; green: string[]; shared?: string[] }
  | { type: "finishWriting" }
  | { type: "confirmSubmission"; cardId: CardId; pitch?: string }
  | { type: "writeIn"; text: string; pitch?: string }
  | { type: "redraw" }
  | { type: "closeSubmissions" }
  | { type: "pickWinner"; submissionId: SubmissionId }
  | { type: "passJudging" }
  | { type: "castVote"; round: number; submissionId: SubmissionId }
  | { type: "setTableTalk"; emote: TalkEmoteId }                       // section 7.1
  | { type: "endGame" }
  | { type: "deleteGame" }
  | { type: "markReminded"; episode: string; episodeGen: number };      // system only, section 7.4
```

### 7.1 Command table

**Not built (M8).** The `writeIn`, `redraw` and `castVote` rows: no handler is registered. **Not built (M7).** Nothing issues `markReminded` outside tests; the command itself is built.

`NP` = needs play (`PAUSED` while `game.paused` in PLAYING). Listed rejections add to universal `NOT_FOUND` (null state), `WRONG_PHASE` (ENDED), `STALE`.

| Command | Actor | Phases | Extra preconditions/rejections |
|---|---|---|---|
| `createGame` | `uid===hostId` | (null state) | Host name Moderation `name` under new mode (`CONTENT_REJECTED` guard 8; cleaned stored); settings range (pack default `family`), ids well-formed, no `writeCountsOverride` (`INVALID_ARGUMENT`); non-null state `WRONG_PHASE` no detail |
| `updateSettings` | host | LOBBY any key; WRITING/PLAYING `profanity` only | Other key outside LOBBY incl. pack `WRONG_PHASE`; bad range/unknown pack/`writeCountsOverride` without existing cards `INVALID_ARGUMENT`; `variants`/`spectators` patch replaces whole object |
| `join` | uid=seatUid | LOBBY, WRITING, PLAYING | Guard 9: `NAME_TAKEN` (case-insensitive normalized, seated), `ROOM_FULL` seated>=10 (no detail), `ROOM_FULL` `join_cap` if `totalJoins>=50`; guard 8 `CONTENT_REJECTED` before `NAME_TAKEN` (via `nameKey`); FINISHED `WRONG_PHASE`; existing `playerId` record (incl. departed)/malformed id/non-string name `INVALID_ARGUMENT` |
| `leave` | seated player | LOBBY, WRITING, PLAYING | Evicts actor (8.5); FINISHED `WRONG_PHASE` |
| `removePlayer` | host | LOBBY, WRITING, PLAYING | Target seated (`NOT_FOUND`); evicts (8.5); host may remove own seat |
| `removeCard` | host | LOBBY, WRITING, PLAYING | Unknown/unshown (8.6) `NOT_FOUND` no detail; below `G_min`/`R_min` at current N past LOBBY `NOT_PLAYABLE` `below_minimum` |
| `startGame` | host | LOBBY | seated>=3, playability resolvable (`NOT_PLAYABLE` `players`/`minimums`) |
| `saveDraft` | seated `writing` | WRITING, PLAYING (late joiner) | Counts<=`writeTarget`, `shared`<=`SHARE_CAP` and no duplicate `cardKey` (`INVALID_ARGUMENT` guard 7); every text red then green then shared Moderation `card` (`CONTENT_REJECTED` guard 8); absent `shared` preserves the stored list, `[]` clears; `ready` `WRONG_PHASE` `finished` |
| `finishWriting` | seated `writing` | WRITING, PLAYING (late joiner) | Red/green counts==`writeTarget` (`NOT_PLAYABLE` `incomplete`); `shared` ignored for the count and a malformed stored `shared` is treated as absent |
| `confirmSubmission` | seated non-judge in `roster` | PLAYING/SUBMITTING | NP. Off roster `NOT_AUTHORIZED` `sitting_out`; `ALREADY_SUBMITTED`; not in hand `NOT_IN_HAND`; blank pitch=none else Moderation `pitch` (guard 8 `CONTENT_REJECTED`, `TOO_LONG` >140 code points) before guard 9 `VARIANT_UNAVAILABLE` if variant off |
| `writeIn` | as `confirmSubmission` | PLAYING/SUBMITTING | NP. Variant on+unused (`VARIANT_UNAVAILABLE`); `ALREADY_SUBMITTED`; Moderation `card` |
| `redraw` | seated active, no submission | PLAYING/SUBMITTING | NP. Variant on+unused (`VARIANT_UNAVAILABLE`); submitted `ALREADY_SUBMITTED` |
| `closeSubmissions` | host (not judge) | PLAYING/SUBMITTING | NP. Zero submissions `NOT_PLAYABLE` `no_submissions` |
| `pickWinner` | judge | PLAYING/JUDGING | NP. `submissionId` not in `revealOrder` `NOT_FOUND` |
| `passJudging` | host | PLAYING (either) | NP |
| `castVote` | seated, or spectator if allowed | PLAYING, FINISHED | Variant on (`VARIANT_UNAVAILABLE`); `votes.length>=1500` with no existing round vote `VARIANT_UNAVAILABLE` `vote_cap` (replace allowed); spectator voting off non-seated `NOT_AUTHORIZED`; `(round,submissionId)` absent `history` `NOT_FOUND`; own card `NOT_AUTHORIZED` `own_card` |
| `setTableTalk` | seated non-departed (judge/submitted/sit-out incl.) | WRITING, PLAYING (unpaused) | One emote per player per round/epoch (`player.talk` unset); second `ALREADY_TALKED` no detail; paused `PAUSED` both; guard 7 `emote` in `TALK_EMOTES`, no other payload key (`INVALID_ARGUMENT`); `expectedVersion` ignored; no free-text/slug/label map |
| `endGame` | host | LOBBY, WRITING, PLAYING, FINISHED | Always accepted |
| `deleteGame` | host | any incl. ENDED | Auth only (7.3); `GameDeleted`, `aggregateChanged:false`, unchanged state/version, `deleteGame:true` |
| `markReminded` | system | WRITING, PLAYING | `episode===state.episode`, `episodeGen===state.episodeGen`, `now>=reminderDueAt` else no-op (`aggregateChanged:false`, nothing written); no-op paused/empty `waitingOn`; not round command; LOBBY/FINISHED/ENDED `WRONG_PHASE`; malformed `episode`/`episodeGen` `INVALID_ARGUMENT`; user actor `NOT_AUTHORIZED` (guard 2 before payload), except ENDED guard 1 `WRONG_PHASE` first |

Notes:
- Membership: `join`/`leave`/`removePlayer` phases LOBBY/WRITING/PLAYING. LOBBY host may `leave` (seat record deleted; host powers via `hostId`) or remove own seat. `createGame`/`join` guard 8 stores cleaned name. `updateSettings` "`writeCountsOverride` requires existing cards" = registry non-empty (no command creates a pre-populated registry; the setting and pre-populated-registry branch stays unused by any command, compat-pinned); empty patch `SettingsUpdated{keys:[]}`, unknown keys ignored.
- Writing: `saveDraft` moderates every text each call (red then green then the effective shared list: submitted `shared`, or the preserved stored list when `shared` is omitted; first failure; blank `EMPTY`), stores cleaned (NFC/trim/collapsed whitespace) and omits `shared` when empty; absent `shared` preserves the stored list (old clients cannot clear it), `shared: []` clears it; `shared` is capped at `SHARE_CAP` with unique `cardKey` in guard 7. `finishWriting` no re-Moderation (M2), mints written red/green then each `shared` entry as an ordinary red card, skipping any whose `cardKey` matches a red card already in the registry (reserve, pack, written or earlier shared; written duplicates stay; green matches still mint), and joins shared red ids with written reds in the red `redDeck` shuffle; shared cards carry no marker or author link (E8). Guard 2 seated (non-departed) both; `ready`/`active` guard 4 `WRONG_PHASE` `finished`; system/spectator/unseated host `NOT_AUTHORIZED`; no `writeTarget`: non-empty draft `INVALID_ARGUMENT`, finish `NOT_PLAYABLE` `incomplete`; late joiner PLAYING via `join`; works paused; finished final v1.
- Round commands: PLAYING, `stale`, `needsPlay`. Guard 2: confirm/pick need non-departed seat; close needs seat or host (seated non-host/judge passes 2 fails 6); stranger/spectator/system/unseated host `NOT_AUTHORIZED`, learn nothing else; seated non-judge stale `STALE`. Guard 4: missing/wrong round phase `WRONG_PHASE` (repeat `pickWinner` `WRONG_PHASE` or `STALE` with old `expectedVersion`). Guard 6: judge `NOT_AUTHORIZED` for confirm; non-roster `sitting_out`; close host only (judge `NOT_AUTHORIZED` with/without submissions; host-judge allowed); pick judge only (non-judge host `NOT_AUTHORIZED`). Guard 7: `expectedVersion` required integer (absent/NaN/Infinity/fraction `INVALID_ARGUMENT` after guards 2–6), `cardId`/`submissionId` strings, trimmed `pitch`<=140 code points (`[...trimmed].length`). Guard 9: `ALREADY_SUBMITTED`, `NOT_IN_HAND` (same unknown/other's/deck/green/malformed), `VARIANT_UNAVAILABLE` for pitch variant off; close empty `NOT_PLAYABLE` `no_submissions`; pick bad id `NOT_FOUND` no detail (unknown == other-round). Pitch stored cleaned on `Submission`; blank=none (skips Moderation), only `RoundRecord.playsDetail`; over-long `CONTENT_REJECTED` `TOO_LONG` guard 8 even variant off. Unregistered M8/M10 -> guard 0 `INVALID_ARGUMENT`. `round.changedAtVersion=version+1` only round phase/judge change.
- Event docs: `aggregateChanged:true` -> one `events/{version}` doc (incl. `markReminded`/count-only `saveDraft`/`setTableTalk`, `events:[]`), versions contiguous; `aggregateChanged:false` none.
- Mid-game: `join` in WRITING/PLAYING sets `writeTarget=lateJoinerRequirement(game,seated+1)` (9.4); `leave`/`removePlayer` outside LOBBY run `evictPlayer` (8.5), emit departure event first then side effects (`JudgeChanged`); host own-seat removal allowed. `passJudging`: host only (others `NOT_AUTHORIZED`), `stale`, PLAYING with round (`WRONG_PHASE`), `PAUSED`, integer `expectedVersion`; runs `reassignJudge("passed")`, new episode. `endGame`: host, four phases, works paused.
- E15: FINISHED accepts only `castVote`/`endGame`/`deleteGame` (`castVote` deliberate deviation, open question 4, M8).
- Table talk: guard 2 seated non-departed; guard 4 also `PAUSED` in WRITING; guard 7 strict `{type,emote,expectedVersion?}` with eight literal `TALK_EMOTES` (`Ha!`,`Nice`,`Ouch`,`Hmm…`,`Hurry up`,`Good luck`,`Wow`,`GG`; strict wire, LLD 5 2.4); guard 9 `ALREADY_TALKED` if `talk` set; not stale-checked; no domain event (EventDoc `events:[]`); no `round.changedAtVersion`/`round`/`history`/`RoundRecord` touch; closed `ALREADY_TALKED` no detail; rate limit only existing API `cmd_uid` bucket; in G1 enumerator + `junkCommands`.

### 7.2 Effects and events per command

**Not built (M8).** The `writeIn`, `redraw` and `castVote` rows.

Events named in 11. Settle = 8.2 post-step.

| Command | State effects | Events (in order) |
|---|---|---|
| `createGame` | LOBBY, `version=1`, host seat `joinOrder 0` `writing`, `writeTarget:null`; defaults: profanity `on`, pack `family`, `variants.pitch` on, others off, spectators off | `GameCreated` |
| `updateSettings` | Shallow merge (top-level replace; nested objects replace; `null` targetOverride clears) | `SettingsUpdated{keys}` |
| `join` | `totalJoins+=1`; append, `joinOrder=max(totalJoins,every joinOrder so far)+1` (never reused after LOBBY leaver deleted), `writing`; LOBBY `writeTarget:null` else `lateJoinerRequirement` (9.4) | `PlayerJoined{playerId}` |
| `leave`, `removePlayer` | `evictPlayer` (8.5); LOBBY deletes record; `draftChanges` null draft only evicted `writing` seat | `PlayerLeft`/`PlayerRemoved{playerId}`, then evict side effects (`JudgeChanged`; settle adds `RoundVoided`/`RoundOpened`,`PausedChanged`,`PlayStarted`, etc.) |
| `removeCard` | Shown only (8.6); delete registry+zone (`removeCardFromGame`); special cases 8.6; emptied JUDGING voided settle slot 4 | `CardRemoved{cardId,kind}` (+ settle `RoundVoided`/`JudgeChanged`) |
| `startGame` | `phase=WRITING`; `target=targetOverride??defaultTarget(N)`; `writeCounts` 9.3; each seated `writeTarget=writeCounts`; `{0,0}`->`ready`; `writeCounts` `"invalid"` -> guard 7 `INVALID_ARGUMENT` before guard 9 `players`, `"unmet"` -> `NOT_PLAYABLE` `minimums` after `players` | `WritingStarted{target,writeCounts}` (episode `"writing"` starts); all-ready -> settle play-start |
| `saveDraft` | `draftChanges` replaces draft (cleaned, 12; `shared` omitted when empty; absent `shared` keeps the stored list); update `writeProgress` from red/green counts only; `aggregateChanged` only if those counts differ from `Player.writeProgress` (a shared-only change is not an aggregate change), then version+1, `events:[]` | none (settle may emit `PausedChanged`) |
| `finishWriting` | Mint ids (written red then green, then shared reds in draft order, register each before next; shared skips any `cardKey` matching a red registry card, written reds included), register `cards` (sorted-key rebuild 3.1), append written green to green deck and written+shared reds to red `redDeck` then **reshuffle both decks** (`rng`, red then green, unconditional; `redReserve` untouched), `status=ready`, `writeProgress=writeTarget`, `draftChanges:[{playerId,null}]`, `redactEnvelope:true`; draft from `ctx.drafts[actor]` (missing/malformed red or green=empty; malformed `shared` ignored) | `PlayerFinishedWriting{playerId}`, then (last) settle play-start |
| `confirmSubmission` | Remove hand card, append `Submission`; all expected submitted -> settle close | `SubmissionConfirmed{round,playerId}` (+ settle `SubmissionsClosed`) |
| `writeIn` | Mint red card, register, append `Submission{...,writeIn:true}` directly (never hand), `powerUsage.writeIn=true`; same follow-up | `SubmissionConfirmed{round,playerId}` (same as hand play, K-A) |
| `redraw` | Hand->`redDiscard`; draw 7 (8.4); `powerUsage.redraw=true` | `HandRedrawn{playerId}` |
| `closeSubmissions` | `closeRound("closed")` (8.3) | `SubmissionsClosed{round,judgeId,reason:"closed"}` |
| `pickWinner` | `resolveRound` (8.3) | `WinnerPicked`, then `GameFinished` or `RoundOpened`; plus `PlayerActivated`s |
| `passJudging` | `reassignJudge(reason:"passed")` (8.3) | `JudgeChanged` (+ `RoundVoided`/`RoundOpened` on void) |
| `castVote` | Upsert `Vote` `(round,voter)` | `VoteCast{round,voterKind}` |
| `setTableTalk` | Set actor `Player.talk=emote`; version+1, settle; `round`/`history`/`draftChanges` untouched | none (EventDoc `events:[]`) |
| `endGame` | `abortRound` (hand plays->hands, write-ins->`redDiscard`, green->green deck bottom), `phase=ENDED`, `round=null`, `paused=false` (handler, no `PausedChanged`), clear all `talk`, settle step 5 clears waiting | `GameEnded` only |
| `deleteGame` | unchanged | `GameDeleted` |
| `markReminded` | `reminderDueAt=now+REMINDER_INTERVAL_MS`; version+1; `episode`/`episodeGen`/`waitingSince` unchanged | none (EventDoc `events:[]`; Store one `Reminder` outbox row, 7.4) |

### 7.3 `deleteGame`

Engine authorizes (host, any phase), returns `deleteGame:true` + `GameDeleted`; removes nothing. App performs S5 (aggregate, events, outbox, idem, pushSubs, seat Auth users), does not commit returned state.

`commands/delete.ts` row: all five phases, `actor:i.roles.host`; handler `{state:i.state,events:[{t:"GameDeleted"}],draftChanges:[],roundRecords:[],redactEnvelope:false,aggregateChanged:false,deleteGame:true}`. No settle/version move/mint/`expectedVersion`/`round` touch; `decide` passes state+marker through `finish`. G1 enumerator all phases; E15 accept set `endGame`+`deleteGame`; `deleteGame` guard fixture separate.

### 7.4 `markReminded`

**Not built (M7).** The sweep that runs it. The command is built.

Adopted (LLD 3 7/LLD 6). Scheduler holds no logic/writes (HLD T1); sweep runs `markReminded{episode,episodeGen}` with `{kind:"system"}` through ordinary transaction, serialized with players. If `episode`/`episodeGen` match and `now>=reminderDueAt`: `reminderDueAt=now+REMINDER_INTERVAL_MS` (>=24 h after previous due), `version+1` (E3), `events:[]` (no domain event/fan-out/notification). Store writes same txn EventDoc `events:[]` + one `Reminder` outbox row (episode,`episodeGen`,consumed due,`waitingOn`), delivered LLD 6; atomic. Mismatch/not-due no-op (`aggregateChanged:false`, nothing written).

`commands/waiting.ts` accepts only if stored `episode` non-null/equal, `episodeGen` equal, not paused, `waitingOn` non-empty, `ctx.now>=reminderDueAt`; sets `reminderDueAt=ctx.now+REMINDER_INTERVAL_MS`, `aggregateChanged:true`, `events:[]`. Settle keeps advance (key unchanged -> slot 5 keeps fields). Paused/empty-`waitingOn` clauses only guard hand-built/stale state. Sweep treats `WRONG_PHASE`/`NOT_FOUND` as benign; `NOT_AUTHORIZED` never for system.

## 8. Rules and algorithms

### 8.1 State machine

```
LOBBY --startGame (host, N>=3)--> WRITING
WRITING --all seated ready & N>=3 & minimums--> PLAYING            (automatic, in settle)
PLAYING: round SUBMITTING --(all expected in | close | pass)--> JUDGING --pickWinner--> next round SUBMITTING
PLAYING --winner reaches target--> FINISHED
LOBBY | WRITING | PLAYING | FINISHED --endGame--> ENDED
```

`paused` (stored, derived, recomputed by settle): `phase==PLAYING ? active.length<3 : phase==WRITING ? seated.length<3 : false`; `PausedChanged{paused}` emitted on flip. While paused in PLAYING, needs-play commands `PAUSED`; membership, drafts, host controls, `castVote`, `endGame` still work. Pause begin silent; un-pause (`PausedChanged{paused:false}`) notifies `waitingOn` (11.1).

`pauseReason(g)` (14): `{cause:"too_few_active",needed:3-active}` in PLAYING, `{cause:"too_few_seated",needed:3-seated}` in WRITING, else `null`; settle slot 2 `computePaused` = `pauseReason(g)!==null`. Only settle writes `paused`; evictions (8.5) are the only `active`/`seated` reducers, so triggers: WRITING `leave`/`removePlayer` dropping `seated<3`, or PLAYING same dropping `active<3` (judge leaving incl., may null `judgeId`, 8.3). Never starts paused. Resumes: WRITING on `join`; PLAYING settle slot 3 once `active+ready>=3` (late joiner finishes writing first); `endGame`/FINISHED clears. No command pauses (gameplay.md "Fewer than 3 players"); view carries computed reason, no "who" (LLD 2 4.2). Not a pause: host signed out (stall), slow judge/writers (waiting/reminders, 4.2); a deploy cannot set the flag.

### 8.2 `settle` (runs after every aggregate-changing command, before `version` is bumped)

Ordered; steps may emit events; deterministic in `rng`. `settle.ts` slots `1`,`2`,`3`,`3a`,`4`,`5` (`SETTLE_SLOTS`,`runSlots`); each takes state + `{rng,now,episodeStarted}` returns `{state,events,episodeStarted?}`; episode start raises `episodeStarted` for slot 5. Slot 1 `beginPlay`; all ready but minimums fail at frozen target -> stays WRITING. Slot 4 uses `closeRound`/`resolveRound`/`voidRound`; slots 3/3a and `reassignJudge` pair with `passJudging`/eviction. **Cancelling pauses:** drops `PausedChanged` with no net change vs stored `paused` (slot 2 pause then slot 3 recovery same command), one event on net change. Slot 4 loop cap `MAX_ADVANCE_STEPS=16` (override `SettleEnv.maxAdvanceSteps`, test-only); beyond throws `EngineInvariantError`.

1. **Begin play.** If WRITING, `target`+`writeCounts` set, `seated>=3`, all seated `ready`, `meetsMinimums(totals,N,target)` (9.2): `beginPlay` (8.7), raise `episodeStarted`. Null `target`/`writeCounts` skips (settle total).
2. **Pause flag.** Recompute `paused` (8.1); emit `PausedChanged` on change.
3. **Recovery activation.** If PLAYING, paused, `active+ready>=3`: `activateReady` all ready now (7 in `joinOrder`, `PlayerActivated` each), recompute `paused`, emit `PausedChanged` if flipped. Not added to `round.roster` -> sit out in-flight round (open question 3).
3a. **Judge assignment.** If PLAYING, not paused, `round.judgeId==null`: `reassignJudge("resumed")` no outgoing judge picks `nextJudge(active,judgeCursor)`, raise `episodeStarted`; may pick newly activated player, `reassignJudge` adds to roster (8.3).
4. **Auto-advance** (PLAYING, unpaused, round has judge; repeat until stable; close/void raises `episodeStarted`). "Expected" = active roster minus judge (departed does not hold open, as `waitingOn`). Void branches from eviction, `passJudging`, `removeCard` of only revealed play in JUDGING (8.6); paused skips slot 4, keeping JUDGING with `submissions:[]`,`revealOrder:[]` (null `judgeId` if judge evicted) until recovery, then slots 3/3a/4 run.
   - SUBMITTING and no expected player lacks submission: `submissions.length>=1` -> `closeRound("allIn")`, else `voidRound("no_submissions")`.
   - JUDGING and `revealOrder` empty: `voidRound("no_submissions")`.
5. **Waiting fields** (4.2): recompute `waitingOn`,`episode`,`waitingSince`,`reminderDueAt`.

### 8.3 Rounds

`openRound(state,rng,now,judge?)` (with `nextJudge`/`beginPlay`; `judge` PlayerId; sets `round`,`judgeCursor`, leaves `phase`; precondition after step 1 `active>=3`, `greenDeck` non-empty else `EngineInvariantError`):
1. Activate ready at boundary (8.5), deal in `joinOrder` (E18).
2. Use given `judge` (only `voidRound`) else `nextJudge(active,judgeCursor)`; `judgeCursor=judge.joinOrder`.
3. `greenCardId=greenDeck.shift()`; `roster=active ids`; `number=history.length+1`; `phase=SUBMITTING`; `judgeReassigned=false`; `changedAtVersion=state.version+1`.
4. `RoundOpened{round,judgeId,greenCardId,expected}` (`expected`=roster−judge).
5. **Talk clear:** drop every player's `talk` key (not `undefined`); literal boundary clears for `beginPlay` (WRITING through last `finishWriting`), `voidRound`/reopen, next round by `resolveRound`. `resolveRound` calls `openRound` same `pickWinner` commit for non-final round -> next round view already cleared; no result-toast persistence/later boundary. FINISHED (`resolveRound` 5), `endGame`, eviction also clear.

`nextJudge(players,cursor,rng)`: active sorted `joinOrder`, smallest `joinOrder>cursor`, else smallest (wrap); `cursor==null` -> `rng.int(active.length)` (first judge random, E12); `joinOrder` stable after judge left.

`closeRound(state,rng,reason)` (precondition SUBMITTING, >=1 submission, judge else `EngineInvariantError`): `revealOrder=rng.shuffle(submissions.map(s=>s.cardId))` (E10, one shuffle); `played=submissions.map(s=>s.playerId)`; `phase=JUDGING`; `changedAtVersion=state.version+1`; `SubmissionsClosed{round,judgeId,reason}`, `reason in {"allIn","closed"}`. Non-submitting `expected` keep hand, sit out.

`resolveRound(state,winnerCardId,rng,now)` (E11,E14; returns `{state,events,roundRecords}`; winner must be revealed submission of JUDGING round, `target` set else `EngineInvariantError`):
1. Winner=submission owner; `scorePile.push(greenCardId)`; judge cannot win (E12).
2. Build `RoundRecord`/`RoundSummary`, append `history`, emit `roundRecords`; `plays`/`playsDetail` in `revealOrder` (owner public now); `absent`=roster−judge−`round.played` (not `submissions`; host-removed play author not absent); `resolvedAt=now`; pitch only in `playsDetail`.
3. Submitted cards -> `redDiscard` (write-ins circulate normally); no write-in marker in `RoundRecord`/`RoundSummary`/`history` (K-A).
4. `topUp`: every active drawn to 7 in `joinOrder` (8.4); repairs `removeCard`-lowered hands (E6).
5. `winner.scorePile.length>=target`: `phase=FINISHED`, `winnerId`, `round=null`, `paused=false`, clear all `talk`, events `WinnerPicked`,`GameFinished{winnerId}`; stop. Else `round=null` + `openRound` (clears talk). Events `WinnerPicked{round,judgeId,winnerId,winnerCardId}`, then `RoundOpened`.

`pickWinner` rng order: top-up reshuffle (only if red deck dry), then boundary activation deal; next judge from cursor draws nothing. Ties impossible (one winner/round; gameplay.md tie sentence vacuous, open question 8).

`voidRound(state,rng,now,reason)` (round with submissions = `EngineInvariantError`): green card to **bottom** `greenDeck` (E7); submissions (none) discarded; `round=null`; `RoundVoided{round,reason}`; `openRound`. If voided `judgeReassigned` true (judge from `passJudging`/judge leave/removal) and judge still active, call with `judge=round.judgeId` explicitly (cursor points there; `nextJudge` would skip) else rotate from `judgeCursor` (gameplay.md "Stalled judge"). Numbers contiguous (`history.length+1`).

`reassignJudge(game,reason,rng)` (returns `{state,events}`; draws `rng` only if `judgeCursor` null; used by `passJudging`, judge `leave`/`removePlayer`, settle 3a): `newJudge=nextJudge(active excluding outgoing judge when active, outgoing.joinOrder)` (no outgoing: `nextJudge(active,judgeCursor)`). No candidate (evicted judge last active; paused only): `round.judgeId=null`, keep `judgeCursor`, bump `changedAtVersion`, emit nothing, stop (waits paused for settle 3a). Else `judgeCursor=newJudge.joinOrder`. If `newJudge` submitted, remove from `submissions`/`revealOrder` preserving order (E10, no reshuffle): hand-play card->player hand; write-in (`writeIn:true`) -> `redDiscard`, hand unchanged (P-E6, `powerUsage.writeIn` stays used). Remove new judge from `played`. Set `judgeId=newJudge`, `judgeReassigned=true`, bump `changedAtVersion`. **Roster:** append `newJudge` if absent (recovery-activated mid-round; `resumed`/`passed` only; E12); else fixed. Callers set `episodeStarted`. Outgoing judge if active: SUBMITTING ordinary expected player (in roster); JUDGING sits out. Event `JudgeChanged{round,from,to,reason}`, `reason in {"passed","left","removed","resumed"}` (`from:null` only `resumed`). No submissions after -> settle slot 4 voids, replacement keeps `newJudge` (open question 7).

`abortRound(game)` (`endGame` only; no round unchanged): hand-played submissions -> owners' hands; write-in submission -> `redDiscard`; green card -> green deck bottom; `round=null`.

### 8.4 Dealing, top-up, red reshuffle

**Not built (M8).** `redraw`.

```
draw(n, into):                           // red only
  repeat n times:
    if redDeck empty:
      if redReserve non-empty: redDeck = rng.shuffle(redReserve); redReserve = []   // once; built-in pack tail
      else if redDiscard non-empty: redDeck = rng.shuffle(redDiscard); redDiscard = []
      else stop                          // short draw; cannot occur if R_min held (X6)
    into.push(redDeck.shift())
topUp(p): draw(7 - hand.length, p.hand)  // players by joinOrder
redraw(p): redDiscard.push(...p.hand); p.hand = []; draw(7, p.hand)
```
`draw(pools,n,rng)`/`topUp(pools,hand,rng)` in `rules/cards.ts` pure, return pools/hand, consume `rng` only for reshuffle. Initial deal: shuffled red deck, 7 each active in `joinOrder`. Red reshuffle only when empty and draw needs card; `redraw` discards then draws, 7 always exist (`R_min` floor 7). Greens drawn only by `openRound`, leave deck permanently into score piles (E7; X6).

**Built-in pack.** `startGame` materialises chosen pack in one command, ids from `ctx.mintId`: red -> `redReserve` (150 family/210 adult), green -> `greenDeck` (119/158), authored order. Written deck base, reserve tail. `draw` takes `redDeck` first; exhausted + reserve non-empty -> `redDeck=rng.shuffle(redReserve); redReserve=[]`; then `redDiscard`. Structural precedence; partly consumed reserve lives in `redDeck`, never reshuffled. Reserve shuffle = one `rng.shuffle(reserve.length)` at first draw exhausting written deck; empty reserve consumes as before. `finishWriting`/`beginPlay` shuffle only `redDeck`; opening deal all player-written; pack green drawn only `openRound`. Reserve not `existing` for `writeCounts` (9.3): players write 10 red, no green. Pack cards ordinary `{kind,text}` (E5,E8). `startGame` reads `settings.pack` (only source; family fallback if absent); projected in view, after start inert to deal/events/records. Proved `test/packs.test.ts` (15.2).

### 8.5 Membership

`evictPlayer(game,playerId,status:"left"|"removed",rng)` (returns `{state,events,draftChanges,episodeStarted}`; events side effects only `JudgeChanged`; command emits departure event first), order (E17):
1. `p.hand` + any submission card of `p` (unrevealed/JUDGING) appended `redDeck`, then reshuffle **only if card appended** (empty hand/no hand-played submission draws nothing); hand first then submission. Remove from `submissions`/`revealOrder`, seat from `played` (even if card gone); **write-in submission (never hand; fixture-tested until M8) -> `redDiscard`, no shuffle**; no `changedAtVersion` bump (5.3 step 3; following void/close bumps). Asymmetry with `removeCard` (bumps) deliberate: eviction public, host removal silent.
2. `p.scorePile` appended `greenDeck`, reshuffle only if non-empty; red shuffled before green. **Decision (U2, gameplay.md "Leaving", HLD E17):** points leave with departing/removed player (green deck covers remaining, E7).
3. Draft deleted (`draftChanges`) only if `writing`; unfinished cards lost.
4. `status` set; hand/pile empty; `departure={round:round?.number??null,withdrawn}`, `withdrawn` true if in `submissions`, or in `played` while JUDGING (not "still in reveal": host-removed card author counts withdrawn; restates `submittedBy`, singles out no remaining card). Void keeps round number (`history.length+1`). Drop `talk` (others keep until next `openRound`/terminal). LOBBY: record deleted, no departure.
5. If judge: `reassignJudge("left"|"removed")`.
6. Settle recomputes `waitingOn`, may auto-close/void, flip `paused`, begin play.

**Withdraw rule (gameplay.md "Leaving", owner decision).** Leaver/removed submission withdrawn. Edge cases pinned `test/membership.test.ts` (+ `test/stalls.test.ts` judge-before-void): submitter leaves SUBMITTING/JUDGING; judge leaves/removed either phase (`reassignJudge`); last submitter leaves -> slot 4 `allIn` (characterization); emptied reveal -> void; host-removed card author leaves. Leave below 3 actives pauses (slot 4 skipped, round waits); view `pause` from `pauseReason` (8.1; LLD 2 4.2). Notice = `players[].departure` (LLD 2 4.2), web leave notice (LLD 7 7.1).

`activateReady`: each `ready` (in `joinOrder`) -> `active`, 7 cards via `draw`, `PlayerActivated{playerId}`; at `openRound` step 1 (boundary, E18), settle step 3 (recovery), `beginPlay`. Late joiner never gets cards while `writing`. Removing ready late joiner pre-activation releases nothing (cards pooled; E8).

### 8.6 `removeCard` preconditions and special cases

**Shown to table (user decision U3).** Removable only if shown: current `greenCardId`, current `revealOrder` card (JUDGING), or card in any `history` summary (played red or resolved-round green wherever now: discard/hand/pile). Else (deck, never-played hand, unrevealed SUBMITTING, unshown/pooled) `NOT_FOUND` no detail == unknown id; possible only after play begun. `shownToTable(g,id)` (selector, never exposed): in registry AND (current green OR `revealOrder` OR any `history` summary); card in unrevealed SUBMITTING play not shown even if in history (hidden info). Minimum guard kept; escape `endGame` (open question 11). **Conservative:** guard counts `seated` incl. writing late joiner, but owed `writeTarget` cards absent from registry; in X7 window (e.g. fifth joining four at exact minimums, 9.4) every `removeCard` `NOT_PLAYABLE` `below_minimum` until joiner finishes, even green when only red short; `checkPlayable` counts owed, guard does not; accepted; oracle `modelBlock` mirrors handler.

By zone: deck/discard deleted; hand deleted (shrinks, topped up next resolve); score pile deleted (score drops); `round.submissions`: only card already in `revealOrder` (JUDGING), remove from `submissions`/`revealOrder`, void if none remain (settle slot 4; paused keeps JUDGING empty reveal until recovery, 8.2), owner not asked replay; `round.played` untouched (public `submittedBy` keeps author, reveal loses card). As `greenCardId`: replace with next `greenDeck` card (`NOT_PLAYABLE` `no_replacement` if empty), bump `changedAtVersion`. Minimum guard uses post-removal `totals` as 9.1 (all registry cards of kind, any zone incl. piles/hands/discards/current round) vs `meetsMinimums` (9.2). Bump `round.changedAtVersion` when a round zone touched (revealed submission/current green; hand/pile/pool not). Guard 9: `NOT_FOUND` (unshown/unknown, no detail), `NOT_PLAYABLE` `below_minimum` (post-removal totals at seated count; not LOBBY/no target), `NOT_PLAYABLE` `no_replacement`. Not round command. Events `CardRemoved{cardId,kind}`, then settle (`RoundVoided`,`RoundOpened`). `history`/`RoundSummary` ids/votes unchanged (LLD 2 tolerates missing). **Known limitation (M2/M4 revisit):** recycled history card now in unrevealed SUBMITTING play answers `NOT_FOUND`; same id elsewhere accepted/`NOT_PLAYABLE` -> host learns it is played (never by whom); accepted v1.

### 8.7 `beginPlay`

Order: shuffle `redDeck`, `greenDeck` with `rng`; deal 7 to each `ready` by `joinOrder`, set `active`; first judge `nextJudge(active,null)` (`rng.int`); set `judgeCursor`; open round 1 (8.3). Events: `PlayStarted{playerIds,firstJudgeId}`, `PlayerActivated` each, `RoundOpened`. `beginPlay(state,rng,now)` shuffles red then green, sets `phase=PLAYING`, `judgeCursor=null`, calls `openRound`; `PlayStarted` prepended. Rng order (red, green, `int`) test-pinned. `RoundOpened.greenCardId` may be card pooled same command; names no writer (`finishWriting` EventDoc omits actor, E8).

### 8.8 Scoring, target, awards

- `target = settings.targetOverride ?? defaultTarget(N)`; `defaultTarget(n)` = 8 for n<=4, 7 for 5, 6 for 6, 5 for 7, 4 for n>=8. Frozen at `startGame`; later joins don't change (open question 10).
- Override range 2..10 (pack 119 family green cover `G_min=N×T<=100`; target bounds record length; HLD example tops at 8).
- Winner first `scorePile.length >= target`, checked at resolution only (`removeCard` only lowers).
- Awards (gameplay.md "People's choice") via `awards(game)` selector; nothing stored:
  - `votesFor(round,cardId)` counts `Vote`s.
  - People's Choice = player(s) with highest total votes across all plays, min 1 vote; ties co-winners (open question 8).
  - Podium = top 3 plays by votes (min 1), order votes desc, round asc, `history` play order; gold/silver/bronze by position.
  - Only with `settings.variants.peoplesChoice`; pick/votes independent (E16): `resolveRound` never reads `votes`.
- Vote rules: key `p:{playerId}` seated or `s:{uid}` spectator (only if `spectators.enabled && spectators.vote`); one per `(round,voter)`, later replaces; no own card (owner via `history`); any resolved round while PLAYING/FINISHED; judge may vote. Total cap `MAX_VOTES=1500`; new `(round,voter)` beyond cap `VARIANT_UNAVAILABLE` `vote_cap`; replacement allowed. **E16 caveat (accepted):** spectator keyed by anonymous `uid`, so `spectators.vote` on lets seated player open second anonymous session vote own card/twice; own-card rule weak by design; People's Choice never affects scoring.

## 9. Playability (pure functions in `rules/playability.ts`)

### 9.1 Formulas (HLD section 3.4, Q9)

```ts
const MIN_PLAYERS = 3, HAND = 7, NEW_DECK_RED = 10;   // room size MAX_SEATED (10) from @dc/contracts
// @dc/contracts (shared LLD 5): MAX_TOTAL_JOINS = 50 (joins ever), MAX_VOTES = 1500 (votes[] length)
const gMin = (n: number, t: number) => n * t;
const rMin = (n: number) => HAND * n + Math.max(2 * n, HAND);
const defaultTarget = (n: number) => n <= 4 ? 8 : n === 5 ? 7 : n === 6 ? 6 : n === 7 ? 5 : 4;
```

`totals(game)` = `{red,green}` counts of all registry cards of each kind in any zone incl. hands/discards/current round; drafts excluded.

### 9.2 Predicates

```ts
meetsMinimums(totals, n, t): boolean   // totals.red >= rMin(n) && totals.green >= gMin(n, t)
```
`n` = **seated** count (`writing`/`ready`/`active`); used by `startGame` (projected totals 9.3), settle step 1, `removeCard` (post-removal), late join (9.4).

### 9.3 Per-player write counts at `startGame`

```ts
interface Existing { red: number; green: number }       // pool sizes at startGame (fixture-only: no command creates a pre-populated registry)
function writeCounts(n: number, t: number, existing: Existing, override: {red:number; green:number} | null,
                     greenFromPack: boolean)          // pack supplies every green
  : { red: number; green: number } | "unmet" | "invalid"
```
- `greenFromPack`: green result 0; override green range-checked but unwritten; green minimum never constrains override.
- No existing cards (`existing={0,0}`, the only production case): `override` null else `"invalid"` (`startGame` `INVALID_ARGUMENT`); pack `{red:10,green:0}` (no pack legacy `{red:10,green:t}`).
- Existing cards, no override (unused by any command; fixture-proven, compat-kept): `{red:ceil(max(0,rMin(n)-existing.red)/n), green:greenFromPack?0:ceil(max(0,gMin(n,t)-existing.green)/n)}`; red<=new-deck count.
- Existing cards+override (unused by any command; `settings.writeCountsOverride` is compat-pinned and fixture-proven): accept iff `0<=red<=10`, `0<=green<=t`, `existing.red+n*red>=rMin(n)` (and no pack `existing.green+n*green>=gMin(n,t)`), else `"unmet"` (`NOT_PLAYABLE` `minimums`; out-of-range also unmet); result `{red:override.red, green:greenFromPack?0:override.green}`.
- 150 reserve never `existing`; check at `startGame`, not `updateSettings`; built paths pass `greenFromPack:true` (`false` only for a game without a card pack, unit-pinned for compat).

`defaultSettings().variants.pitch=true`; `writeIn`/`redraw`/`peoplesChoice` off. `updateSettings` accepts `variants.pitch:false` in LOBBY (`WRONG_PHASE` after). Test `DEFAULT_SETTINGS` keeps all off; real `createGame` tests on-by-default. Proven `test/lobby.test.ts`, `test/round-commands.test.ts`. Old-default games keep `pitch:false`. Pack = `settings.pack` at `startGame` (family fallback); `createGame` defaults `family`; `updateSettings` LOBBY only.

**Worked examples (with pack)**

| Case | n,T | Inputs | Result |
|---|---|---|---|
| New deck, small | 3,8 | none | `G_min=24`,`R_min=28`; 10 red/0 green; 30 written red + 150 reserve; pack green 119 |
| New deck, full | 10,4 | none | `G_min=40`,`R_min=90`; 100 written red + 150 reserve; pack green |
| Reused partial | 5,7 | red 20, green 10 | `R_min=45`; red/player `ceil(25/5)=5`, green 0 (pack covers `G_min=35`) |
| Reused suffices | 4,8 | red 40, green 32 | `R_min=36`,`G_min=32`; red `(0,0)`, green 0; all auto-ready |
| Override low | 4,8 | red 30, green 32, override (1,0) | `30+4=34<36`: `NOT_PLAYABLE` |

### 9.4 Late joiners and WRITING-phase joiners

```ts
function lateJoinerRequirement(game, nAfterJoin): { red: number; green: number } {
  const pending = game.players.filter(p => p.status === "writing" && p.writeTarget);   // other unfinished writers
  const projRed = totals(game).red + sum(pending, p => p.writeTarget.red);
  const projGreen = totals(game).green + sum(pending, p => p.writeTarget.green);
  const cfg = game.writeCounts!;                                        // configured at startGame
  return { red: Math.max(cfg.red, Math.max(0, rMin(nAfterJoin) - projRed)),
           green: Math.max(cfg.green, Math.max(0, gMin(nAfterJoin, game.target!) - projGreen)) };
}
```
Counts pending writers' obligations so simultaneous joiners don't each cover the deficit; stored in own `writeTarget`, never recomputed. `saveDraft` caps at `writeTarget`, `finishWriting` needs equality -> minimums hold by construction after all finish (X7).

Example (pack, new deck, n=4, T=8): 40 written red + 150 reserve = 190 red, green 119 (configured `{10,0}`). Fifth joins: `R_min(5)=45`,`G_min(5)=40` covered -> 10/0. Sixth while fifth writing: red 200/green 119; `R_min(6)=54`,`G_min(6)=48` -> 10/0.

**With pack.** New-deck late joiner writes configured 10 red/0 green (pack green covers `G_min`, reserve covers `R_min`; `totals` counts reserve, 9.1). Only a reused deck (fixture-only; no command creates one) can raise red; reused `{0,0}` may need `{0,0}` -> empty `saveDraft`/`finishWriting`. `test/packs.test.ts` pins 10/0 both phases.

`lateJoinerRequirement(game,nAfterJoin)` in `rules/playability.ts`; `writeCounts`/`target` read 0 if never started; `join` passes `seated+1`. X7 proved for new-deck joins. **Not proven:** pending writer leaving after later joiner sized against them can leave later joiner's `writeTarget` short on a reused deck (new deck 10/0 slack; churn no counterexample); `checkPlayable` would catch; no command creates a reused deck (the deck-import seam is retired; reuse is fixture-proven only). Pack reserve alone exceeds `rMin(n)` all legal n -> requirement always configured red; only fixture-only pack-less/reused decks can raise red.

Removals (E17): hands return red deck, green piles green deck -> totals unchanged while n shrinks; minimums easier. Example: 5-player loses player -> n=4, red 50 vs `R_min(4)=36`.

### 9.5 Cards still to write

`cardsStillToWrite(game,playerId)=writeTarget-writeProgress` (never negative). Selector; Projector surfaces it (LLD 0 open question 5: client doesn't recompute). `saveDraft` sets `writeProgress` to saved counts; `finishWriting` to `writeTarget`. Full saved draft `{0,0}` while `writing`: saving != finishing; only `finishWriting` flips `ready` (LLD 2 4.2,5.2). Projector shows `cardsLeft` only while `status=="writing"` with `writeTarget`; null LOBBY/`ready`/`active`.

## 10. Idempotency and concurrency boundary

| Concern | Owner | Detail |
|---|---|---|
| Ledger `(gameId,actor,idempotencyKey)` lookup/record (E4) | App (LLD 3 txn, LLD 5 envelope) | Lookup before `decide`, record same txn after; Engine never sees key; repeat usually differs (`ALREADY_SUBMITTED`), so ledger short-circuits first |
| What ledger stores | App | Recommended: accepted results only; retries may succeed after state change, stored rejection could be wrong. LLD 3 may differ |
| Optimistic concurrency (S1) CAS on `version` | Store (LLD 3) | Read, `decide` on snapshot, write with read version precondition (Firestore txn); conflict reruns fresh `decide`; committing seed recorded |
| Semantic staleness (`STALE`) | **Engine** | `expectedVersion` vs `round.changedAtVersion` (5.3 step 3), not `state.version`; app passes untouched |
| `version` increment (E3) | **Engine** | `version=prev+1` when `aggregateChanged`; `false` -> side docs only, no bump/fan-out |
| Atomicity (E2) | Engine returns all (state/events/`draftChanges`/`roundRecords`); Store one txn | Rejection carries nothing |
| Rate limiting, auth token checks | App / Identity | Never Engine |

## 11. Domain events

Events: ids, counts, enum kinds only; never card text, names, pitches, drafts (N2, HLD 3.4). EventDoc: `{version,at,commandType,events:DomainEvent[]}` + `seed` + `actorPlayerId?`, omitted for `finishWriting`/`writeIn` (`Accepted.redactEnvelope`, C-EV); one doc per `aggregateChanged` command; `events` may be `[]` (7.1).

```ts
type DomainEvent =
  | { t: "GameCreated"; hostPlayerId: PlayerId }
  | { t: "SettingsUpdated"; keys: (keyof Settings)[] }
  | { t: "PlayerJoined"; playerId: PlayerId }
  | { t: "PlayerLeft"; playerId: PlayerId }
  | { t: "PlayerRemoved"; playerId: PlayerId }
  | { t: "WritingStarted"; target: number; writeCounts: { red: number; green: number } }
  | { t: "PlayerFinishedWriting"; playerId: PlayerId }
  | { t: "PlayStarted"; playerIds: PlayerId[]; firstJudgeId: PlayerId }
  | { t: "PlayerActivated"; playerId: PlayerId }
  | { t: "RoundOpened"; round: number; judgeId: PlayerId; greenCardId: CardId; expected: PlayerId[] }
  | { t: "SubmissionConfirmed"; round: number; playerId: PlayerId }              // same hand/write-in (K-A)
  | { t: "HandRedrawn"; playerId: PlayerId }
  | { t: "SubmissionsClosed"; round: number; judgeId: PlayerId; reason: "allIn" | "closed" }
  | { t: "JudgeChanged"; round: number; from: PlayerId | null; to: PlayerId; reason: "passed" | "left" | "removed" | "resumed" }   // from null only "resumed" (8.3)
  | { t: "RoundVoided"; round: number; reason: "no_submissions" }
  | { t: "WinnerPicked"; round: number; judgeId: PlayerId; winnerId: PlayerId; winnerCardId: CardId }
  | { t: "VoteCast"; round: number; voterKind: "player" | "spectator" }
  | { t: "CardRemoved"; cardId: CardId; kind: CardKind }
  | { t: "GameFinished"; winnerId: PlayerId }
  | { t: "GameEnded" }
  | { t: "GameDeleted" }
  | { t: "PausedChanged"; paused: boolean };
```

HLD events kept: `PlayerJoined`, `PlayerRemoved`, `WritingStarted`, `PlayerFinishedWriting`, `RoundOpened{judge}`, `SubmissionConfirmed{playerId}`, `SubmissionsClosed`, `WinnerPicked`, `JudgeChanged`, `GameFinished`, `GameEnded`, `PausedChanged`. Additions: `GameCreated`, `SettingsUpdated`, `PlayerLeft` (voluntary), `PlayStarted`, `PlayerActivated`, `HandRedrawn`, `RoundVoided`, `VoteCast`, `CardRemoved`, `GameDeleted`.

Order deterministic (7.2). `SubmissionConfirmed` public (who, not what; V3); log client-denied. No event/EventDoc (`writeIn` `commandType:"confirmSubmission"`)/outbox/`RoundRecord` marks write-in (K-A); only server-only `powerUsage`/`Submission.writeIn`. Catalog == `DomainEvent` union (tested). Unemitted: `HandRedrawn`, `VoteCast` (M8); `GameDeleted` emitted by `deleteGame`; `writeIn` (M8) reuses `SubmissionConfirmed`. Engine has no `EventDoc` builder: hands Store `events`/`seed`/`redactEnvelope`; Store assembles (LLD 3 2.3). `redactEnvelope` true only `finishWriting` (`writeIn` M8); `events:[]` for `markReminded`, count-only `saveDraft`, `setTableTalk` (always bumps/writes EventDoc; 22 tags); no-count-change `saveDraft` `aggregateChanged:false`, no doc. N2: per-tag field whitelist + text scan. E9: no event pairs card+player; exception `CardRemoved{cardId,kind}` in JUDGING names already-revealed ownerless card (no player field); leak in view diff (open question 20).

### 11.1 Events that drive notifications (HLD 3.8)

| Event | Recipients (LLD 6 from event+post-state) | Message | Source |
|---|---|---|---|
| `WritingStarted` | post-settle players status `writing` (seated except auto-ready `{0,0}`) | Write your cards | U1 |
| `RoundOpened` | `expected` (active non-judge roster) | New green card, your turn | HLD |
| `SubmissionsClosed` (any reason) | `judgeId` | All cards in | HLD ("SubmissionsClosed / all submitted") |
| `WinnerPicked` | every seated (`writing`/`ready`/`active`, late joiners incl., not departed); `round` for dedupe | Result is in | HLD, K-D |
| `GameFinished` | every seated (`writing`/`ready`/`active`, late joiners incl.) | Game over | HLD, K-D |
| `GameEnded` | every seated (`writing`/`ready`/`active`, not departed), kind `game_ended` | The host ended the game. | K-D |
| Scheduler sweep (not event; one `Reminder` outbox row per accepted `markReminded`, 7.4) | `waitingOn` of games `reminderDueAt<=now`, any phase, incl. late joiners writing PLAYING (4.2) | Reminder | HLD, U1, K-E. Sweep not built (M7). |
| `JudgeChanged` | `to` either phase; plus `from` when `passed` in SUBMITTING (`owe_card`, LLD 6 3.2); `left`/`removed`/`resumed` new judge only | You are now judging; old judge: your card is owed | U1 |
| `PausedChanged{paused:false}` | post-state `waitingOn` | Game resumed, it's your turn | U1 |
| `RoundVoided` | none (followed by `RoundOpened`) | | |
| `PausedChanged{paused:true}`, others | none | | pause silent |

Principle (U1): push when newly waited-on, remind daily while waited-on. Late joiner becoming waited-on already in-app: no push, included in reminders. Results/end reach all seated incl. late joiners (K-D). Copy generic (no text/names). `WinnerPicked`+`RoundOpened` same command; LLD 6 one push per `(event,recipient)` (N1), may merge.

## 12. Moderation module

**Not built (M8).** The `writeIn` entry point and real terms: the wordlist holds placeholder tokens.

```ts
type TextKind = "name" | "card" | "pitch";
type CheckResult = { ok: true; text: string }                       // cleaned, stored
                 | { ok: false; reason: "EMPTY" | "TOO_LONG" | "INVALID_CHARS" | "PROFANITY" };
declare function check(text: string, kind: TextKind, mode: "on" | "off"): CheckResult;
```

- **Structural (both modes).** Clean: NFC, trim, collapse whitespace runs, reject control/zero-width (`INVALID_CHARS`). Length in code points vs `TEXT_LIMITS` (`{name:24,card:80,pitch:140}`, contracts, LLD 5): `name` 1..24, `card` 1..80, `pitch` 1..140; `EMPTY`/`TOO_LONG` else. Limits hold filter off; single definition.
- **Profanity (`on` only).** Deterministic, local (M4). `wordlist.ts`: `TERMS` (`{term,match:"word"|"substring"}`), `ALLOW`. `normalize(text)`: (1) NFKC, NFD, strip combining marks; (2) lowercase, strip zero-width/soft-hyphen; (3) confusable fold: Cyrillic/Greek/full-width lookalikes to Latin (`а->a`,`е->e`,`о->o`,`ρ->p`, etc.); (4) leet fold `0->o,1->i,3->e,4->a,5->s,7->t,@->a,$->s,!->i,|->i,+->t` only next to a letter ("2024"/"100%" untouched); (5) collapse >=3 identical letters to 2, also test collapsed-to-1 ("fuuuuck").
  Matching: (a) token pass: split non-letters, token == `word` entry (never "Scunthorpe"/"class"/"assassin"); (b) token substring pass for `substring` entries (long unambiguous 5+ letters); (c) squash pass: remove non-letters, only 5+ `substring` entries ("f.u.c.k","s p a c e d"). `ALLOW` token skipped all passes. Names checked whole and per token.
- **Result/reason.** Failure `PROFANITY`; Engine maps to `CONTENT_REJECTED` with `detail`=reason. Matched word never returned/logged (M3; client renders per reason code, "this word isn't allowed in this game" for `PROFANITY`).
- **Invocation (M1).** Guard 8; four entry points: `createGame` (host name, new mode), `join` (name), `saveDraft` (all texts every call: red, green and the effective shared list, submitted or preserved, in order; blank `EMPTY`), `confirmSubmission` (pitch; blank=none). Later `writeIn` (text+pitch, M8). Not re-run `finishWriting` (validated at save, M2). Uses `game.settings.profanity` at command time; `updateSettings` never rewrites cards.
- **Implementation.** `normalize` fixed point. `check` matches three folds (leet; no leet so "!" separator; leet with <=3 edge symbols trimmed) each plus letter-runs-to-one ("zorrblat","z0rbl@7!","zorblat!"). Optional list arg (default placeholder fake tokens). `moderation/` imports only itself + `@dc/contracts` (`TEXT_LIMITS`); exported `checkText`. Terms collapsed like text ("bas" from "bass" can match "bas", accepted cost). Fixed-point cap `16+2*length`. `INVALID_CHARS`: control chars, soft hyphen, U+061C, U+180E, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+206F, U+FEFF, U+FFF9–U+FFFB, tag block U+E0000–U+E007F, lone surrogates.
- **Wordlist.** Checked-in TS constant; content unspecified (open question 11).
- Cleaned `text` stored in `Game.cards`/`Player.name`; `NAME_TAKEN` key `nameKey(name)` = `normalize` of cleaned name with whitespace removed first ("a 1"=="a1"). Leet fold gives digit/symbol-for-letter collisions ("Team A"/"Team 4", "Ann3"/"Anne"): deliberate impersonation protection, test-pinned.

## 13. Deck Library (D1 to D3)

**Built-in packs are not the library.** Family/adult packs are in-repo content behind `getPack`/`PACK_IDS` (2.1), chosen in LOBBY (`settings.pack`, default `family`), frozen at start; `startGame` materialises red reserve + green deck as ordinary authorless cards. Saved decks are host-owned written-only user content (no green/reserve); packs create no `DeckDoc`, `hosts/{uid}/decks` row or callable (HLD 3.11). No new selector: `totals` counts all registry cards incl. reserve. `PACK_VERSION` 2: family 150 red/119 green, adult 210/158 (39 extras). Source headers rule no near-synonym greens; `content.test.ts` V9 guards curated `legal` keyword family (<=1 matching green, all named) with planted-pair self-test; other clusters unguarded.

[LLD 8](./08-deck-library.md) designs the library: shared cards arrive in the player's draft (`Draft.shared?`, 5.1) and are pooled at `finishWriting` (5.2); there is no deck-import command or event.

## 14. Selectors exposed to the Projector (LLD 2) and the app

Pure, total, side-effect free; hidden state only when named server-only.

```ts
seated(g), activePlayers(g), isPaused(g), effectiveTarget(g)            // target ?? defaultTarget(seated.length)
pauseReason(g): { cause: "too_few_active" | "too_few_seated"; needed: number } | null   // 8.1; computePaused = pauseReason(g) !== null
expectedSubmitters(g): PlayerId[]; waitingOn(g): PlayerId[]; submittedBy(g): PlayerId[]   // who, never what (V3)
cardText(g, id): string; handOf(g, playerId): CardId[]                   // callers (Projector) gate by viewer
revealList(g): { submissionId: CardId; text: string; pitch: string | null }[]   // JUDGING only, revealOrder, no owners
ownSubmission(g, playerId): { cardId: CardId; text: string; pitch: string | null } | null   // viewer's own play; only owner-keyed read (LLD 2 you.ts)
submissionOwner(g, cardId): PlayerId | undefined                         // SERVER-ONLY; legal only after resolution
shownToTable(g, cardId): boolean                                         // removeCard precondition (8.6); never client-exposed
cardsStillToWrite(g, playerId): { red: number; green: number }
playabilityReport(g): { n; target; totals; rMin; gMin; meets: boolean }
awards(g): { peoplesChoice: PlayerId[]; podium: { rank: 1|2|3; round: number; cardId: CardId; playerId: PlayerId; votes: number }[] } | null
votesFor(g, round, cardId): number
```

Engine doesn't decide visibility (LLD 2); guarantees no authorship in `Game` (E8) and `RoundRecord` as sole resolved-text source. `pauseReason` (via `./selectors`, `src/index.test.ts`) gives counts behind `paused` (Projector base reads for view `pause`). `settings.pack` carried by Projector base. `selectors.ts`/`rules/awards.ts` hold them; all exported. Every selector total (unknown card `""`, unknown player `[]`/`null`/0) and returns copies. `effectiveTarget = target ?? settings.targetOverride ?? defaultTarget(seated)`. `waitingOn` is settled field (4.2). `expectedSubmitters` = active roster minus judge; `submittedBy` confirm order. `revealList` `[]` unless JUDGING. `ownSubmission` only viewer-keyed read. `submissionOwner`/`shownToTable` server-only (E9 pairing hidden until `WinnerPicked`; `removeCard` prerequisite). `awards` null variant off; on no votes `{peoplesChoice:[],podium:[]}`; People's Choice co-winners seat order; podium top 3 votes/round/`history` order, rank by position (8.8). `votesFor`/`awards` fixture-proven only (no `castVote` before M8; open question 8 tie-breaks this LLD's). M2 uses these.

Write-in rule (K-A): `Player.powerUsage`/`Submission.writeIn` server-only; Projector exposes `powerUsage` (and "you used your write-in") only in owner's view, never others/spectators/reveal/history/round docs/feed.

## 15. Invariant-to-test matrix

Test stack: `bun test` + fast-check (LLD 0 6). `FC_SEED` from environment, printed on failure (P11); CI `numRuns: 200` per property, nightly `2000`. Tests in `packages/engine/test`.

### 15.1 Shared harness (`test/support/`)

- Factories (`scriptedRng`, `recordingRng`, `counterMintId`, `makeGame`, `makePlayer`, `makeRound`, `addCard`, `gameWithDeck`, `deepFreeze`, `ctxFor`; `pid` 1024 ids); `buildGame` coherent per-phase states (minimums met; disjoint ids; green not in deck); fixture specs/enumerators.
- `enumerators` (`legal.ts`; `removeCard` from 8.6 in `support/removal.ts`) + `exemptions` (`createGame`); meta-test requires each. X2–X5/G1 run fixture + real registry; `Step` carries `drafts`/`actor` (E3/E5/E8 oracle).
- Drivers: legal whole games; churn (joins/leaves/removals, late joiners, recovery, `removeCard`, `endGame`).
- `checkAll` append-only checkers: `checkSerializable`, `checkVersion`, `checkUnchangedWhenNotAggregate`, `checkConservation`, `checkHands`, `checkAggregateChanged`, `checkNoAuthorship`, `checkOwnerHidden`, `checkRevealOrder`, `checkJudges` (independent rotation), `checkRoundMoves`, `checkTopUp`, `checkPlayable`, `checkScoring`, `checkFinished`, `checkEviction`, `checkLateJoin`, `checkWaiting`, `checkRemoveCard`, `checkTalk`; `deepFreeze` every `decide` input (X4).
- `legalCommands` independently enumerates accepted commands with payloads (all accepted, G1), including `saveDraft` with shared cards, a preserved-shared old-client save and a clearing `[]`; `junkCommands` illegal typed + arbitrary JSON (X1). `arbScenario` (`n:3..10`, target, variants, profanity, `steps<=400`; legal/junk/membership steps) drives `runScenario` (per-step seed, `draftChanges`, `RoundRecord`s, `checkAll` every step, observe-only `afterStep` hook).
- Global: `checkConservation` (E5), `checkHands` (E6), `checkGreenSufficiency` (E7), `checkNoAuthorship` (E8), `checkRound` (E9–E14), `checkVariants` (E16), `checkMembership` (E17/E18), `checkVersion` (E3), `checkSerializable` (X2).

### 15.2 Matrix

| Invariant | Unit tests (examples) | Property tests (fast-check) |
|---|---|---|
| **E1** typed rejection, no change | phase/role tables; guard-order combined; hidden probes identical | P-E1: junk -> `ok:false`, allowed code, state unchanged; unknown == other-round id |
| **E2** atomic | accepted state+events+side docs; rejection none | P-E2: no partial; events unless `!aggregateChanged` or `markReminded`/`setTableTalk`/count-only `saveDraft` |
| **E3** version +1 | text-only `saveDraft` same version; count change +1 | P-E3: delta == `aggregateChanged?1:0`; contiguous; event-doc == aggregate |
| **E4** idempotency | same input twice deep-equal; ledger LLD 3 | P-X3 repeat purity; no Engine ledger property |
| **E5** conservation | zone moves (deal/submit/resolve/redraw/reshuffle/evict/`removeCard`/abort); pack seeding; `finishWriting` mints shared reds after written, skipping red registry `cardKey` matches | P-E5: zones duplicate-free == `keys(cards)`; key delta documented; per-kind deltas; pack all checkers |
| **E6** hands <= 7, top-up | initial/post-resolve 7; reshuffle; redraw; reserve-before-discard | P-E6: hands <= 7; post-`pickWinner` 7 |
| **E7** green sufficiency, minimums | fixture deck below minimum; late-join requirement; min-deck win; pack covers `G_min`; no-repeat envelope | P-E7: `greenDeck>=1` when opening; `meetsMinimums` with late-join; `startGame` iff formulas |
| **E8** no authorship | no draft/player link; non-sequential ids; no `drafts`; pack no origin/inert setting; shared cards carry no marker and no event/player/draft link | P-E8: no card/writer link pre-resolution; pool order independent of finishing order; envelope redaction (no `seed`/`actorPlayerId`, `mintId` non-replayable); K-A write-in indistinguishable (`powerUsage` owner-only); pack no origin; shared cards leave no author link; anonymity |
| **E9** owner hidden | owners only `submissions`; no cardId/playerId event pair pre-`WinnerPicked` | P-E9: submit/close events no `cardId`; `revealList` no playerId (V3 LLD 2) |
| **E10** revealOrder fixed | set at close; `passJudging` drops only new judge entry (order; write-in->`redDiscard`) | P-E10: later same-round state subsequence; set == submission cards |
| **E11** judge only picks revealed, only JUDGING | SUBMITTING `WRONG_PHASE`; bad id `NOT_FOUND`; non-judge `NOT_AUTHORIZED` | P-E11: outside `revealOrder` rejected; inside accepted by judge |
| **E12** one judge, rotation | scripted first; wrap; judge left; absent `submissions`; own-round score unchanged; reassigned void keeps passed-to judge; paused judge evicted -> null then `JudgeChanged{from:null,reason:"resumed"}` | P-E12: one active judge at open; null only paused; rotation independent except reassigned void; absent `submissions` |
| **E13** one submission/player, from hand, final | repeat confirm `ALREADY_SUBMITTED`; not-in-hand `NOT_IN_HAND`; `writeIn` after confirm; after redraw | P-E13: unique `playerId`; consumed hand card; removal only pass/evict/`removeCard` |
| **E14** resolves once, one point | repeat pick `WRONG_PHASE`; one `WinnerPicked`; pile/history +1 | P-E14: piles + evict-returned green reconcile history; round once; winner != judge |
| **E15** finish | FINISHED, `round=null`, only `castVote`/`endGame`/`deleteGame`; no `RoundOpened` after | P-E15: target -> FINISHED terminal except three |
| **E16** variants | write-in/redraw once/disabled `VARIANT_UNAVAILABLE`; own-card `NOT_AUTHORIZED`; vote replace; scoring vote-independent | P-E16: `powerUsage` false->true; scoring vote-independent; no own-card vote. Write-in, redraw and vote commands: not built (M8). |
| **E17** removal | judge/player/score-pile/writer/paused/host-self removals; `departure`; last submitter `allIn`; `endGame` write-in; removeCard counts piles | P-E17: evicted zones empty, in decks; no departed `waitingOn`; judge active/paused-null; conservation |
| **E18** late join | writing no cards; ready until `RoundOpened`; activation 7/0; recovery sits out | P-E18: writing/ready no cards/submission; activation boundary/`PlayStarted`/recovery; score 0 |
| **M1** server-side at write | `check` at four entry points (12); `saveDraft` red, green and shared; writeIn M8; modes | P-M1: `check(on)` reject -> all entry points reject; none accepts rejected |
| **M2** mode affects future writes only | mid-game `profanity` leaves cards; later `writeIn` follows mode | P-M2: `updateSettings{profanity}` leaves `cards` |
| **M3** reason | each reason crafted; matched word absent | P-M3: rejection JSON no input substring beyond enum |
| **M4** deterministic, local | repeated `check` equal; `moderation/` imports only itself | P-M4: pure/total full Unicode; fold idempotent; variants caught; `ALLOW` passes |
| **X1** `decide` is total | malformed payloads | P-X1: arbitrary JSON `cmd` -> `Result`, no throw |
| **X2** JSON-safe state | roundtrip equals state | P-X2: deep-equal roundtrip; no `undefined` |
| **X3** determinism | same input/seed deep-equal | P-X3: same seeds+`mintId` identical; other seeds only shuffles/first judge; recorded `seed` replays non-minting steps |
| **X4** no mutation | deepFreeze inputs | P-X4: frozen runs, no `TypeError` |
| **X5** `now`-independence | different `now` runs | P-X5: equal after zeroing five timestamps |
| **X6** red supply never short | min-deck N=3/10 all-variant games; pack reserve before discard; no-repeat envelope 3/T8..6/T6, 7/T5 final-only repeats, 8–10/T4 tail | P-X6: `draw` never short for valid minimums + late-join requirement |
| **X7** late-join sufficiency | examples 9.4; shared entries leave write counts/targets and late-join requirement unchanged | P-X7: after pending writers finish `meetsMinimums` holds |
| **X8** waiting fields | episode/gen on start/open/close/judge/void/un-pause not submit/finish; WRITING `waitingOn`; late joiner clock untouched, leaves finish; late joiner saveDraft; stale-gen no-op; null `reminderDueAt` inactive | P-X8: `waitingOn` == independent; `reminderDueAt` null iff episode null; offset 24 h at start, always >=24 h; accepted `markReminded` sets `now+24 h`, leaves waiting; gen non-decreasing, changes iff episode starts |
| **X9** caps | `totalJoins=50` `join_cap`; 50 LOBBY cycles refused; votes 1500 `vote_cap`, replace accepted | P-X9: `totalJoins` monotonic == accepted joins; `votes.length<=MAX_VOTES` |
| **X10** removeCard reach | shown greens/discard red accepted; deck/hand/unrevealed `NOT_FOUND`; below-minimum `NOT_PLAYABLE`; variants replace | P-X10: accepted iff `shownToTable`+guard; unshown == unknown-id rejection |
| **G1** generator sanity | every `legalCommands` entry accepted | P-G1: all emitted accepted |

**Coverage over real `REGISTRY`.** Every registered command has enumerator/exemption + junk rows; X1–X5, G1, global checkers cover all.

- **Lobby**: E1 five commands; E7 formulas vs independent; X9 caps/monotonic; `createGame` exemption.
- **Writing**: E1 start/draft/finish; E3 saveDraft (shared-only no aggregate change); E5 zones/creation (shared mint/skip); E6 top-up; E7 start; E8 ids/redaction/spread/no `Game.drafts`, shared leave no author link; shared guard 7 cap/duplicate `cardKey`, guard 8 red-then-green-then-shared moderation, absent-preserve, `[]` clear, shuffle with written reds ahead of the reserve; slot 1/first judge; scripted phases.
- **Rounds**: E1 round commands; E5 zones/whole games; E6 top-up; E7 PLAYING; E10; E11 property; E12 rotation; E13/E14; E15 reachable; X6; scripted win + churn.
- **Membership/stalls**: E1 passJudging/endGame/membership; E10 pass; E12 stalls/paused judge; E15 endGame; E17 units+churn property; E18; X7; slots 3/3a/4 + pause cancel.
- **Waiting**: E1 markReminded/no-ops; 24 h advance; X8 real commands; P-X8 churn+clock; same-key void-reopen hand-built only.
- **Moderation/removeCard**: V1/V2; M1–M4; pitch; saveDraft texts; nameKey; M2; removeCard guards/reach/zones/minimums/conservation.
- **Events/selectors**: catalog 22 tags (2 emitter-less); ordered events; EventDoc/redaction; N2 scan; E9 churn; selectors 14, revealList V3, awards fixtures; exports.
- **`deleteGame`**: D1–D5; cascade/job/stuck line LLD 3 10.3, callable/ID12 LLD 4.
- **Built-in packs**: reserve zone/order/shuffle; mint counts/sorted/no rng; writeCounts 10/0; all checkers; no-repeat envelope (3/T8 65/180, 4/T8 115/190, 5/T7 159/200, 6/T6 197/210, 7/T5 final-only repeats, 10/T4 tail); determinism; settings.pack; aggregate 25,499/33,288 bytes.
- **Table talk**: eight-id catalog; strict payload; guard ladder/errors; `ALREADY_TALKED` once/epoch (property); clear paths; no talk in history/record/doc/events; `checkTalk`.

**Not covered by Engine suites.** E4 idempotency/CAS, stored `EventDoc`, `Reminder` outbox, Store `draftChanges`: LLD 3. Sweep/recipients/`JudgeChanged`: LLD 6. Client `markReminded`: LLD 5 (API4). Auth deletion: LLD 4. Null `judgeId`/removed history card projection: LLD 2. Open: `writeIn`/`redraw`/`castVote`/E16/X6 heavy redraw/E15 vote accept/vote awards/write-in moderation = M8 (write-in branches of `reassignJudge`/`evictPlayer`/`abortRound` fixture-only); `settings.writeCountsOverride` and the pre-populated-registry branches of 9.3 are unreachable by any command and fixture-proven only (compat-pinned); real wordlist = M8. Talk on devices/i18n not proven.

Extra scripted unit scenarios: 3-player win; stalled judge/void; exhausted-deck redraw; paused recovery; tie awards; stale `passJudging`.

## Open questions / conflicts

1. **Error taxonomy gaps.** HLD 4.3 lacks `NOT_PLAYABLE`, `INVALID_ARGUMENT`, `VARIANT_UNAVAILABLE`; proposed 5.3 with detail enums. Alternative fold into `WRONG_PHASE` hides reasons; LLD 5 adds to `@dc/contracts` or vetoes.
2. **Scheduler writes aggregate (resolved, LLD 3 7/LLD 6):** `markReminded` system command (7.4); EventDoc `events:[]` + one `Reminder` outbox row; `Actor` `system`.
3. **E18 vs pause deadlock (resolved):** recovery activates ready immediately (settle step 3); cards received, sit out in-flight round. Proven `test/stalls.test.ts`.
4. **E15 vs final voting (resolved):** `castVote`+`deleteGame` accepted in FINISHED.
5. **Notification triggers from HLD 3.8 (resolved, U1):** 11.1 adds `WritingStarted`, `JudgeChanged` (new judge; old judge when `passed` in SUBMITTING owes card; LLD 6 3.2), un-pause; WRITING episode reminders cover WRITING/SUBMITTING/JUDGING; late-joiner activation via next `RoundOpened`.
6. **`greenDiscard` dead:** HLD lists it; gameplay.md gives green no discard path. Kept empty; remove if HLD allows.
7. **Void + judge rotation (resolved):** reassigned judge kept after void via `judgeReassigned` + explicit judge in `voidRound` (8.3); gameplay.md "Stalled judge"; proven `test/stalls.test.ts`.
8. **gameplay.md silences filled here:** People's Choice co-winners; podium tie-break votes/round/play order; one replaceable vote per voter/round; votes any resolved round; judge may vote; tie-after-round moot.
9. **Aggregate size/votes (resolved):** `MAX_VOTES=1500` (`vote_cap`), `MAX_TOTAL_JOINS=50` (`join_cap`, monotonic `totalJoins`) bound `votes[]`/`players[]`; subcollection optional if cap low.
10. **Target/N after start:** default target frozen at `startGame`; late joiners raise N not T; mid-game recompute rejected.
11. **Wordlist content/policy:** mechanism resolved (placeholder fake tokens; content M8); actual terms/hard-list-off/language scope need content decision. `removeCard` minimums guard (8.6) blocks offensive card at exact `R_min`/`G_min`; escape `endGame`; decided U3 (guard kept, shown cards only).
12. **`writeProgress`/`drafts[]` (resolved 4.1):** counts mirrored, text in draft docs, `saveDraft` bumps aggregate only on count change; LLD 3 accepts `draftChanges` + `aggregateChanged:false`.
13. **`updateSettings` phase:** `profanity` only allowed WRITING/PLAYING.
14. **Name uniqueness:** departed names freed (unique among seated).
15. **Id/uid conventions:** app mints `PlayerId`; seat uid `seat:{gameId}:{playerId}`; `createGame` takes `gameId`/`roomCode`/`hostPlayerId`; LLD 4/3 confirm.
16. **Event docs/versions (decided):** `aggregateChanged:true` writes `events/{version}` (possibly `events:[]`), contiguous, no gaps (LLD 3 2.3/5.5); Engine half proven (`test/events.test.ts`), stored doc/omission LLD 3; `finishWriting`/`writeIn` omit `seed`/`actorPlayerId`.
17. **Leaver score pile (declared, U2):** returns to green deck; points leave with player (8.5 step 2).
18. **Write-ins indistinguishable (K-A, decided):** recirculate via `redDiscard`; no event/EventDoc (`commandType:"confirmSubmission"`)/outbox/`RoundRecord`/history/other view marks write-in; `powerUsage` owner-only; residual familiar-text guessing.
19. **Judge evicted while paused (decided):** no other active (paused only) -> `judgeId=null` until resume, then `nextJudge(active,judgeCursor)` + `JudgeChanged{from:null,reason:"resumed"}` (8.2 3a, 8.3); LLD 2 tolerates null, LLD 6 maps `resumed` like `left`; proven `test/stalls.test.ts`.
20. **Revealed play vanishing from JUDGING (resolved, issue #28):** paths `removeCard` (8.6), submitter leave/removal (E17 step 1), `passJudging`/judge eviction (`reassignJudge` drops new judge's play from `revealOrder`). `Round.played` snapshotted by `closeRound`, pruned by `evictPlayer`/`reassignJudge` (public; pinned `privacy-test/oq20.test.ts`), never `removeCard` (silent). Projector `submittedBy` = `played` sorted `joinOrder` (N played, N−1 cards, no author); `absent` from `played`. Residuals accepted: later leave shrinks `played` not reveal (`withdrawn` true for played leaver); later judge pruned from `played`, identifying them (pinned above).
21. **Table-talk clear point (resolved, issues #147/#167):** literal `openRound` clear + terminal FINISHED/ENDED + eviction/leave; `resolveRound` opens next round same `pickWinner` commit, so talk cleared immediately (no result-toast persistence/boundary; 8.3 step 5, 8.5 step 4). One per round/epoch, exact eight ids, strict wire (LLD 5 2.4), second `ALREADY_TALKED` no detail. Proven (`test/table-talk.test.ts`, contracts `talk.test.ts`, privacy RD9, functions integration).

## Interfaces to other LLDs

| LLD | Engine provides | Engine expects |
|---|---|---|
| 2 Projector | `Game`/`Round`/`RoundRecord`/`Player` types; 14 selectors; no authorship (E8), owners public only after `WinnerPicked`; `actorRole`; `Player.talk` | `project`/`projectFeed` in `packages/engine/src/project`; `submissionOwner`/`hand` secret, gate `Roles`; `powerUsage` owner-only, never `Submission.writeIn` (K-A); tolerates null `judgeId` paused; `players[].talk` public live only (never `RoundDoc`, null outside WRITING/PLAYING/departed); resolved text from `RoundRecord` |
| 3 Store & command transaction | `decide` result (`state`,`aggregateChanged`,`events`,`draftChanges`,`roundRecords`,`seed`,`deleteGame`), scheduler fields top-level, `version` incremented, `redactEnvelope`, event-doc rule (16), section 10 boundary | Read aggregate + actor draft doc (`saveDraft`/`finishWriting`) one txn; supply `ctx` (`now`, CSPRNG `makeRng(seed)`, CSPRNG `mintId`, `actor`, `drafts`); write draft changes, round records, events (`{version,at,commandType,events}` + `seed`/`actorPlayerId` unless `redactEnvelope`; `commandType:"confirmSubmission"` for `writeIn`; one per `aggregateChanged`), outbox, ledger, views; skip bump/fan-out if `aggregateChanged:false`; `deleteGame` performs S5; ledger + CAS retry; single-field index `reminderDueAt` |
| 4 Identity | `actorRole`, `seatUid`, `uid`->player via `players[].uid`; `join` requires `actor.uid===seatUid(...)`; `PlayerRemoved`/`PlayerLeft` trigger Auth deletion/token revocation | Mint `playerId` + seat tokens before `join`; confirm uid format; supply `hostId`/`hostPlayerId` for `createGame`; host reissue no command |
| 5 Command API & contracts | payload fields (7), `ErrorCode` incl. proposed, `Rejection.detail` enums, `expectedVersion` semantics (5.3 step 3), `TALK_EMOTES` + strict `setTableTalk` payload | zod schemas; export `Command`/`ErrorCode` from `@dc/contracts`; validate envelope; pass `expectedVersion` untouched; map `EngineInvariantError` internally, `Rejection` to wire; `markReminded` system-only; share `TALK_EMOTES`/`TalkEmoteSchema` |
| 6 Notifications & Scheduler | event catalog (11), trigger table (11.1), waiting fields maintenance, `markReminded{episode,episodeGen}` | resolve recipients from event+post-state, dedupe `(eventId,uid)` (N1), no text (N2); sweep denormalized fields; implement 11.1 (U1) |
| 7 Web Client | nothing directly; derived via `GameView` | render `Rejection` codes/`detail` incl. `CONTENT_REJECTED` reasons; no recomputation |
