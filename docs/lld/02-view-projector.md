# Deep Cuts: LLD 2, View Projector & GameView

Status: Built: viewers, projection, redaction, round docs, fan-out and their tests (sections 1–11). Designed only: the commands that would change votes and power usage (sections 8, 11) (M8).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1). Specifies `project` and helpers in `packages/engine/src/project/`: viewers, per-phase visibility, fan-out, stored round records, anonymity tests. Builds on LLD 1 types unchanged (`Game`, `Player`, `Round`, `RoundRecord`, `RoundSummary`, `Draft`, `Roles`, `actorRole`, LLD 1 §14 selectors, LLD 1 §11 events). HLD V1–V7 stand; additions are **PJ1 onward**. Conflicts: "Open questions / conflicts"; "must" is testable.

## 1. Scope and principles

- `project` alone turns a `Game` into client-readable data (V1); everything else enforces a closed allowlist, complete fan-out and tests.
- Pure/total (PJ1): output depends only on `(game, viewer)`; no clock, randomness, I/O, Firestore. Timestamps from caller.
- **Content authority.** `GameView`/`ViewDoc`/`RoundDoc` + zod schemas live in `packages/contracts` (LLD 5; tech-stack §8). TypeScript below is normative for field names, nullability, meaning. `contracts` imports no workspace package (LLD 0 §3), so view types cannot reference `Game`/`Player`/`Card` (structural half of 11.6).
- Optional keys omitted, never `undefined` (X2/Firestore); "nothing here" in a present section is `null`.
- Out of scope: LLD 3–7.

## 2. Package layout and public API

```
packages/engine/src/project/
  index.ts          # public exports
  viewer.ts         # Viewer, viewerFor, viewersOf, docIdOf
  base.ts           # shared view part (built once per projector)
  you.ts            # sole reader of hands, own submission/votes, powerUsage
  host.ts           # HostPanel
  turn.ts           # YouTurn
  projector.ts      # project, makeProjector (split from index to avoid fanout cycle)
  fanout.ts         # fanOut, fanOutWith, assertViewDoc, sameContent, draftRegion, ViewWrite, region fields
  size.ts           # utf8Length (PJ14)
  feed.ts           # toRoundDoc, projectFeed
  rev.ts            # PROJECTOR_REV = 7

privacy-test/       # section 11 tests; imports @dc/engine, @dc/engine/test-support/*
```

```ts
export function project(game: Game, viewer: Viewer): GameView;
export function makeProjector(game: Game): (viewer: Viewer) => GameView;   // shared part built once
export function viewerFor(game: Game, uid: Uid | null): Viewer;            // null = anonymous spectator
export function viewersOf(game: Game): ViewTarget[];                       // every doc that must exist
export function fanOut(prev: Game | null, next: Game, o: { now: number; storedRev: number }): ViewWrite[];   // storedRev = viewsRev of stored docs (store.viewsRev)
export function draftRegion(draft: Draft | null, seq: number): { draftSeq: number; draft: Draft | null };
export function toRoundDoc(rec: RoundRecord): RoundDoc;
export function projectFeed(records: readonly RoundRecord[], sinceRound?: number): RoundDoc[];
export const PROJECTOR_REV: number;
export const VIEW_REGION_FIELDS: readonly [...];   // mergeFields lists (8.4)
export const DRAFT_REGION_FIELDS: readonly [...];
```

`project`/`projectFeed` are LLD 1 §2.1 re-exports; vs HLD 3.6, `project` unchanged, `projectFeed` takes records not `(game, viewer)` (3.1, 7). Imports in `project/`: LLD 1 types, `selectors.ts`, `@dc/contracts`. Lint (extends LLD 0 P5) on `project/**` (tested `lint-test/lint-policy.test.ts` L8):

- `handOf`/`ownSubmission` only by `you.ts`; `submittedBy` (PJ6), `submissionOwner` by no file (PJ4).
- Only allowed object spread: `...base` (shared part from named fields); views built field by field. Syntactic rule (`Object.assign`/`structuredClone` bypass); strict schema (PJ2) + review backstop.
- Base `CLOCK_AND_ENTROPY`/import rules re-spread in `project/**` (later flat-config block replaces options).

Engine index exports `project`, `makeProjector`, `viewerFor`, `viewersOf`, `docIdOf`, `fanOut`, `draftRegion`, `toRoundDoc`, `projectFeed`, `PROJECTOR_REV`, `VIEW_REGION_FIELDS`, `DRAFT_REGION_FIELDS`, types `Viewer`, `ViewTarget`, `ViewWrite`; `fanOutWith`, `assertViewDoc`, `sameContent`, `utf8Length` exported for tests only. `ViewTarget` = `{docId, viewer}`; `docIdOf(viewer)` = uid or `"spectator"`. `project` throws `EngineInvariantError` (fail closed) for non-seated `player` viewer and host viewer whose uid isn't host's; host panel decided by `seat.uid === hostId`, not viewer `isHost`. `makeProjector(game)` builds shared part once (`base.ts`); returned views share nested arrays/objects (treat immutable).

## 3. Viewers

### 3.1 The `Viewer` type

```ts
type Viewer =
  | { kind: "player"; uid: Uid; playerId: PlayerId; isHost: boolean }   // seated: writing | ready | active (incl. host's seat)
  | { kind: "spectator"; uid: Uid | null; isHost: boolean }             // uid null = shared spectator doc; isHost true = host with no seat
  | { kind: "departed"; uid: Uid; playerId: PlayerId; reason: "left" | "removed" | "gone" };
```

HLD form widened by `departed` and `uid` (doc key derives from viewer). Judge is not a viewer kind: `round.judgeId` is game state, computed in `project` from `playerId`, so changes can't leave a stale viewer. Audiences: `player`, `host` (unseated host), `spectator`, `departed`.

### 3.2 Deriving a viewer: `viewerFor(game, uid)`

Uses `actorRole(game, {kind:"user", uid})` (LLD 1 §6) plus departed lookup:

| Condition (first match) | Viewer |
|---|---|
| `roles.playerId !== null` (seated) | `player`, `isHost = roles.host` |
| `roles.host` (host with no seat: left, removed themselves, never seated) | `spectator`, `uid = hostId`, `isHost = true` |
| `uid` matches a `players[].uid` with status `left` or `removed` | `departed`, `reason = status` |
| otherwise (including `null`) | `spectator`, `uid = null`, `isHost = false` |

Order matters: a host who left their seat has a `left` record with `uid === hostId`; host rule wins, so no tombstone for the host (PJ9). LLD 1 `Roles.spectator` covers departed for command authorization; the view distinguishes them (5.4).

### 3.3 The full viewer set: `viewersOf(game)`

```ts
interface ViewTarget { docId: string; viewer: Viewer }
```

| docId | Viewer | Included when |
|---|---|---|
| `player.uid` (`seat:{gameId}:{playerId}`, or `hostId` for host's seat) | `player` | one per player with status `writing`, `ready` or `active` |
| `hostId` | `spectator{uid: hostId, isHost: true}` | host has no seated player record (and `hostId` is not already a `player` doc) |
| `"spectator"` | `spectator{uid: null, isHost: false}` | always (`enabled` carries `settings.spectators.enabled`) |
| `player.uid` | `departed` | one per player with status `left` or `removed` whose `uid !== hostId` |

`viewersOf(next)` is complete; `fanOut` also tombstones docIds in `viewersOf(prev)` absent from `viewersOf(next)` (LOBBY `leave` deletes player record, LLD 1 7.2) with reason `"gone"`. Cardinality: seated (≤10) + spectator + optional host + departed (bounded by total joins; open question 9).

### 3.4 Key stability, rejoin, and the host's shared seat

- Doc key is Firebase `uid` (tech-stack 5). Seat uid `seat:{gameId}:{playerId}` (LLD 1 `seatUid`) never changes: `rejoin` mints a fresh custom token for same uid; host `reissue` rotates only the secret hash. Rejoin keeps listener path, rewrites nothing (PJ10).
- Host seat has `uid = hostId`: one doc `views/{hostId}`, seated or not. Losing seat rewrites unseated-host view (hand gone, host panel kept); seated it is `player` + host panel.
- Anonymous spectators share `views/spectator`; per-device uids never key a doc. Removed player's Auth user is deleted (tech-stack 4), cannot rejoin; new join gets new `playerId`/uid/doc.
- `"spectator"` cannot collide with a uid: seat uids contain `seat:`; Firebase uids are 28 chars.

## 4. `GameView` and the stored document

### 4.1 The view document (envelope)

```ts

interface ViewDoc {
  schema: 1;
  viewsRev: number;
  gameId: GameId;
  enabled: boolean;
  version: number;
  generatedAt: number;
  view: GameView | null;


  draftSeq?: number;
  draft?: Draft | null;
}
```

`view` is a complete replacement every write (never a delta; keeps F2 true). `draft` exists so saving a draft neither fans out nor reads others' drafts (LLD 1 4.1: `saveDraft` doesn't bump the aggregate unless counts change).

### 4.2 Types

```ts
type GameView = SpectatorView | HostView | PlayerView | DepartedView;

interface LiveViewBase {
  kind: "live";
  gameId: GameId;
  version: number;
  phase: Phase;
  paused: boolean;
  pause: { cause: "too_few_active" | "too_few_seated"; needed: number } | null;
  settings: PublicSettings;
  target: number;
  targetFrozen: boolean;
  writeCounts: { red: number; green: number } | null;
  players: PlayerPublic[];
  waitingOn: PlayerId[];
  round: RoundPublic | null;
  resolved: number;
  winnerId: PlayerId | null;
  awards: AwardsView | null;
}
interface SpectatorView extends LiveViewBase { audience: "spectator" }
interface HostView      extends LiveViewBase { audience: "host"; host: HostPanel }
interface PlayerView    extends LiveViewBase { audience: "player"; you: YouView; host?: HostPanel }
interface DepartedView  { kind: "departed"; audience: "departed"; gameId: GameId; version: number; reason: "left" | "removed" | "gone" }

interface PublicSettings {
  targetOverride: number | null; profanity: "on" | "off"; pack: "family" | "adult";
  variants: { pitch: boolean; writeIn: boolean; redraw: boolean; peoplesChoice: boolean };
  spectators: { enabled: boolean; vote: boolean };
}

interface PlayerPublic {
  id: PlayerId; name: string; joinOrder: number;
  status: PlayerStatus;
  isHost: boolean;
  score: number;
  cardsLeft: { red: number; green: number } | null;
  departure: { round: number | null; withdrawn: boolean } | null;
  progress: { saved: { red: number; green: number }; target: { red: number; green: number } } | null;
  talk: TalkEmoteId | null;
}

interface RoundPublic {
  number: number; judgeId: PlayerId | null; phase: RoundPhase;
  green: { id: CardId; text: string };
  expected: PlayerId[];
  submittedBy: PlayerId[];
  reveal: RevealCard[] | null;
}
interface RevealCard { submissionId: CardId; text: string; pitch: string | null }

interface AwardsView {
  peoplesChoice: PlayerId[];
  podium: { rank: 1 | 2 | 3; round: number; cardId: CardId; playerId: PlayerId; votes: number }[];
}

interface YouView {
  playerId: PlayerId; status: PlayerStatus; isHost: boolean; isJudge: boolean;
  turn: YouTurn;
  score: number;
  roomCode: string;
  hand: { id: CardId; text: string }[];
  writeTarget: { red: number; green: number } | null;
  cardsLeft: { red: number; green: number } | null;
  powerUsage: { writeIn: boolean; redraw: boolean };
  yourSubmission: { cardId: CardId; text: string; pitch: string | null } | null;
  myVotes: Record<string, CardId>;
}

interface HostPanel {
  roomCode: string;
  playability: { n: number; target: number; totals: { red: number; green: number }; rMin: number; gMin: number; meets: boolean };
  writeCountsOverride: { red: number; green: number } | null;
}
```

Cards are pooled with no author link: an author may see their card played/picked by others, and a judge may pick a card they wrote; no provenance cue exists.

No `result` field (HLD's representative view had one): resolved rounds with owners/texts/pitches are `RoundDoc`s of §7; the view carries `resolved` so clients know how many to expect. Old texts aren't derivable from `Game` after removal/pitch drop; records are world-readable; views stay small/uniform.

### 4.3 Departed viewers

`DepartedView` has no player list, settings, round or card; it only says "you are no longer in this game". Removed player's Auth user is deleted and refresh tokens revoked (tech-stack 4), but an issued ID token stays valid up to an hour and Firestore rules can't check revocation, so an open listener could keep reading `views/{uid}` meanwhile. The tombstone is what it reads; then the client may call `spectate` and follow `views/spectator` if enabled (also voluntary leavers).

### 4.4 `YouTurn`

`you.turn` is computed once here (`turn.ts`, `youTurn`) so clients never derive rules (C1, LLD 0 open question 5). Precedence, first match: LOBBY; `over` (FINISHED/ENDED, also beats late joiner's `write`); `write`/`ready`; `paused`; `sit_out`; judge/submission state. PLAYING with no round (never once settled) falls back to `wait`.

```ts
type YouTurn = "lobby" | "write" | "ready" | "submit" | "submitted" | "judge" | "judge_wait" | "wait" | "sit_out" | "paused" | "over";
```

| Phase and state | `turn` |
|---|---|
| LOBBY | `lobby` |
| WRITING or PLAYING, status `writing` / `ready` | `write` / `ready` |
| PLAYING and `paused` (active; `write`/`ready` first, so paused late joiner stays `write`/`ready`) | `paused` |
| PLAYING, active, not in `round.roster` (paused-recovery activation, LLD 1 8.2 step 3) | `sit_out` |
| SUBMITTING, judge | `wait` |
| SUBMITTING, non-judge, no submission / has submission | `submit` / `submitted` |
| JUDGING, judge / non-judge | `judge` / `judge_wait` |
| FINISHED, ENDED | `over` |

**`judge_wait`** = waiting on judge to pick (vs others submitting: `submitted` for non-last submitter, `submit` for not-yet-played). Last confirm closes the round in the same command (LLD 1 8.2 slot 4), so that player goes `submit` → `judge_wait`, never `submitted`. `wait` only for SUBMITTING judge and no-round fallback. `you.turn` is own-only (5.2) with no data beyond the enum. No timer/nudge: host's "Pass judging" is the documented way out of an idle judge (gameplay.md "Stalled judge", LLD 7 7.4); nudge/"show how long" deferred (#139).

## 5. Redaction tables

Legend: **Y** visible; **own** viewer's own only; **-** omitted; **host** only if `isHost`. Columns: **Pl** non-judge player, **Jd** judge, **H** seated host (Pl/Jd + host panel), **HU** unseated host, **Sp** shared spectator, **Dp** departed. Y in Pl also Y for Jd/H unless noted. Loose schema reads missing `departure`/`pause`/`progress`/`talk` as null; strict requires them.

### 5.1 Shared fields (`LiveViewBase`)

| Field | Pl | Jd | H | HU | Sp | Dp | Phase notes |
|---|---|---|---|---|---|---|---|
| `kind`, `gameId`, `version`, `audience` | Y | Y | Y | Y | Y | Y | `Dp` gets reduced `DepartedView` only |
| `phase`, `paused`, `settings`, `target`, `targetFrozen`, `writeCounts` | Y | Y | Y | Y | Y | - | `writeCounts` null before `startGame` |
| `players[]` (`id`, `name`, `joinOrder`, `status`, `isHost`, `score`) | Y | Y | Y | Y | Y | - | departed listed with `score: 0` |
| `players[].cardsLeft` | Y | Y | Y | Y | Y | - | non-null only for `writing` with `writeTarget` (null in LOBBY; late joiner in PLAYING); `{0,0}` if empty; counts only (V4) |
| `players[].departure` | Y | Y | Y | Y | Y | - | who left after LOBBY, round open (null in WRITING), played-it flag (withdrawn); null seated/absent; restates `status`/`submittedBy` shrink, no authorship (OQ 8) |
| `players[].progress` | Y | Y | Y | Y | Y | - | `{saved, target}` from `writeProgress` + own `writeTarget` (late joiner `max(writeCounts, deficit)`, LLD 1 9; never derived); non-null iff `cardsLeft`; `cardsLeft = max(0, target - saved)`/colour; counts only (V4/E8), public; web shows red only |
| `players[].talk` | Y | Y | Y | Y | Y | - | live emote from eight `TALK_EMOTES` (`Ha!`, `Nice`, `Ouch`, `Hmm…`, `Hurry up`, `Good luck`, `Wow`, `GG`) or null; same all live audiences (paused too); null unset/departed/outside WRITING/PLAYING; never in `RoundDoc`/history/secret |
| `pause` | Y | Y | Y | Y | Y | - | `too_few_active` (PLAYING, active<3) / `too_few_seated` (WRITING, seated<3) + `needed` (`3 - count`) from `pauseReason` (LLD 1 8.1); null iff not paused; counts only |
| `waitingOn` | Y | Y | Y | Y | Y | - | `[]` in LOBBY/FINISHED/ENDED |
| `round` | Y | Y | Y | Y | Y | - | null outside PLAYING |
| `round.green`, `number`, `judgeId`, `phase`, `expected` | Y | Y | Y | Y | Y | - | public by gameplay.md |
| `round.submittedBy` | Y | Y | Y | Y | Y | - | SUBMITTING+JUDGING; who, never what (V3). SUBMITTING live; JUDGING `Round.played` (LLD 1 OQ 20), so host `removeCard` doesn't shrink; leave/removal/passJudging drops (open question 8) |
| `round.reveal` | Y | Y | Y | Y | Y | - | JUDGING only, same order for all (PJ6); `pitch` if variant; no owner/write-in marker (PJ5); text public from judging start (KEEP); web felt may draw it (LLD 7 7.1a) |
| `resolved`, `winnerId` | Y | Y | Y | Y | Y | - | `resolved` = round-doc count; `winnerId` FINISHED only (null in ENDED even if stored) |
| `awards` | Y | Y | Y | Y | Y | - | FINISHED/ENDED with `peoplesChoice`; null before; votes never tallied earlier (PJ5) |

### 5.2 Viewer-specific fields

| Field | Pl | Jd | H | HU | Sp | Dp | Phase notes |
|---|---|---|---|---|---|---|---|
| `you` | own | own | own | - | - | - | any phase with a seat |
| `you.hand` | own | own | own | - | - | - | only PLAYING and `active`; `[]` otherwise, incl. FINISHED/ENDED (PJ9) |
| `you.yourSubmission` | own | - | own | - | - | - | SUBMITTING/JUDGING for non-judge who submitted; null after resolution. Also in `reveal` (owner knows) |
| `you.powerUsage` | own | own | own | - | - | - | own only: visible write-in flag would identify its owner among reveals (PJ5); only write-in/redraw trace; other docs/fields never mark write-in (K-A) |
| `you.writeTarget`, `cardsLeft` | own | own | own | - | - | - | `writing` with `writeTarget` only (late joiners included); both null in LOBBY (`writing` without target, LLD 1 3.2). `cardsLeft` `{0,0}` when empty, not finished: `finishWriting` flips to `ready` |
| `you.myVotes` | own | own | own | - | - | - | only with `peoplesChoice`; spectator votes client-local (open question 5) |
| `you.roomCode` | own | own | own | - | - | - | not in spectator doc (R2) |
| `you.turn`, `isJudge`, `isHost`, `score`, `status`, `playerId` | own | own | own | - | - | - | |
| `host` (`roomCode`, `playability`, `writeCountsOverride`) | - | - | host | host | - | - | every phase incl. ENDED, seated/unseated (`HostView.host` required); pool sizes/thresholds only, no identities |
| `draft` region (`ViewDoc.draft`) | own | own | own | - | - | - | WRITING, or PLAYING for late joiner `writing`; carries the viewer's own red, green and optional `shared` list (`Draft.shared?`, omitted when empty); cleared (`null`) by `finishWriting`, eviction |

### 5.3 What each phase contains

| Phase | What the views carry |
|---|---|
| LOBBY | Players/statuses, effective target preview, settings, host panel (playability). No `round`, no hands, `you.turn = lobby`. Every seat `writing` but `writeTarget`/`cardsLeft` null until `startGame` |
| WRITING | `cardsLeft`/`progress` per writer, `waitingOn` = unfinished writers, own `draft` (including any shared cards). Others' drafts (red, green and shared)/pools absent (V4, E8). After `finishWriting` only `ready`; own cards not shown back |
| PLAYING / SUBMITTING | Green card, `expected`, `submittedBy`, own hand + `yourSubmission`. No others' submission texts; no owner/card pairing |
| PLAYING / JUDGING | `reveal[]` for all in `revealOrder`, `submittedBy`, own hand. No owners (E9) |
| PLAYING and `paused` | Underlying data + `paused: true`, `pause`; `you.turn = paused` for active players; hands visible. `round.judgeId` may be `null` (judge evicted, LLD 1 8.3): `isJudge` false for all, `turn` `paused`. Paused JUDGING may have empty reveal (`removeCard`, LLD 1 8.2, 8.6), voided on recovery; resume assigns judge (`JudgeChanged{from: null, reason: "resumed"}`) |
| Round resolves | Finishing commit writes `rounds/{n}` (owners/texts), rewrites views with next round (or FINISHED); `resolved = n` |
| FINISHED | `winnerId`, `awards`, `round: null`, `you.hand: []`, `turn = over`; history in round docs |
| ENDED | As FINISHED without `winnerId`; `round: null`. Readable until `deleteGame` (Q10) |
| Late joiner | Player view (`writing`, then `ready`) with empty hand; `turn` `write`, `ready`, then `sit_out` or normal once activated at next boundary |

**Table talk.** `players[].talk` is public live data in every audience during WRITING/PLAYING (paused included); `setTableTalk` is rejected while paused, but a prior talk persists until cleared. Clears at next `openRound` (normal `pickWinner`, void/reopen, WRITING-to-PLAYING `beginPlay`), on FINISHED, `endGame`, eviction/leave. `resolveRound` opens the next round in the same `pickWinner` commit, so non-final views already have `talk: null`; no later boundary adds "visible through result toast". `RoundDoc`/`RoundRecord`/`history` never carry talk.

### 5.4 What a removed or departed player sees

On the commit setting status `left`/`removed` (or deleting LOBBY record), their doc is rewritten in that transaction to `view: DepartedView`, `draft: null`. Nothing else visible via that doc; spectator doc and world-readable round docs remain open to anyone with game id (open question 2). Hand/pile/draft already released by Engine (E17).

## 6. Redaction invariants

HLD V1–V7 stand, refined below; each new rule has a test in 11.7.

| # | Rule | Refines |
|---|---|---|
| **PJ1** | `project`, `makeProjector`, `viewersOf`, `fanOut`, `toRoundDoc` pure/deterministic; equal inputs give byte-equal JSON. | V1 |
| **PJ2** | **Closed allowlist, fail closed.** Views built field by field, parsed with strict schema (`z.strictObject`) before write/return; unknown/missing key or size > cap (PJ14) throws, aborting transaction. Parse, envelope checks (`enabled` iff `view`, `gameId`, `viewsRev`, `doc.version == view.version`, no draft keys) and cap live in `fanOut` (`assertViewDoc`), the only write path; Store `ViewDocSchema.parse` redundant. `EngineInvariantError` has zod paths/codes/numbers only. `fanOut` returns built object, not parse clone. `project()` unparsed; API wrapper parses response (LLD 5 API8). | V1 |
| **PJ3** | **Card exposure allowlist.** Viewer doc (view/draft) has a card id/text only if: own hand; own submission; current green card; `reveal` (JUDGING); `awards.podium` (id only); own draft text. Pools, other hands/drafts absent. | V2, V4 |
| **PJ4** | **No owner/card association.** Before `WinnerPicked`, pending `cardId` appears only at `view.round.reveal[*].submissionId` and `view.you.yourSubmission.cardId`; no object holds pending `cardId` with `playerId`. Projector never calls `submissionOwner`. | V3, E9 |
| **PJ5** | **Own-only data.** `hand`, `yourSubmission`, `draft`, `powerUsage`, `myVotes`, `writeTarget`, `roomCode` (outside host panel) come only from viewer's own player record. Tallies hidden before FINISHED/ENDED. **Write-ins indistinguishable (K-A):** `powerUsage` is only write-in/redraw trace, only in owner's doc; no other path (reveal, `yourSubmission`, `players[]`, `RoundDoc`) carries a write-in marker. | V2, V4, E8 |
| **PJ6** | **Reveal stability/non-correlation.** `reveal` equals `round.revealOrder` exactly, identical for all non-departed viewers in a state. `submittedBy`/`expected` sort by `joinOrder`, never submission time, so neither correlates with `revealOrder`. Surviving card order never changes across commands in a JUDGING round (E10). | V3, E10 |
| **PJ7** | **No identity/internal fields.** No `uid` (own/others), `hostId`, token, secret, seed, `episode`, `waitingSince`, `reminderDueAt`, `changedAtVersion`, `openedAt`, event data or `seat:` prefix. Host-ness only as `isHost` booleans. | V4 |
| **PJ8** | **Subset chain.** Spectator JSON is subset (same path/value) of every player view from same state, apart from `audience`; unseated-host view is subset of seated host's. | V5 |
| **PJ9** | **Minimal terminal/departed views.** `DepartedView` has no game state. FINISHED/ENDED views have `round: null`, `hand: []`. Host rule beats tombstone rule (3.2). | V7 |
| **PJ10** | **Versioning.** `view.version` is projected aggregate `version`; per doc `(version, viewsRev)` never decreases lexicographically (rebuild at same `version` raises `viewsRev`); `ViewDoc.version === view.version`; rejoin/reissue writes nothing. `draftSeq` increments by 1 per draft write. | V6 |
| **PJ11** | **Fan-out completeness.** After every committed command, every `ViewTarget` of `viewersOf(next)` has stored `view` = `project(next, viewer)` ignoring `version`/`generatedAt`; every docId in `viewersOf(prev)` not next holds a tombstone; no other doc changed. Skipping unchanged views never breaks this. | V6 |
| **PJ12** | **Atomic with state.** `fanOut` output written in the same transaction as aggregate, events and round docs (S2); no committed state lacks views. | S2 |
| **PJ13** | **History safety.** A `RoundDoc` is written once, only for resolved rounds, no votes/hands/drafts/write-in markers/other rounds' data, identical for every reader. | V7, S3, E8 |
| **PJ14** | **Size.** Test budget: each view doc ≤64 KiB serialized worst case (10 players, 80-code-point cards, 140-character pitches). Runtime hard cap 512 KiB (PJ2); Firestore limit 1 MiB. `VIEW_DOC_BUDGET_BYTES`/`VIEW_DOC_MAX_BYTES` in `@dc/contracts` (`limits.ts`); size = UTF-8 length of doc JSON (`utf8Length`), proxy close to Firestore's count. | tech-stack 5 |
| **PJ15** | **Canonical shape.** Fixed key order + ascending `Record` keys make `JSON.stringify` canonical; arrays ordered (`joinOrder`, `revealOrder`, round number). Order = strict contracts schema order recursively; live view puts `audience` first (shared base spread after tag; goldens pin; tombstone keeps `kind` before `audience`); `Record` keys ascend (JS guarantees integer-like `myVotes` keys). `privacy-test/keyorder.ts` walks zod definitions; suite checks every `fanOut` doc/`RoundDoc` (detector `keyOrder`). Not sorted-key stringify. Byte determinism is PJ1 (A5). | PJ1 |

V3/opaque ids: `submissionId = cardId` (LLD 1 3.1); card ids are random, uncorrelated with owners/join order, so showing them leaks nothing. Only holder, then JUDGING viewers, see a non-public id; a card returning to a hand is private again.

## 6.1 Example (JUDGING, a non-judge player; abridged)

```json
{ "kind": "live", "audience": "player", "gameId": "g1", "version": 57, "phase": "PLAYING", "paused": false,
  "round": { "number": 4, "judgeId": "p_k3m", "phase": "JUDGING",
             "green": { "id": "c_9x2", "text": "Sticky" }, "expected": ["p_a1b", "p_c2d"],
             "submittedBy": ["p_a1b", "p_c2d"],
             "reveal": [ { "submissionId": "c_q7w", "text": "Pizza", "pitch": null },
                         { "submissionId": "c_t4e", "text": "The DMV", "pitch": "ask anyone" } ] },
  "you": { "playerId": "p_a1b", "turn": "judge_wait", "hand": [ /* 7 cards, own */ ],
           "yourSubmission": { "cardId": "c_q7w", "text": "Pizza", "pitch": null }, "...": "..." }, "...": "..." }
```

## 7. Resolved history: `rounds/{n}` and `projectFeed`

### 7.1 What replaces `projectFeed(game, viewer, sinceRound)`

LLD 1 keeps id-only `RoundSummary` in aggregate and returns full `RoundRecord` in `Accepted.roundRecords` at `pickWinner`; texts/pitches exist nowhere else (`removeCard` deletes from registry). Feed = immutable `games/{id}/rounds/{n}` docs:

```ts
interface RoundDoc {                         // authoritative in contracts
  schema: 1;
  round: number; judgeId: PlayerId; winnerId: PlayerId; winnerCardId: CardId;
  green: { id: CardId; text: string | null };
  plays: { playerId: PlayerId; cardId: CardId; text: string | null; pitch: string | null }[];   // revealOrder (RoundRecord.playsDetail)
  absent: PlayerId[];                        // roster members who did not play
  resolvedAt: number;
  redacted: boolean;                         // true once moderation removal blanked a text (open question 3)
}
function toRoundDoc(rec: RoundRecord): RoundDoc;                                 // rename + null-fill, no viewer input
function projectFeed(records: readonly RoundRecord[], sinceRound?: number): RoundDoc[];   // round > sinceRound, ascending
```

`projectFeed` takes no viewer: one shape for all readers, safe to be world-readable. For tests, local tools, future non-Firestore adapters (`GET /feed?since=N`, HLD 5). `RoundRecord.plays` dropped (redundant with `playsDetail`). `toRoundDoc`: schema order, `pitch ?? null` (empty stays `""`), `redacted: false`, no parse (Store parses); `projectFeed` filters `round > sinceRound` (default 0), numeric sort, throws `EngineInvariantError` on duplicates. Queries order by `round`, not doc id (`"10"` before `"2"`).

### 7.2 Why a round doc is safe for any signed-in user (PJ13)

- Everything became public at result commit (gameplay.md "Result: ... everyone sees who played what"; HLD V3; E9); created only in resolving transaction.
- Has ids/texts/pitches; no write-in marker (K-A), no names (in view `players[]`), no hands/drafts/authorship (gone after E8).
- Spectators/players see same history (V5, V7), so signed-in readability adds no exposure beyond both audiences (subject to open question 2: spectators may be disabled).

### 7.3 What must not go in it

- **Votes.** Voting on resolved rounds later (LLD 1 8.8) would make a tally mutable, violating S3; tallies only in `awards`.
- **Pitch text: in.** Part of what was played ("a short written justification ... with their card"); feed shows "every card played and who played it"; moderated at write time (M1). Shown with card to judge/players during judging (5.1); style may hint at author — inherent to variant (open question 10).
- Anything keyed to a viewer (`myVotes`, own hand then).
- **Write-in markers.** Neither `plays[]` nor any field marks write-in (K-A; `RoundRecord` carries none). Accepted residual: unfamiliar text may reveal it.

## 8. Fan-out and the store boundary

### 8.1 Algorithm

```ts
interface ViewWrite {
  docId: string; doc: Omit<ViewDoc, "draft" | "draftSeq">;   // view region fully populated; type cannot carry draft region (8.4)
  clearDraft?: true;                           // doc stopped being a player's (left, removed, gone, host left seat): Store also sets draft = null
}
function fanOut(prev: Game | null, next: Game, o: { now: number; storedRev: number }): ViewWrite[] {
  const skip = o.storedRev === PROJECTOR_REV;          // skip only if stored docs already carry this rev
  const pn = makeProjector(next), pp = prev && makeProjector(prev);
  const before = new Map(prev ? viewersOf(prev).map(t => [t.docId, t]) : []);
  const out: ViewWrite[] = [];
  for (const t of viewersOf(next)) {
    const v1 = pn(t.viewer);
    const b = before.get(t.docId);
    if (skip && b && pp && sameContent(pp(b.viewer), v1)) continue;   // ignores only top-level `version`, compares `enabled`
    out.push(write(t, v1, next, o.now));
  }
  for (const [docId, b] of before) if (!nextIds.has(docId)) out.push(tombstone(docId, b, "gone"));
  return out;
}
```

- Set from **states**, never events (PJ11): an event table can disagree with `project`; a missed viewer is a stale bug. Events not an input.
- `prev`/`next` in memory (PJ1; no extra reads). `prev === null` (createGame) writes all targets; `fanOut(null, g)` = `fanOut(g, g, {storedRev: 0})`; `deleteGame` writes nothing (LLD 1 7.3).
- **Order/envelope:** `viewersOf(next)` targets then `viewersOf(prev)` tombstones. Doc `{schema, viewsRev, gameId, enabled, version: next.version, generatedAt: now, view}` in key order (PJ15). Disabled spectator doc `enabled: false, view: null` at game version, skipped when unchanged (4.1). `sameContent` compares `enabled` + view minus top-level `version` (not `generatedAt`/doc version). Tombstone = departed view `gone`, `version = next.version`; later leave/removal is `departed` target; host leaving seat no tombstone (PJ9). `clearDraft` iff previous viewer `player` and next not (never rebuild/first write/join; no `draftSeq` bump). Duplicate docIds throw `EngineInvariantError`. Rejoin/reissue equal state, zero writes (PJ10). Each doc passes `assertViewDoc` (PJ2, PJ14).
- `aggregateChanged: false` (draft-only `saveDraft`, no-op `markReminded`) skips `fanOut` when `store.viewsRev === PROJECTOR_REV`; Store writes only draft region (8.4). If differs (behind deploy, ahead rollback; 8.2), Store calls `fanOut(game, game, {now, storedRev: store.viewsRev})` (no skip), writes views at same `version` with new `viewsRev`, sets `store.viewsRev`. Rebuild independent of `aggregateChanged`; no-op `markReminded` zero-write (LLD 3 5.6; next user command/`rebuildViews` refreshes).

### 8.2 Skip-unchanged: worth it, with a guard

On by default: one `JSON.stringify` compare (<20 KiB) avoids snapshots/renders/billed reads.

| Command | Views that change | Typical writes saved of ~11 |
|---|---|---|
| `markReminded` (hourly, per waiting game) | none | all 11 |
| `castVote` | voter's own `myVotes` (and all at game end) | ~10. Command not built (M8). |
| `confirmSubmission`, `finishWriting`, `saveDraft` with count change, `closeSubmissions`, `pickWinner`, membership | essentially all | none |
| `updateSettings` | all (settings public) | none |

Hazard: stale stored doc after projector deploy. Guards:

- Aggregate carries `store.viewsRev` (LLD 3 2.2; not in `Game`). **Store contract (K-F):** on every user command (with/without aggregate change) and aggregate-changing system commands (no-op `markReminded` writes nothing), if `store.viewsRev !== PROJECTOR_REV` (behind deploy; ahead rollback rebuilds safely), Store runs `fanOut` with `storedRev = store.viewsRev` and sets `store.viewsRev = PROJECTOR_REV` in the same transaction: first command after deploy (even draft-only `saveDraft`) rewrites every doc once. Written `ViewDoc` has `viewsRev = PROJECTOR_REV`; `PROJECTOR_REV` only increases (rollback ships higher constant so clients don't discard docs).
- Any golden corpus change (11.5) bumps `PROJECTOR_REV`. `rev.test.ts` fingerprints 43 view goldens + 7 envelope cells (`envelope-cells.ts`: player, unseated host, enabled/disabled spectator, departed, `gone`, draft region; sha256 sorted-key JSON per `(cell name, value)`), compares `rev-pins.json` (one pin/rev); fails on changed corpus without bump, bump without pin, gap, or rev below newest. Changing golden: bump rev, add next pin, keep old pins. Limits: uncovered view change undetected; current pin editable in place (review only); `RoundDoc` outside fingerprint; stored `gone` tombstone not rebuildable by deploy.
- **Revisions.** `PROJECTOR_REV` = 7; pins 1–7. Rev 2 `settings.pack` (missing → `family`), 3 `you.turn: "judge_wait"`, 4 `players[].departure`, 5 live `pause`, 6 `players[].progress`, 7 `players[].talk`. Older docs lack newer keys until first command rewrites (K-F); web loose schema reads null meanwhile.
- **Newer-field privacy.** `progress`: same condition as `cardsLeft` (`writing` + `writeTarget`), numbers only; RD8 (drafts every seat; all docs via `drafts` + direct scan); M-draft-progress killed by `drafts` alone. `talk`: only in WRITING/PLAYING, seated, set; RD9 (same all live audiences, null departed/outside); `noninterference.test.ts` pins public live data (moves all live views, never departed; N1–N6 ignore); strict schemas reject on tombstone/`RoundDoc`; M-talk killed by `othersData` alone. `INTERNAL_KEYS`/`OWN_KEYS` omit both.
- Skip decided by `storedRev` only (`0` disables); skipped only when `storedRev === PROJECTOR_REV`. Tested `fanout.test.ts` (equal skips version-only; `0`/`PROJECTOR_REV ± 1` write all) and `store-sim.ts` (`commit` passes `store.viewsRev`).

### 8.3 Size budget

Worst case 10 players: ~8 KiB reveal (9 cards + 140-char pitches, ~220 chars/card pair, ≤4 UTF-8 bytes/char), 3 KiB hand, 2 KiB `players` (ten seated; departed ~100 bytes), `myVotes` ~40 bytes/voted round (500 rounds = 20 KiB), `awards` <1 KiB. Typical 3–10 KiB; budget 64 KiB (PJ14); draft region ≤10 red + 8 green + `SHARE_CAP` (10) shared texts of 80 code points, included in the worst-case draft of `privacy-test/size.test.ts` (S2). `privacy-test/maximal.ts`: 10-player JUDGING (9 reveal cards of 80 four-byte code points, 140-code-point pitches, 24-code-point names, 7-card hands) + FINISHED host with 1500 votes; every doc + worst-case draft (shared cards included) ≤64 KiB (`fanout-golden.test.ts`/`size.test.ts`). 512 KiB cap tested at exactly 512 KiB (pass), one byte over (throw), inflated projector via `fanOut`.

### 8.4 `version`, drafts and staleness

- V6 = `view.version` + `ViewDoc.viewsRev` (PJ10, K-F). Client keeps highest view per doc ordered lexicographically by `(version, viewsRev)`, applying snapshot only if pair ≥ held. Equal = identical; lower = older (including older-projector at same `version`), discarded for rebuilt one. Command response carries only `version`, applied if ≥ held; a stale same-version snapshot arriving after it is followed by the rebuilt snapshot from the same transaction, so doc converges.
- Skip-unchanged can lag doc `version` behind aggregate: it is the version when that viewer's content last changed, not latest commit. Safe both ways: response at v10 identical to stored v8 makes later v8 snapshot harmless (ignored, equal); real change has higher version. Client never infers "behind" from `view.version < aggregate version` on own doc; its command response `version` is freshness signal.
- **Draft region.** Draft save changes only `draft`/`draftSeq`, never bumps aggregate (LLD 1 4.1). Store keeps `seq` in draft doc (read in transaction), increments per save, writes `draftSeq`; clients order draft by `draftSeq`, view by `(version, viewsRev)`.
- **Disjoint writes.** `set(..., {mergeFields: [...]})`: fan-out `["schema","viewsRev","gameId","enabled","version","generatedAt","view"]` (draft fields untouched; another player's `finishWriting` can't wipe your draft); draft save `["draftSeq","draft"]`; `finishWriting` both (`clearDraft`). Top-level replacement removes old keys inside `view`. LLD 3 owns code; this LLD owns split. `VIEW_REGION_FIELDS`/`DRAFT_REGION_FIELDS` exported from Engine; test proves disjoint and union = `ViewDocSchema` keys; `ViewWrite.doc` omits draft at compile time. `draftRegion(draft, seq)` returns `{draftSeq, draft}` with fresh copies of red, green and `shared` (an empty or absent `shared` is omitted). Draft saves merge the actor's region; `finishWriting` and eviction clear it to `null`.

### 8.5 Command response `view` (HLD 4.2)

`CommandResult.view` = `makeProjector(next)(viewerFor(next, actor.uid))`, same projector instance/code path as fan-out, computed once in transaction, not read back. Caller's own `GameView` (spectator gets spectator; departed gets tombstone), content-identical to fan-out doc or skip-left doc, carries new aggregate `version`. Draft-only `saveDraft`: no new aggregate version; returns unchanged view + new `draftSeq`. Convenience only; doc is source of truth (discarding response still converges via listener). Rejection returns no view.

## 9. Replacement for the Change Feed

### 9.1 What the feed carries now (F1 revised)

tech-stack §2 already revises F1; restated as the Projector's contract.

| # | Guarantee |
|---|---|
| **F1'** | The feed is the read paths the Projector writes: viewer's `views/{uid}` (or `views/spectator`) and `rounds/{n}`. They carry only data redacted for that audience (PJ3–PJ9) or public by resolution (PJ13). No other channel carries game data; no SSE endpoint. |
| **F2'** (F2 holds) | Lossy/unordered delivery harmless: snapshots are complete documents, never deltas, so any one suffices; missed snapshots repaired by the next, ordered by `(version, viewsRev)` (PJ10). |
| **F3'** (F3 holds) | Correctness never depends on the listener; one-shot `getDoc` of the viewer's doc (server source) on open, focus or low-rate polling gives the same content. |
| **F4'** (F4 revised) | `views/{uid}` only if `request.auth.uid == uid`; `views/spectator` to any signed-in user while `enabled == true`; `rounds/*` to any signed-in user. Spectator access is capability-by-game-id, not membership; HLD F4 is relaxed (open question 2). |
| **F5'** (new) | Views and round docs change only inside the command transaction (PJ12), so a listener never sees a view its own state has not committed. |
| **F6'** (new) | Cross-document consistency is eventual: a client with `resolved = n` but not yet `rounds/n` shows a loading state, never guesses. |

### 9.2 Superseded HLD text

Supersedes these HLD passages for Firebase (HLD remains fallback if Firestore is left, tech-stack §2):

- HLD §2 diagram: dashed `SSE: version hints` edge, `BUS --> CF` edge, legend "Dashed = hint-only channel carrying no game data".
- HLD §3.1 C2 → "listens to its view doc and the rounds collection".
- HLD §3.6 `projectFeed(game, viewer, sinceRound?)` and `Viewer` `{kind: 'player'|'spectator', playerId?, isHost}` → 3.1/7.1; V1–V7 unchanged.
- HLD §3.7 in full: F1, F4 ("valid principal for that game"), `GET /games/{id}/events` (SSE).
- HLD §5 queries: `/view` → `views/{uid}` listener; `/feed?since=N` → `rounds` ordered by `round`; `/events`.
- HLD §5 "Representative `GameView`" → 4.2 (no `result`; top-level `waitingOn`; adds `you.turn`, `resolved`, `host`).
- HLD §6 flow step 3 and HLD §6 "Returning after two days" `GET /feed`.
- HLD §9 build-order step 3 ("Change Feed (SSE hints)"): not built; listeners arrive with step 2.
- tech-stack §5 comment "`views/{uid}` projected `GameView` for one player" (now `ViewDoc` with two regions) and rounds rules sentence (open question 2); tech-stack §2 F1 stays correct.

## 10. Determinism and performance

- **Determinism (PJ1, PJ15).** No `Date`, `Math.random`, `Intl` locale-sensitive sorts or `Object.keys` order dependence. Sorting uses numeric `joinOrder`/`round`, never `localeCompare`. Two runs of a scenario give byte-identical docs; a test serializes every doc of a recorded game twice with different `Map` insertion orders and compares.
- **Cost.** `makeProjector(game)` builds shared part (`players`, public `round`, `settings`, `awards`) once; each viewer adds `you` + host panel (shallow assembly over frozen sub-objects, never mutated). Work per view O(players + hand + submissions); card registry accessed by id only. For 10 players: `viewersOf` ~11 targets, `fanOut` ~22 projections + 11 stringify-compares. Budget <5 ms in Node worst case (well below command latency: cold start 1–2 s, transaction tens of ms); CI checks loose 25 ms p95 over 200 runs (`bun test`).
- **Allocation.** Shared sub-objects reused within one `fanOut`; deep-frozen in tests so mutation fails loudly (X4).

## 11. Test strategy

Stack: `bun test`, fast-check, `FC_SEED` printed on failure (LLD 0 §6, LLD 1 §15, P11); CI `numRuns: 200`/property, nightly 2000. Tests in `privacy-test/`, reusing `@dc/engine/test-support/*` (`legalCommands`, `junkCommands`, `arbScenario`, `runScenario`, `scriptedRng`, `deepFreeze`).

### 11.1 Harness

`runScenario` gains `afterStep({before, after, drafts, accepted, step})`; the suite runs after every accepted/rejected command:

```ts
interface ProjectorUnderTest {                 // real module or leaky mutant
  project(g: Game, v: Viewer): GameView;
  viewersOf(g: Game): ViewTarget[];
}
function runAnonymitySuite(impl: ProjectorUnderTest, o: { numRuns: number; seed?: number }): void;   // throws on first violation
```

Scenarios: legal moves weighted to churn/progress, variants/spectators random, 3–10 players, `steps` ≤ 400; sentinels `R0007x`/`G0012q`/`S0003x` (shared card)/`NAME03`; real hand ids (`c_`+10). `runAnonymitySuite(impl, {numRuns, seed, detectors?, coverage?, weaken?})`; test impl adds draft maps/resolved state (ignored by real, E8) and `roundDocs` (M-resolve overrides). 24 detectors: `cards drafts ownership identity internals strictParse othersData writeInMarker` (oracle); `order time subset terminal size versioning stability determinism` (cross-viewer/step); `roundDocs keyOrder`; `N1`–`N6`. Traces: `progressDriver`/churned `membershipDriver`, ~1/9 junk commands, `inject.ts` (sentinels + LLD 1 §3 shapes; not fed back except H4 tests), ending with game. Privacy gate (`bun run test:privacy`, also `bun run test`): real projector, 40 fixed-seed (30 misses `FINISHED/unseatedHost`), H3 coverage: all `cells.ts` (phase, audience); reveal order ≠ submission order; submission time ≠ `joinOrder`; eviction; `passJudging`/`removeCard` in JUDGING; spectators/pitch toggle; paused; FINISHED votes; injected write-ins/redraws/votes; shared drafts (`sharedDrafts` counter; `saveDraft` shared lists through the legal enumerator and sentinel driver); 3 and 9/10 players; N1–N6. `FC_SEED` arm optional (`FC_NUM_RUNS` overrides 40; nightly 2000; M9 9.5 release); cached scenarios deep-frozen; weakened generator fails (`weaken`).

### 11.2 The forbidden-values oracle

For each `t` in `viewersOf(after)`, build stored doc (`view` + own `draft`) JSON; oracle is independent, from gameplay.md:

| Class | Forbidden values for viewer `t` | Check |
|---|---|---|
| Cards | every `cards` registry id/text **except** `allowed(t)` = own hand, own submission, current green card, reveal list (JUDGING), podium card ids (id only), own draft texts (red, green and shared) | `json.includes(x)` fails step (PJ3) |
| Drafts | every draft text of every other player (red, green and shared), including finished | substring |
| Pending ownership | pending `cardId`s only at whitelisted paths (PJ4); no object holds pending `cardId` + `playerId` | path whitelist + co-occurrence walk |
| Identity | every `players[].uid`, `hostId`, strings with `seat:`/`#k=`/`token`/`secret`; `roomCode` for audiences without it | substring (PJ7) |
| Internals | keys `uid`, `hostId`, `seed`, `episode`, `waitingSince`, `reminderDueAt`, `changedAtVersion`, `openedAt`, `submissions`, `revealOrder`, `pools`, `cards`, `scorePile` anywhere | key walk (also strict schema) |
| Unknown shape | key not in strict schema | `GameViewSchema.parse` (PJ2) |
| Others' data | `powerUsage`, `myVotes`, `hand`, `writeTarget`, `draft` of any other player | structural: keys only under `you`, only `t`'s player values |
| Write-in markers (K-A) | key/value marking write-in: `variant`, `writeIn`, `isWriteIn`, `writtenIn` anywhere except `settings.variants.writeIn`, `t`'s own `you.powerUsage.writeIn`; same on every `RoundDoc` | key walk + path whitelist (PJ5, PJ13) |

Cross-viewer per step: PJ6 (`reveal` = `revealOrder` projection for non-departed), PJ8 (spectator subset of every player and unseated host), PJ9 (minimal tombstones), PJ10 (`(version, viewsRev)` non-decreasing; draft-only keeps version, `draftSeq` +1), PJ14 (size). Cross-step: surviving reveal order unchanged in JUDGING (E10). Write-in indistinguishability (K-A, LLD 1 E8): other viewer `u` JSON and every `RoundDoc` unchanged when non-`u` write-in becomes a hand card with same id/text (non-interference (6)).

`oracle.ts` (`@dc/contracts` + Engine types only, O4): `allowedFor` (O1), `forbiddenFor`, `checkDoc`/`checkRoundDoc` (optional `detectors`, O5); the viewer's own draft region is checked against the stored draft shape (red, green, `shared` only when non-empty) and shared card texts count as draft texts of their owner. Beyond table: own vote ids (`myVotes`) allowed id-only (text forbidden); `myVotes.<round>` third pending-id path (own votes only); identity also forbids `roomCode` for non-host spectator/departed; `RoundDoc` scanned no-whitelist for other rounds/zones, pitches, drafts, votes/uids, internal/own/marker keys; values visible in one role never forbidden in another (control `oracle.test.ts`). Prefix-safe scans (`onlyInsideAllowed`); residual: hidden text strictly prefixing allowed value unflagged alone (non-interference/mutation cover). Unknown shape: `ViewDocSchema.safeParse` injected + sample; every `fanOut` write via `assertViewDoc` (A4). PJ8 chain spectator subset of seated viewers + unseated host (no comparable unseated-host-in-seated-host state; host panel oracle-checked). PJ10 `draftSeq` not asserted (Store owns counter; M3).

### 11.3 Non-interference test (the strong form)

Oracles prove secrets absent; this proves view depends only on what `t` may know. Apply all (none observable by `t`), assert `JSON.stringify(project(game, t.viewer)) === JSON.stringify(project(game', t.viewer))`:

1. Re-mint ids/re-draw texts of cards outside `allowed(t)` consistently.
2. Swap two non-`t` pending submissions separately: cards (id, pitch, write-in marker), owners, positions. Position-ordered owner swap doesn't move cards (reveal-in-submission-order survives); card swap doesn't move players (submittedBy-in-time-order survives).
3. Replace others' draft texts (red, green and shared), others' `uid`s (not `t`'s/host's — `isHost` visible), flip their `powerUsage`, reverse five pools.
4. Change `createdAt`, `openedAt`, `waitingSince`, `reminderDueAt`, `episode`, `episodeGen`, `changedAtVersion`, `totalJoins`; never `hostId` (drives `isHost`).
5. Other players'/spectators' votes: before FINISHED/ENDED nothing moves (tallies hidden); after, tallies public (`awards`), voters hidden — re-label others, nothing moves; never touch `t`'s `myVotes`.
6. Toggle non-`t` pending/resolved write-in to/from hand-card submission (same id/text; clear owner `powerUsage.writeIn`), also on `RoundDoc`s (K-A).

Failures print minimal moving transform; proves E9 for judge. `noninterference.ts`: N1, N2a–c, N3–N6; N8 reports first transform + JSON path; N7 `SENSITIVITY` (own hand text, green text, reveal order, own `powerUsage` each move view). Samples judge, shared spectator, rotating viewer; N6 kills M-writein without injection.

### 11.4 Canary and mutation strategy

Leaky-projector canaries (`privacy-test/mutants.ts`):

| Mutant | Leak | Must be caught by |
|---|---|---|
| M-hands | other players' `hand` in `players[]` | cards oracle, internals walk |
| M-owner | `owner: playerId` on each `reveal` entry | co-occurrence walk, strict schema |
| M-order | `reveal` in submission order | PJ6 / E10 |
| M-time | `submittedBy` in submission-time order | PJ6, non-interference (2) |
| M-power | `powerUsage` for all players | others' data, non-interference (3) |
| M-writein | `writeIn: true` on matching `reveal` entry and `RoundDoc` play | write-in marker walk, strict schema, non-interference (6) |
| M-draft | others' draft texts in `players[].cardsLeft` | drafts oracle |
| M-draft-progress | others' draft texts in `players[].progress` | drafts oracle |
| M-talk | talk on departed seat in every live view (`players[].talk` must be null) | others' data (oracle) |
| M-uid | `uid`/`hostId` in `players[]` | identity oracle |
| M-spec | `you` block in spectator view | PJ8 subset, strict schema |
| M-deck | `pools` counts + top card id | cards oracle |
| M-resolve | owners in `reveal` in `RoundDoc` before `WinnerPicked` | PJ13 store simulation |
| M-votes | aggregate vote list + voter strings in FINISHED/ENDED | internals, identity, non-interference (5), each alone |
| M-keyorder | keys reversed in every object (shape-valid) | PJ15 key-order only |
| M-shape | `reveal` ordered by owner's `joinOrder` (shape-valid) | PJ6 and non-interference (2), each alone |
| M-pack | hidden card text as player `name` | cards oracle |

CI runs each mutant under `toThrow` (fixed seed; survivor fails build). Optional nightly Stryker; handwritten mutants are R1 gate. 17 mutants; M-keyorder/M-shape shape-valid (other eleven add keys; M-votes adds vote list/voter strings), so `strictParse` alone kills them; four shape-valid survive `strictParse` alone. K1 = one detector enabled, violation carries its name; K2 = default kills; K3 = real projector survives (`anonymity.test.ts`). Kill matrix: M-hands cards/internals/othersData; M-owner ownership; M-order order/N2; M-time time/N2; M-power othersData/N3; M-writein writeInMarker/N6; M-draft drafts; M-draft-progress drafts; M-talk othersData; M-pack cards; M-uid identity; M-spec subset; M-deck cards; M-resolve roundDocs; M-keyorder keyOrder only; M-shape order/N2; M-votes internals/identity/N5. N6 also gates round-doc write path (`roundDocs || keyOrder || N6 || oracle detector`).

### 11.5 Snapshot (golden) tests

43 golden JSONs (`cells.ts`, per `(state, viewer)`) via Bun `toMatchSnapshot` under `privacy-test/__snapshots__/`, hand-reviewed vs 5.1–5.3. `CI=1` refuses missing snapshot; `GD2` checks (phase, audience) coverage and empty non-applicable cells. Goldens don't pin key order (`keyOrder` does). Draft-region, 10-player size fixture, `ViewDoc` envelope cells (player, unseated host, enabled/disabled spectator, departed, `gone`+`clearDraft`), `draftRegion` in `fanout-golden.test.ts`; `RoundDoc` golden in `feed.test.ts`. View goldens + envelope cells fingerprinted by 8.2's pin test (changes need rev bump). Fixtures `makeGame`/`roundGame`/`park`; a property projects real `decide` output for parse validity.

**Committed fixtures.** `packages/contracts/fixtures/views/{state}__{viewer}.json`: 43 `ViewDoc`s (`/`→`__`), view region in `VIEW_REGION_FIELDS` order (`schema`, `viewsRev`=`PROJECTOR_REV`, `gameId`, `enabled`, `version`, `generatedAt`=`FIXED_NOW`, `view`; no draft). `fixture-views.test.ts`: all 43 deep-equal a `fanOut` write — 42 from `fanOut(null, game, {now: FIXED_NOW, storedRev: 0})`, `departed/gone` via LOBBY leave transition (byte-identical tombstone; null-prev write there is seated player's live view since gone isn't a target). Test-side `fixture-views.ts`/`export-views.ts`; `bun run fixtures:views` is deterministic, prunes only unknown fixture-shaped `.json`, strict-parses `ViewDocSchema`; `contracts/test/views-fixtures.test.ts` reads `ViewDocLooseSchema`; CI `verify` runs before `git diff --exit-code`; export isn't a corpus change. Also asserts 40 live cells carry `settings.pack`/`players[].talk` (one non-null: `submitting()` `pid(2)` `"Nice"`; six `submitting/*` + envelope player), departed none; `golden.test.ts` likewise; `golden-loose.test.ts` strict+loose.

### 11.6 Type-level guards

```ts

type Assignable<A, B> = [A] extends [B] ? true : false;
type Expect<T extends true> = T;  type Not<T extends boolean> = T extends true ? false : true;
type _g = Expect<Not<Assignable<Game, GameView>>>;
type _p = Expect<Not<Assignable<Player, PlayerPublic>>>;
type _r = Expect<Not<Assignable<Round, RoundPublic>>>;
type _s = Expect<Not<Assignable<Submission, RevealCard>>>;
type Secret = "scorePile" | "pools" | "cards" | "drafts" | "submissions" | "revealOrder" | "hostId" | "uid" | "seed" | "episode";
type _k = Expect<Equal<Extract<DeepKeys<GameView>, Secret>, never>>;
type _e = Expect<Equal<GameView["audience"], "spectator" | "host" | "player" | "departed">>;
type _d = Expect<Equal<LiveViewBase["phase"], Game["phase"]>>;
```

`types.test-d.ts` (`types-support.ts`), compiled by `bun run typecheck` (`tsconfig.test.json`): TY1 raw `Game`/`Player`/`Round`/`Submission` not assignable to view shapes; TY2 `DeepKeys` of `GameView`/`ViewDoc`/`RoundDoc` contain no secret names; TY3 enum equality; TY4 every guard repeated under `@ts-expect-error` over a leaky type. A8 (`anonymity.test.ts`): raw game JSON fails `GameViewSchema` for every fixture/state; view types in `contracts` can't import `Game`; Store write helper accepts only `ViewDoc`; `project` sole producer; PJ2 strict parse backstop; separate test feeds raw game JSON through `GameViewSchema.strict()` expecting failure.

### 11.7 Invariant-to-test matrix

| Invariant | Tests |
|---|---|
| PJ1, PJ15 | Scenario replay byte-identical/step; deepFreeze; key order = schema order. `determinism` detector (replay every 8th run, frozen copy every 3rd, identical digest, A5); `keyorder.ts`/`keyOrder` all `fanOut` docs + `RoundDoc`s; M-keyorder |
| PJ2 | Strict parse all docs; hard-cap fixture; `fanout.test.ts` P2a–c; oracle strict parse (injected + sample); `fanOut` parses every write; M-owner, M-spec |
| PJ3 | Cards oracle; N1; M-hands, M-deck, M-draft; `cards`, `drafts`; shared card texts examined as other players' draft texts (oracle `drafts`, RD8, planted shared leak) |
| PJ4 | Path whitelist + co-occurrence walk; N2; `ownership`, N2a–c, M-owner |
| PJ5 | Others'-data, marker walk, N3/N5/N6, M-power/M-writein; tallies absent until FINISHED (`redaction.test.ts`); N3 replaces others' shared cards while keeping `t`'s own; own draft region only (`othersData`). **Partial:** proven for injector-modeled write-in/redraw/vote states; real-command proof deferred M8 8.2–8.4 (`writeIn`, `redraw`, `castVote`) |
| PJ6 | Reveal/`revealOrder` equality, `submittedBy` ordering, stability through `passJudging`/eviction; `order`/`time`/`stability`, N2a–c; M-order/M-time/M-shape |
| PJ7 | Identity oracle + key walk; `identity`/`internals`, N3/N4, M-uid |
| PJ8 | Subset checks spectator-in-player/unseated-host; `subset` (unseated-host-in-seated-host no comparable state); M-spec |
| PJ9 | Tombstone minimality, host-vs-tombstone golden, FINISHED empty hand; `terminal` |
| PJ10 | Version monotonic, draft-only steps, rejoin/reissue zero writes; `versioning`; `draftSeq` +1 proved in Functions emulator (`drafts.test.ts` 30 saves +1; `merge.test.ts` one write/doc, leave at 7 stored at 8; `SimStore.apply` throws on decrease); Q2 deploy cases |
| PJ11 | **Store simulation** (Q1 owns full-rewrite comparison; suite uses `fanOut` for PJ10/PJ15 only): `Map<docId, ViewDoc>` driven by `fanOut` at rev `PROJECTOR_REV` (skip) and `0` (rewrite), equals full rewrite per step; simulated deploy (`viewsRev` behind), draft-only first command: all rewritten same version, higher `viewsRev`; `store-sim.ts` over straight/churned traces, skip on/off, unwritten docs byte-unchanged, tombstones = vanished ids; Q3 flags stale old-doc store (hand-built); vote cases hand-built until `castVote` (M8) |
| PJ12 | LLD 3 transaction test; here `fanOut` pure, returns every write |
| PJ13 | `RoundDoc` from `roundRecords` only, no votes/hands/other rounds, identical to all readers, equals `toRoundDoc`; `feed.test.ts` T3; `SimRounds` (once, resolved only), `roundDocs` + oracle `checkRoundDoc`, N6 on real `pickWinner` over write-in state (partial write-ins: M8 8.2–8.4); `removeCard` redaction against real Store (`remove-card.test.ts`) + planner P5 (91 rounds within `MAX_WRITES`) |
| PJ14 | Maximal fixture; `size`; `size.test.ts` S1 `utf8Length`=`TextEncoder`, S2 budget, S3 512 KiB cap +1 throws |
| V5, V7 | PJ8 and no `round` for ENDED/FINISHED; history only via `resolved` + round docs |

### 11.8 Companion rules tests (by reference)

LLD 3 owns `rules-test`, covering: another player's `views/{uid}` denied; `views/spectator` denied when `enabled == false`, allowed when true; departed tombstone readable only by that uid; `rounds/*` read allowed, write denied; aggregate and drafts denied. Projector + rules suites together are the V2–V5 guarantee: former proves what is in each doc, latter who can open it (LLD 0 P10).

## Open questions / conflicts

1. **Signature changes vs HLD/LLD 1.** HLD 3.6 has `projectFeed(game, viewer, sinceRound?)` + narrower `Viewer`; LLD 1 says Projector reads round text from `RoundRecord` docs. Here `projectFeed(records, sinceRound?)` is viewer-independent, `Viewer` gains `departed`, `result?` becomes `resolved` + round docs (4.2). LLD 1 export adds `makeProjector`, `viewerFor`, `viewersOf`, `fanOut`, `toRoundDoc`.
2. **World-readable rounds vs optional spectators.** tech-stack 5 says rounds readable by any signed-in user (V5/V7), but `settings.spectators.enabled` can be false; anyone with game id then reads resolved history while spectator doc is closed. Options: accept (id unguessable; recommended v1) or rounds rule `get()`s caller's view doc/spectator doc `enabled`. LLD 3 decides. F4's "valid principal for that game" also fails for spectators (9.1).
3. **`removeCard` vs append-only round docs (S3, E5). Resolved (#33).** LLD 3 6.3 adopted exception; no Engine change (`roundsContaining` from `prev.history`). Proved by `remove-card.test.ts` + planner P5; written `RoundDoc` rewritten in `removeCard` transaction with `text: null`, `redacted: true`.
4. **Host `removeCard` reach.** Host sees no pool/hand cards (V2, E8), so only shown cards removable: current green, `reveal`, played cards (by `cardId` from round docs), not deck cards. Recommend accepting/stating in gameplay.md; host-visible pool listing would reveal upcoming hands, breaking V2 for host-as-player.
5. **Spectator votes.** Shared spectator doc can't carry own `myVotes`; client keeps them locally (repeat vote replaces, LLD 1 8.8). Chosen over per-spectator docs (fan-out growth).
6. **Own drafts in own view doc.** Draft must return on new device (HLD C2), but tech-stack 5 hides drafts doc from clients. Stored in second region with `draftSeq` (8.4) via `mergeFields`. LLD 3 keeps `seq` in draft doc + disjoint writes; a `getDraft` callable would remove region/`draftSeq` with no other effect.
7. **Skip-unchanged needs `viewsRev` on aggregate** (8.2). Resolved by LLD 3: `store.viewsRev`; envelope also carries `viewsRev` (K-F); rebuild regardless of `aggregateChanged`.
8. **Eviction/`passJudging` reveal owner.** Leave/removal in JUDGING or passing judging to submitter (E17, LLD 1 8.3) drops their card from `reveal` + them from `submittedBy` in same view; earlier observers infer owner. Follows E17 ("card goes back to their hand"); only withdrawn card (can't win); accepted (HLD V3). Shrinks `submittedBy` via `Round.played` (Engine-pruned); pinned by `privacy-test/oq20.test.ts`. `removeCard` not a signal (LLD 1 OQ 20, resolved): `submittedBy`/`expected` unchanged, only reveal shrinks. Accepted residual: author later leaves/removed/`reassignJudge` → `submittedBy` shrinks without reveal, identifying author (pinned `oq20.test.ts`). `players[].departure.withdrawn` true for any leaver who played the round, restating shrink without widening.
9. **Unbounded player records.** Departed stay in `players[]` (names) with tombstones; joins unbounded (only seated ≤10). Recommend LLD 3/5 cap joins/game (~50).
10. **Pitch hints at authorship. Resolved (#151, owner ruling).** Pitches show with cards during judging before result; inherent to variant. Risk accepted with variant default on; Hand hint "Don't say whose card it is"; moderation unchanged.
11. **LLD 1 observations.** (a) `RoundRecord` duplicates `plays`/`playsDetail`; `RoundDoc` keeps `playsDetail`. (b) `revealList(g)` returns `{submissionId, text}`; need `pitch` + `ownSubmission(g, playerId)`. (c) `RoundDoc` has no names; only `Player.name` (keep departed in `players[]`, open question 9). (d) `Roles.spectator` includes departed while view uses `departed`; align wording. (e) `effectiveTarget(g)` uses `seated.length` before `startGame` (lobby preview changes as joins); frozen after (`targetFrozen`).
12. **Names in immutable doc.** Round docs hold `playerId`s, not names; a very late reader without `players[]` can't render names. Accepted: names change only via leave/rejoin with new id; `players[]` keeps departed.
13. **Host seat sharing / email change.** One `views/{hostId}` serves seat + host panel; future "host transfer" (deferred, I5) changes `viewersOf` + 3.2 host rule together.

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 1 Engine | Exports `project`, `makeProjector`, `viewerFor`, `viewersOf`, `fanOut`, `toRoundDoc`, `projectFeed`, `PROJECTOR_REV` from `packages/engine/src/project`; lint rules on `project/`; test hooks (`runScenario` `afterStep`, `privacy-test/mutants.ts`) | `Game`, `RoundRecord`, `Draft`, `actorRole`, `Roles`, LLD 1 §14 selectors; adds `pitch` in `revealList`, `ownSubmission`; `Accepted.roundRecords` at `pickWinner`; E8/E9 hold; reuses `legalCommands`, `runScenario`, `scriptedRng`; tolerates missing card text for `history`/`RoundRecord` ids after `removeCard` |
| 1 Engine, OQ 20 (#28) | `submittedBy` from `Round.played` in JUDGING; `expected` unchanged; null `judgeId` and paused JUDGING with `reveal: []` project as-is | `Round.played` (LLD 1 3): set by `closeRound`, pruned by eviction/`reassignJudge`, never `removeCard`; `resolveRound` takes `absent` from it; no 8.6 change |
| 3 Store | `fanOut(prev, next, {now, storedRev})` → all `ViewWrite`s (tombstones, `clearDraft`); `draftRegion`; `ViewDoc`/`RoundDoc`; `VIEW_REGION_FIELDS`/`DRAFT_REGION_FIELDS` (8.4); `PROJECTOR_REV`; `fanOut` already strict-parses/size-caps (PJ2, PJ14), so Store `ViewDocSchema.parse` is redundant | One transaction: views, round docs from `roundRecords`, state, events; pass `storedRev = store.viewsRev`, update it; maintain `seq`/`draftSeq`, write draft on `saveDraft`; skip `fanOut` when `aggregateChanged` false unless `store.viewsRev !== PROJECTOR_REV` (rebuild, K-F); `viewsRev` in each doc; rules per 11.8 + open question 2; delete `views/`/`rounds/` on `deleteGame`; `removeCard` redaction |
| 4 Identity | `Viewer`/doc key: key = uid, stable across rejoin/reissue; host key = `hostId` | `seat:{gameId}:{playerId}` (LLD 1 `seatUid`); revoke on removal (tombstone covers ID-token window); anonymous spectator sign-in; `spectate` callable |
| 5 API/contracts | Normative content of `GameView`, `ViewDoc`, `RoundDoc`, `YouTurn`, `PublicSettings`; enums equal Engine's (11.6); size/nullability rules | `z.strictObject` schemas exporting `GameViewSchema`, `ViewDocSchema`, `RoundDocSchema`; `CommandResult.view` from `makeProjector(next)(viewerFor(...))`; `saveDraft` returns `draftSeq` |
| 6 Notifications | No runtime role; views carry no push data; `waitingOn` display only | id/generic payloads (N2); nothing reads view docs; `markReminded` no view writes under skip-unchanged |
| 7 Web | Listen own `views/{uid}` or `views/spectator` + `rounds` ordered by `round`; `you.turn`; ordering `(version, viewsRev)` view / `draftSeq` draft, apply if ≥; `resolved` handshake (F6'); `DepartedView` + spectator fallback | App Check before listeners (LLD 0 open question 4); local cache for round docs; render `reveal`/`submittedBy`/`awards` as given; spectator votes local (open question 5); never assume `view.version` equals latest aggregate version (8.4) |
