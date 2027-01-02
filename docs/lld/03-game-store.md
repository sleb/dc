# Deep Cuts: LLD 3, Game Store & Command Transaction (Firestore)

Status: Built: data model, rules, indexes, the command transaction, other write paths, the reminder query, outbox writes and event log (sections 1–11). Designed only: delivery of `notify` rows, the sweep and redrive (sections 6, 7, 8) (M7); `writeIn` and `castVote` writes (sections 9, 10) (M8); production backups (section 12) (M9).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1) and [02-view-projector.md](./02-view-projector.md) (LLD 2).

Specifies the Firestore data model, rules, indexes, `command` transaction, other Store write paths (`createGame`, join, `deleteGame` cascade), reminder query, outbox, event log, retention and tests. LLD 1's aggregate/`Accepted` and LLD 2's `ViewDoc`, `fanOut`, `viewsRev`, `draftSeq`, `RoundDoc` apply unchanged. HLD S1–S5 stand; Store invariants are **ST1 onward**. "Must" statements are testable. Code in `functions/src/store/` (Admin SDK, Node 22) imports `@dc/engine` and `@dc/contracts` and is the only code touching Firestore game data.

## 1. Scope and principles

- Store is the only writer of game data (Admin SDK, `fn-runtime`, LLD 0). Clients never write Firestore and read only documents in section 3.
- One command is one Firestore transaction: aggregate, drafts, rounds, events, outbox, ledger, views and room code commit together or not at all (S2, ST1).
- Store has no game rules or redaction logic; it calls `decide` and `fanOut` and writes what they return.
- `load`/`commit` cannot span a transaction, so the interface is `runCommand(input)` owning read, decide and write in one callback (5). `load(gameId)` is a read-only helper.
- Game times (`at`, `createdAt`, ...) are epoch-ms. Only TTL fields are `Timestamp`, always `expiresAt`.

## 2. Data model

### 2.1 Collection map

Extends tech-stack section 5; **new** marks additions.

| Path | Doc id | Written by | Client read | TTL |
|---|---|---|---|---|
| `games/{gameId}` | auto-id, 20 chars | `runCommand`, `createGame`, deletion | never | none |
| `games/{gameId}/drafts/{playerId}` | `playerId` (`p_`+8) | `runCommand` | never (own text returns in the view doc, LLD 2) | none; deleted on finish/evict |
| `games/{gameId}/rounds/{n}` | round number, decimal (`"7"`) | `runCommand` at `pickWinner`; redaction (6.3) | any signed-in user (decision, 3.2) | none |
| `games/{gameId}/views/{docId}` | viewer uid (`seat:{g}:{p}`, or `hostId`) or `spectator` | `runCommand` (fan-out, draft region) | `{uid}`: that uid only; `spectator`: signed-in if `enabled` | none |
| `games/{gameId}/saves/{uid}` **new** | viewer uid (`seat:{g}:{p}`, or host uid) | `saveCard`, `claimCards` (LLD 8) | `{uid}`: that uid only, seat uids with current `ep` (same check as views); no list | none; removed by `deleteGame` cascade |
| `games/{gameId}/events/{version}` | decimal version | `runCommand` | never | none (9) |
| `games/{gameId}/outbox/{rowId}` | `v{version}_{i}` | `runCommand` | never | `expiresAt`, 14 days |
| `games/{gameId}/idem/{hash}` | base64url SHA-256 of `actor \0 key` (for `join`, `key` is the `keyHash`, never the raw key, 6.2) | `runCommand` | never | `expiresAt`, 7 days |
| `games/{gameId}/seats/{playerId}` **new** | `playerId` | Identity (LLD 4), atomically with `join` via `extraWrites` | never | none |
| `games/{gameId}/notifLog/{eventId}_{uid}` **new** | per N1 | Notifications (LLD 6) | never | `expiresAt`, 30 days. Not built (M7). |
| `roomCodes/{code}` | 4 letters, uppercase | `createGame`; deleted at FINISHED/ENDED/delete | never | none |
| `joinIdem/{keyHash}` **new** | base64url `sha256(idempotencyKey)` of a join (K-C; same form `idemId` uses) | Identity's pure `extraWrites`, in the `join` transaction | never | `expiresAt`, 7 days |
| `deletions/{gameId}` **new** | `gameId` | `runCommand` (phase 0), deletion runner | never | `expiresAt` set when done, +7 days |
| `claims/{sha256(ticket)}` **new** | `sha256(ticket)` of the one-time claim ticket | claim callables (LLD 8) | never | `expiresAt`, 7 days |
| `hosts/{hostUid}` | Auth uid | Identity (LLD 4) | never | none |
| `hosts/{hostUid}/decks/{deckId}` | auto-id | Deck Library (functions) | that host only | none |
| `hosts/{hostUid}/deckMeta/count` | `count` | Deck Library (functions), `editDeck` `create`/`delete` | never | none |
| `hosts/{hostUid}/idem/{hash}` **new** | as above | `createGame`; cascade's `hostIdem` stage removes rows under that host whose `gameId` is the deleted game | never | `expiresAt`, 7 days |
| `pushSubs/{uid}_{gameId}` | per tech-stack | Notifications callable | never | none; pruned on 404/410. Writer not built (M7). |
| `rateLimits/{kind}_{key}` | per tech-stack section 7 | callables | never | `expiresAt`, 2 windows |

**TTL groups (single list; LLD 0 configures exactly these).** One policy per collection group on `expiresAt`: `idem` (covers `games/*/idem`, `hosts/*/idem`), `outbox`, `notifLog`, `rateLimits`, `deletions`, `joinIdem`, `claims`. Nothing else expires (ST11).

### 2.2 The aggregate document

`games/{gameId}` holds LLD 1's `Game` with every Engine field top-level, unchanged, plus one Store map:

```ts
interface GameDoc extends Game { store: StoreMeta }
interface StoreMeta {
  schema: 1;
  viewsRev: number;                          // PROJECTOR_REV of stored view docs (LLD 2 8.2)
  updatedAt: number;                         // ctx.now of last commit
  deleting: { at: number; by: Uid } | null;  // set by deleteGame; refuses later commands (ST9)
}
```

- `load` splits `store` off before `decide`; Store re-attaches fresh `store`. Engine stays ignorant of Firestore (X2: no `undefined`/`Map`/nested arrays; Admin keeps `ignoreUndefinedProperties: false`).
- Denormalized top-level fields all come from `Game`: `phase`, `paused`, `reminderDueAt`, `waitingOn`, `waitingSince`, `episode`, `episodeGen` (K-E), `hostId`, `roomCode`, `createdAt`, `version`; Store adds/writes none separately (ST12).
- Large fields are index-exempt (4). No stored game predates the Store; shape changes are migrations via `store.schema`, not per-field `??` fallbacks.

### 2.3 Other document shapes

```ts
interface DraftDoc { red: string[]; green: string[]; shared?: string[]; seq: number; updatedAt: number }   // shared omitted when empty; seq: draftSeq source
interface EventDoc { version: number; at: number; commandType: Command["type"]; events: DomainEvent[];   // events may be []
                     seed?: string; actorPlayerId?: PlayerId }   // both OMITTED for finishWriting, writeIn (E8); writeIn records commandType "confirmSubmission" (K-A)
interface OutboxRow {
  id: string; gameId: GameId; version: number; i: number;   // id `v{version}_{i}`; i = event index (0 for Reminder)
  topic: "notify" | "identity";
  event: DomainEvent | { t: "Reminder"; episode: string; episodeGen: number; dueAt: number; waitingOn: PlayerId[] };   // episodeGen (K-E)
  at: number;
  roster: { playerId: PlayerId; uid: Uid; status: PlayerStatus }[];   // POST seated
  judgeId: PlayerId | null; paused: boolean;
  round?: { number: number; phase: "SUBMITTING" | "JUDGING" };   // open round; absent in LOBBY, WRITING, FINISHED, ENDED
  waitingOn: PlayerId[];                                 // POST Game.waitingOn
  processedAt: number | null;                            // notify/Reminder: LLD 6; identity: LLD 4 only
  notifAttempts?: number; poisonedAt?: Timestamp; notifSkipped?: boolean;   // LLD 6 bookkeeping
  notifDoneAt?: Timestamp | null;                        // LLD 6 identity progress: null at creation; absent on others
  expiresAt: Timestamp;
}
interface IdemDoc { at: number; expiresAt: Timestamp; commandType: string; version: number; draftSeq?: number; meta?: Json /* <= 1 KiB */ }
interface CreateLedgerDoc extends IdemDoc { commandType: "createGame"; version: 1; gameId: GameId; roomCode: string }   // hosts/{hostUid}/idem/{hash}
interface RoomCodeDoc { gameId: GameId; createdAt: number }
interface JoinIdemDoc { gameId: GameId; playerId: PlayerId; uid: Uid; createdAt: number; expiresAt: Timestamp }   // expiresAt = createdAt + 7d (K-C)
interface DeletionJob { gameId: GameId; hostId: Uid; requestedAt: number; status: "running" | "done";
                        stagesDone: string[]; seatUids: Uid[]; heartbeatAt: number; attempts: number; expiresAt?: Timestamp }
interface RateLimitDoc { kind: string; windowStart: number; count: number; lockedUntil: number | null; expiresAt: Timestamp }
interface DeckDoc { name: string; cards: string[]; createdAt: number; updatedAt: number }  // no gameId/authorship (D2); cap MAX_DECK_CARDS 500, MAX_DECKS 20 (LLD 8 section 2)
interface SavesDoc { cards: string[] }                                                     // games/{gameId}/saves/{uid}, per seat or host (LLD 8 section 2)
interface ClaimDoc { gameId: GameId; uid: Uid; expiresAt: Timestamp; claimedBy: Uid | null }   // claims/{sha256(ticket)}, server only
```
`DeletionJob.attempts` counts invocations (`runDeletion` increments once at start); `expiresAt` written only when `status` becomes `done`.

`ViewDoc`/`RoundDoc` are LLD 2's (`@dc/contracts`). `seats` is LLD 4's:

- `uid`; `secretHash: string | null` (null once removed/reissuing); `epoch: number` (incremented on reissue/rotation; seat tokens carry claim `ep`; `assertSeatLive` rejects `seat_revoked` when `token.ep !== epoch`, K-B);
- `notBefore` (seconds; live only if `auth_time > notBefore`, strict; absent/non-number refuses); `firstSignInAt: number | null` (null at join; set by Identity on first `assertSeatLive`/`rejoin`; join replay returns credentials only while literally null, absent refused, K-C); `revokedAt: number | null` (null while live; missing/non-null refuses);

`pushSubs`/`notifLog` to LLD 6 (`pushSubs` carries `gameId`/`uid` for cascade).

### 2.4 Id conventions

- `gameId`: Firestore auto-id (20 random chars), unguessable, in invite link; never from user input.
- Room code: 4 consonants from `BCDFGHJKLMNPQRSTVWXZ` (160,000), no vowels; lookup uppercases.
- Idem doc id: `base64url(sha256(actorKey + "\0" + idemKey))` (`idemKey` = wire `idempotencyKey`), `actorKey = uid | "system"`.
- **Join keys are credentials (K-C).** Join `idempotencyKey` is hashed at boundary (`keyHash = sha256(idempotencyKey)`) and never logged/stored; Identity passes `idemKey = keyHash`, so the join's `games/*/idem` id is `idemId(seatActor, keyHash)` and `joinIdem/{keyHash}` uses the hash. Raw key never reaches Store.
- View doc ids/`playerId`s follow LLD 1/2; colons in `seat:{g}:{p}` are legal. `events/{version}`/`rounds/{n}` use unpadded decimals; order by numeric field, never id.

### 2.5 Size budgets

1 MiB limit applies to the aggregate. Firestore counts field names, string bytes + 1, 32 B overhead; Store estimates `1.15 x UTF-8 length of JSON.stringify(doc)`.

| Part of `GameDoc` | Typical (6 players, 90 cards, 25 rounds) | Heavy realistic (10 players, T=10, 200 cards, 91 rounds, 500 votes) | Adversarial bound (50 joins, 1000 cards of 80 four-byte chars, 91 rounds, 1500 votes) |
|---|---|---|---|
| `cards` registry (about 20 B of key and field names + text) | 6 KB | 25 KB | 360 KB |
| zones (`pools`, `hand`, `scorePile`, ids once more) | 3 KB | 8 KB | 40 KB |
| `history` (about 520 B per round at 10 players) | 6 KB | 47 KB | 47 KB |
| `votes` (about 60 B each) | 0 | 30 KB | 90 KB |
| `players` (about 700 B seated, 250 B departed) | 5 KB | 8 KB | 22 KB |
| `settings`, `round`, scheduler fields | 2 KB | 3 KB | 4 KB |
| **Total (estimate)** | **about 22 KB** | **about 120 KB** | **about 560 KB** |

- Adversarial bound holds only with Engine caps: 50 joins (`MAX_TOTAL_JOINS`, monotonic `totalJoins`, LOBBY leavers count) and 1500 votes (`MAX_VOTES`), in LLD 1/`@dc/contracts` (C-CAPS). Store guard is backstop.
- **Guard (ST6).** `estimateBytes(nextDoc)`: > 600 KiB log `store.size.warn`; > 900 KiB fail `AGGREGATE_TOO_LARGE` (nothing commits) **unless** `estimateBytes(next) <= estimateBytes(prev)`; `endGame` exempt (digits can grow it).
- **Spills out:** `drafts`, `rounds`, `events`, `views`. **Stays in:** card registry, id-only `history`, `votes`, `players` — all `decide` needs in one read.
- Other docs: views ≤ 64 KiB tested, 512 KiB cap (PJ14; `VIEW_DOC_BUDGET_BYTES`/`VIEW_DOC_MAX_BYTES`, in `fanOut`); drafts ≤ ~6 KiB (red, green and up to `SHARE_CAP` 10 shared texts); rounds ≤ ~10 KiB; events 0.2–2 KiB; outbox 1–3 KiB; idem < 2 KiB; decks < ~200 KiB at MAX_DECK_CARDS 500 and TEXT_LIMITS.card 80 (well under Firestore's 1 MiB document limit).

### 2.6 Retention and TTL

S5: games persist until host deletion. TTL covers operational scaffolding only (seven groups of 2.1).

| Data | Retention | Why |
|---|---|---|
| aggregate, `rounds`, `views`, `events`, `drafts` of unfinished writers, `seats` | until `deleteGame` | S5; events ~0.4 KB/command |
| `idem` | 7 days (`expiresAt = at + 7d`) | retries arrive in minutes; hit counts even if expired but unswept |
| `outbox` | 14 days | redrive after outage |
| `notifLog` | 30 days | must outlive outbox row or late redelivery double-notifies (N1) |
| `rateLimits` | 2 x window | counters |
| `deletions` | 7 days after `done` | delete audit |
| `joinIdem` | 7 days (`expiresAt = createdAt + 7d`) | outlives room code so same-key join retry recovers its seat (K-C); after first sign-in replay returns `NOT_FOUND` |
| `saves` | until `deleteGame` (removed by the cascade's `saves` stage) | held cards per seat or host; `claimCards` removes claimed texts |
| `claims` | 7 days (`expiresAt`) | one-time claim tickets; survive `deleteGame` and expire by TTL |
| `roomCodes` | released at FINISHED/ENDED/delete (not TTL) | finished games cannot be joined (LLD 1 7.1); game-id link works (Q10) |
| `pushSubs` | until pruned (404/410, LLD 6) or game deleted | |
| `hosts/*/decks` | until host deletes; **not** touched by `deleteGame` | D2: no game/player ids |

## 3. Security rules

### 3.1 `firestore.rules`

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    function signedIn() { return request.auth != null; }

    match /games/{gameId} {
      // The aggregate and every private subcollection (drafts, events, outbox, idem, seats, notifLog)
      // are server-only: no rule below re-opens them.
      allow read, write: if false;

      // Resolved rounds only (PJ13). Readable by any signed-in user who knows the game id; see 3.2.
      match /rounds/{n} {
        allow get, list: if signedIn();
        allow write: if false;
      }

      // One projected, already-redacted view per viewer (LLD 2). Single-document reads only.
      // Seat uids (`seat:{gameId}:{playerId}`) must also present the seat's current epoch as the `ep` claim (K-B),
      // so a session redeemed from a pre-reissue custom token cannot read. Host uids and spectators carry no `ep`.
      match /views/{uid} {
        allow get: if signedIn() && request.auth.uid == uid && uid != 'spectator'
                   && (!uid.matches('^seat:.*')
                       || request.auth.token.ep == get(/databases/$(database)/documents/games/$(gameId)/seats/$(uid.split(':')[2])).data.epoch);
        allow list, write: if false;
      }

      // The shared spectator view. `enabled` mirrors settings.spectators.enabled; a missing doc denies.
      match /views/spectator {
        allow get: if signedIn() && resource.data.enabled == true;
        allow list, write: if false;
      }

      // Held cards (LLD 8 section 2): the owner reads their own saves doc, single-document only, and seat uids must
      // present the seat's current epoch as the `ep` claim (K-B), as for views. There is no shared spectator saves doc,
      // so no `uid != 'spectator'` guard.
      match /saves/{uid} {
        allow get: if signedIn() && request.auth.uid == uid
                   && (!uid.matches('^seat:.*')
                       || request.auth.token.ep == get(/databases/$(database)/documents/games/$(gameId)/seats/$(uid.split(':')[2])).data.epoch);
        allow list, write: if false;
      }
    }

    // A host reads only their own saved decks. The profile and the createGame ledger stay server-only.
    match /hosts/{hostUid} {
      allow read, write: if false;
      match /decks/{deckId} {
        allow get, list: if signedIn() && request.auth.uid == hostUid;
        allow write: if false;
      }
    }

    // Claim tickets are credentials (LLD 8 section 2): server-only, denied to every client.
    match /claims/{ticketHash} {
      allow read, write: if false;
    }

    // roomCodes, joinIdem, pushSubs, rateLimits, deletions, hosts/*/idem, hosts/*/deckMeta, and anything unlisted.
    match /{document=**} { allow read, write: if false; }
  }
}
```

The only `get()` calls are the seat-epoch checks on `views/{uid}` and `saves/{uid}` for seat uids (`seats` keyed by `playerId`, third uid segment): each seat `get`/listener attach costs one extra billed read. Collection-group queries (`collectionGroup('rounds')`) don't match `games/{gameId}/rounds/{n}` and hit the final deny: no cross-game enumeration.

### 3.2 Semantics and decisions

- **Spectator/`enabled`.** Top-level `enabled` (LLD 2 4.1); turning off writes `enabled: false, view: null` (denied). Missing doc denies; clients treat `permission-denied` as unavailable.
- **Seat/host reads.** Seat reads only `views/{own uid}`, only while `token.ep === seats/{playerId}.epoch` (K-B; LLD 4 open question 20). Host uses `hostUid` (no `seat:`/`ep`); revocation leaves `epoch` unchanged so a removed player reads their tombstone; unseated host keeps a doc. Removed player's ID token valid ≤ 1 h (LLD 2 4.3), reading only their tombstone.
- **World-readable rounds (LLD 2 open question 2): accepted for v1.** Game id is in every invite link and late joins are open to holders (Q2); a `get()` gate adds a billed read per listener. Tighten with one line (`exists(.../views/$(request.auth.uid)) || get(.../views/spectator).data.enabled == true`); HLD F4 relaxed.
- **No list on views** (`getDoc`/`onSnapshot` on one path). **App Check** enforced project-level (LLD 0); smoke covers it.
- **Held cards and claims.** `saves/{uid}` is owner-only `get`, with the same seat-epoch check on `seat:` uids as `views/{uid}`; no `list`, no client writes, and no shared spectator saves doc. `claims/{sha256(ticket)}` is denied to every client; claim callables are its only reader and writer, and tickets travel in the email link (LLD 8 section 2).
- **Table talk.** Optional `Player.talk` in existing `players[]`; `setTableTalk` is an aggregate-change command: bumps `version`, writes aggregate, one `events/{version}` with `events: []` (no tag, no outbox), ledger and view fan-out, carrying `players[].talk` through existing rules. No new collection/index/exemption/rules. `onRound`/terminal/eviction clearing is Engine's (LLD 1 8.3/8.5).

### 3.3 Denial matrix (`rules-test/`, `@firebase/rules-unit-testing`)

Principals (all in game `g1`, host uid `hostUid`):

| Id | Principal | Auth |
|---|---|---|
| `anon0` | not signed in | none |
| `spec` | spectator | anonymous Auth, random uid |
| `seatA`, `seatB` | players A, B | uids `seat:g1:pA`, `seat:g1:pB`, token claim `ep` equal to the seeded `seats/{pid}.epoch` (`pA`: 1, others 0) |
| `seatAold` | player A on a pre-reissue session | uid `seat:g1:pA`, token claim `ep: 0` (seat epoch is 1) |
| `host` | host of `g1`, seated | uid `hostUid` |
| `host2` | a different host | uid `hostUid2` |
| `gone` | removed player with a tombstone | uid `seat:g1:pR` (Auth user deleted but ID token still valid), `ep` equal to the seeded `seats/pR.epoch` (revocation leaves it unchanged) |

The Admin SDK bypasses rules and is not a rules-test principal. Cells list the **only** operations that must succeed; every other (principal, operation) pair for `get`, `list`, `create`, `update`, `delete` must fail with `permission-denied`.

| # | Resource (seeded by `withSecurityRulesDisabled`) | Allowed (everything else denied) |
|---|---|---|
| 1 | `games/g1` | none |
| 2 | `games/g1/drafts/pA` (incl. by `seatA`) | none |
| 3 | `games/g1/rounds/1`, and `list` of `games/g1/rounds` | `get`, `list` for every signed-in principal; never `anon0`; no writes by anyone |
| 4 | `games/g1/views/seat:g1:pA` | `get` by `seatA` only (`seatAold`, `seatB`, `host`, `spec`, `gone` denied) |
| 5 | `games/g1/views/seat:g1:pB` | `get` by `seatB` only |
| 6 | `games/g1/views/seat:g1:pR` (tombstone) | `get` by `gone` only |
| 7 | `games/g1/views/hostUid` | `get` by `host` only (`host2` denied) |
| 8 | `games/g1/views/spectator`, `enabled: true` | `get` by every signed-in principal; not `anon0` |
| 9 | `games/g1/views/spectator`, `enabled: false` | none |
| 10 | `games/g1/views/spectator`, document missing | none |
| 11 | `games/g1/views` (collection `list`, any query) | none |
| 12 | `games/g1/events/1`, `outbox/v1_0`, `idem/x`, `seats/pA`, `notifLog/k` | none |
| 13 | `roomCodes/ABCD`, `joinIdem/h`, `pushSubs/seat:g1:pA_g1`, `rateLimits/join_x`, `deletions/g1`, `claims/{sha256(ticket)}` | none (including `seatA` on its own `pushSubs` and on the `joinIdem` row of its own join) |
| 14 | `hosts/hostUid` | none (including `host`) |
| 15 | `hosts/hostUid/decks/d1` and `list` of `hosts/hostUid/decks` | `get`, `list` by `host` only; no writes; `host2` denied |
| 16 | `hosts/hostUid/idem/x`, `hosts/hostUid/deckMeta/count` | none |
| 17 | `collectionGroup` queries: `rounds`, `views`, `outbox`, `idem`, `decks`, `events`, `seats`, `saves`, `claims` | none, even for signed-in principals |
| 18 | `games` collection query (`where hostId == hostUid`) | none |
| 19 | any unlisted path (`foo/bar`, `games/g1/unknown/x`) | none |
| 20 | a user whose uid is the literal `spectator` reading `views/spectator` while `enabled: false` | none (documents the `uid != 'spectator'` guard) |
| 21 | `games/g1/views/seat:g1:pA` read with uid `seat:g1:pA` and no `ep` claim, or `ep` of a different type (`"1"`) | `get` by `seatA` only: both tokens denied (the epoch check, K-B; `seatAold` is covered by row 4) |
| 22 | `games/g1/saves/seat:g1:pA` | `get` by `seatA` only (`seatB`, `seatAold`, `seatAnoEp`, `seatAstrEp`, `seatOther`, `host`, `host2`, `spec`, `gone` denied); no `list`, no writes |
| 23 | `games/g1/saves/hostUid` | `get` by `host` only (`host2` denied); no `list`, no writes |

`rules-test/matrix.ts` holds the data; `store.rules.test.ts` generates one test per (row, target, principal, operation). Rows 20/21 add tokens `specLiteral` (uid `spectator`), `seatAnoEp` (no `ep`), `seatAstrEp` (`ep: "1"`), and `seatOther` (LLD 4 12.3) joins the 8 row principals: all 12 principals run every row.

Rows 22/23 exercise `saves` for a seat uid (epoch-checked) and a host uid. Document target: `get`=`getDoc`, `list`=parent query, `create`=`setDoc` new id in collection (path itself for missing row 10), `update`=`updateDoc`, `delete`=`deleteDoc`; query targets (11, 17, 18) run `list`. Allowed `get` sees the seeded doc; denied cells fail exactly `permission-denied`. 2004 cases (31 doc targets × 5 + 12 query targets, × 12 principals); R2 guard fails on count mismatch or missing row/principal.

`scripts/rules-coverage.test.ts` (LLD 0 P10, `bun run test`, ST7) normalizes paths (`games/{}/views`), failing named path if a `match` collection is unexercised (C1), 2.1 differs from matrix set (C2, row 19 aside; `games/{}/idem`, `hosts/{}/idem` distinct), or tech-stack section 5 differs from 2.1 (C3); checks 3.1 is `firestore.rules` verbatim and tables match matrix.

## 4. Indexes and field exemptions

`firestore.indexes.json` (deployed before functions, LLD 0 P16):

```json
{
  "indexes": [
    { "collectionGroup": "games", "queryScope": "COLLECTION",
      "fields": [ { "fieldPath": "hostId", "order": "ASCENDING" }, { "fieldPath": "createdAt", "order": "DESCENDING" } ] },
    { "collectionGroup": "outbox", "queryScope": "COLLECTION_GROUP",
      "fields": [ { "fieldPath": "processedAt", "order": "ASCENDING" }, { "fieldPath": "at", "order": "ASCENDING" } ] },
    { "collectionGroup": "outbox", "queryScope": "COLLECTION_GROUP",
      "fields": [ { "fieldPath": "topic", "order": "ASCENDING" }, { "fieldPath": "notifDoneAt", "order": "ASCENDING" }, { "fieldPath": "at", "order": "ASCENDING" } ] },
    { "collectionGroup": "deletions", "queryScope": "COLLECTION",
      "fields": [ { "fieldPath": "status", "order": "ASCENDING" }, { "fieldPath": "heartbeatAt", "order": "ASCENDING" } ] }
  ],
  "fieldOverrides": [
    { "collectionGroup": "games", "fieldPath": "cards",    "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "history",  "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "votes",    "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "players",  "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "pools",    "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "round",    "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "settings", "indexes": [] },
    { "collectionGroup": "games", "fieldPath": "waitingOn","indexes": [] },
    { "collectionGroup": "views", "fieldPath": "view",     "indexes": [] },
    { "collectionGroup": "views", "fieldPath": "draft",    "indexes": [] },
    { "collectionGroup": "rounds", "fieldPath": "plays",   "indexes": [] },
    { "collectionGroup": "events", "fieldPath": "events",  "indexes": [] },
    { "collectionGroup": "outbox", "fieldPath": "event",   "indexes": [] },
    { "collectionGroup": "outbox", "fieldPath": "roster",  "indexes": [] },
    { "collectionGroup": "drafts", "fieldPath": "red",     "indexes": [] },
    { "collectionGroup": "drafts", "fieldPath": "green",   "indexes": [] },
    { "collectionGroup": "idem",   "fieldPath": "meta",    "indexes": [] },
    { "collectionGroup": "idem",   "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "outbox", "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "notifLog",   "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "rateLimits", "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "deletions",  "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "joinIdem",   "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] },
    { "collectionGroup": "claims",     "fieldPath": "expiresAt", "ttl": true, "indexes": [ { "order": "ASCENDING", "queryScope": "COLLECTION" } ] }
  ]
}
```

- Map/array exemptions cover subfields. `games.reminderDueAt`, `hostId`, `createdAt`, `phase`, `paused`, `store.viewsRev`, `pushSubs.gameId`, `joinIdem.gameId` keep automatic single-field indexes.
- `firebase-tools` 15.37.0 accepts `"ttl": true`; seven TTL policies (incl. `claims`) deploy from this file (four composites, 17 exemptions, no enabled collection-group single-field index). Cascade scans the host ledger as a plain collection, so `idem.gameId` keeps automatic indexing. `scripts/firestore-indexes.test.ts` asserts set equality and file match.
- Composites: outbox redrive (`processedAt == null`, old); identity push-cleanup (`topic == "identity"`, `notifDoneAt == null`, old; independent of `processedAt`, 8); deletions stuck sweep (6.4).
- **Index check.** Emulator enforces no composites. `queries.ts` declares production queries (`gamesByHost`, `waitingOn`, `outboxRedrive`, `identityCleanup`, `stuckDeletions`, `pushSubsByGame`, `joinIdemByGame`, `seatBySecret`, `outboxSiblings`, `roundsByNumber` as `{id, collectionGroup, scope, parent, where, orderBy, source}`); `queries.test.ts` checks Q1 (automatic single-field, enabled CG single-field—none, or matching composite), Q2 (no exemption on queried field/parent map), Q3 (every composite serves a declared query); plain collection scans (`deleteHostLedger`) undeclared.

  `smoke.ts` runs each declared query with `limit 1` via REST (`FAILED_PRECONDITION` names query, `PERMISSION_DENIED` role). Consumers import shapes.

## 5. The `command` transaction

### 5.1 Store interface

One `runCommand` replaces HLD 3.5's `load` and `commit(expectedVersion)`: a transaction cannot span two separate calls.

```ts
export interface CommandInput {
  gameId: GameId;
  cmd: Command;                                   // LLD 1 section 7; expectedVersion untouched
  actor: Actor;                                   // {kind:"user", uid} | {kind:"system"} (markReminded only)
  idemKey: string;                                // client UUID; join: keyHash (2.4, K-C); system: "remind:{episode}:{dueAt}"
  meta?: Json;                                    // <= 1 KiB, stored in ledger, echoed on replay
  extraWrites?: (r: { prev: Game; next: Game }) => DocWrite[];   // PURE; non-replay accept only
}
export type CommandOutcome =
  | { kind: "accepted"; version: number; view: GameView | null; draftSeq?: number; replay: boolean; meta?: Json }
  | { kind: "rejected"; rejection: Rejection; version: number }      // typed domain result (HLD 4.3)
  | { kind: "deleting" };                                            // deleteGame accepted; cascade async
// Failures throw StoreError, never returned (5.8).
export interface Deps { clock(): number; newSeed(): string /* CSPRNG 128-bit; shuffles */; mintId(): string /* CSPRNG; card ids (C-EV) */; faults?: FaultHooks /* emulator only */ }
```

### 5.2 Pseudocode

```ts
runCommand(db, d, i):
  gameRef = games/{i.gameId}; idemRef = gameRef/idem/{idemId(i.actor, i.idemKey)}; attempts = 0
  try runTransaction(tx, maxAttempts: 8):
    attempts++                                      # with loadedVersion (5.9), only closure mutations (ST2)
    # 1. READS (all before writes)
    gSnap, iSnap = tx.getAll(gameRef, idemRef)
    if !gSnap.exists or gSnap.store.deleting: return {kind:"rejected", rejection:{code:"NOT_FOUND"}, version:0}
    prev = gSnap minus store; if iSnap.exists: return replay(prev, i, iSnap)   # before decide/staleness (5.4)
    me = actorRole(prev, i.actor).playerId (user actor) else null
    extraRefs = draftRef(i.gameId, me) if saveDraft|finishWriting;
                roundRefs(roundsContaining(prev, cmd.cardId)) if removeCard;
                roomCodeRef(prev.roomCode) if deleteGame
    extra = tx.getAll(...extraRefs); myDraft = actor's draft; codeSnap = roomCodes/{prev.roomCode}
    # 2. DECIDE (pure)
    now = d.clock(); seed = d.newSeed()
    res = decide(prev, i.cmd, {now, rng: makeRng(seed), mintId: d.mintId, actor, drafts: me && myDraft ? {[me]: toDraft(myDraft)} : {}})
    if !res.ok: return {kind:"rejected", rejection: res.error, version: prev.version}   # nothing written
    a = res.value; w = WriteSet(tx, max: MAX_WRITES)        # one write/doc (5.2a, 5.7)
    # 3. WRITES (buffered, one commit)
    if a.deleteGame:                                        # phase 0 (6.4), state not committed
      w.update(gameRef, store.deleting {at: now, by: actorUid})
      if codeSnap exists and gameId matches: w.delete(roomCodeRef(prev.roomCode))
      w.create(deletions/{gameId}, newJob(prev, now)); return {kind:"deleting"}   # no ledger row
    writeViews(from, to): for vw of fanOut(from, to, {now, storedRev: store.viewsRev}):   # strict-parses/caps (PJ2, PJ14); skip iff viewsRev === PROJECTOR_REV
      w.merge(views/{vw.docId}, viewFields(ViewDocSchema.parse(vw.doc)), VIEW_FIELDS)     # envelope viewsRev = PROJECTOR_REV (K-F)
      if vw.clearDraft: w.merge(views/{vw.docId}, {draft:null, draftSeq: increment(1)}, DRAFT_FIELDS)
    if a.aggregateChanged:
      next = a.state; assert next.version === prev.version + 1     # ST4
      doc = {...next, store: {schema:1, viewsRev:PROJECTOR_REV, updatedAt:now, deleting:null}}
      guardSize(doc, prev); w.set(gameRef, doc)                    # ST6; full replace
      w.create(events/{next.version}, eventDoc(next.version, now, a, i, seed, me))   # events:[] allowed; omits seed/actor for finishWriting/writeIn; writeIn -> "confirmSubmission"
      for rec of a.roundRecords: w.create(rounds/{rec.round}, toRoundDoc(rec))       # S3 create
      if removeCard: for existing round docs: w.set(ref, redact(doc, cmd.cardId))    # ST13
      for row of buildOutbox(prev, next, cmd, a, now): w.create(outbox/{row.id}, row)
      if leftJoinable(prev, next): w.delete(roomCodeRef(next.roomCode))              # FINISHED/ENDED release (ST8)
      writeViews(prev, next)
    else if store.viewsRev !== PROJECTOR_REV and user actor:        # K-F rebuild, no version bump (PJ10; ahead 5.6)
      w.update(gameRef, {store.viewsRev: PROJECTOR_REV, store.updatedAt: now}); writeViews(null, prev)
    # Drafts: absolute seq only for actor's read draft; other clears increment(1) (5.6)
    readMine = myDraft read; seq = (myDraft.seq ?? 0) + 1
    for c of a.draftChanges:
      absolute = readMine and c.playerId === me; docId = viewDocIdOf(a.state, c.playerId)
      if c.draft: assert absolute; w.set(drafts/{c.playerId}, {...draftFields(c.draft), seq, updatedAt: now});   # shared only when non-empty
                  w.merge(views/{docId}, draftRegion(c.draft, seq), DRAFT_FIELDS)
      else: w.delete(drafts/{c.playerId});
            w.merge(views/{docId}, absolute ? draftRegion(null, seq) : {draft:null, draftSeq: increment(1)}, DRAFT_FIELDS)
    for x of i.extraWrites?.({prev, next: a.state}) ?? []: w.apply(x)
    if !a.aggregateChanged and !a.draftChanges.length: return {kind:"accepted", version: prev.version, view: viewFor(prev, i.actor), replay:false}   # no-op markReminded: zero writes
    mySeq = seq if readMine and actor's draft changed else undefined
    w.create(idemRef, idemDoc(i, now, a.state.version, mySeq))
    d.faults?.fire("afterWritesBuffered")
    return {kind:"accepted", version: a.state.version, view: viewFor(a.state, i.actor), ...(mySeq !== undefined && !a.aggregateChanged ? {draftSeq: mySeq} : {}), replay:false}
  catch e: throw mapStoreError(e, attempts)                     # 5.8
  finally: log.command(i, attempts)                             # command.done/rejected, txn.retry
```

### 5.2a `WriteSet` merge semantics

`WriteSet` keys writes by path, emits **one** write per path (5.7 counts distinct docs).

- `create`/`set`/`update`/`delete` on a path with an existing write throws `INVARIANT`; exception: `w.merge` on same path.
- `w.merge` unions `mergeFields`; same field/value counts once. `VIEW_FIELDS`/`DRAFT_FIELDS` disjoint; only `draft`/`draftSeq` collide.
- **Draft-region precedence.** View doc getting fan-out `clearDraft` (`{draft: null, draftSeq: increment(1)}`) and a `draftChanges` write (absolute-`seq` only when step 1 read that player's drafts doc; else `increment(1)`, incl. self-`leave`/`removePlayer`) gets one merged write: absolute `draftSeq` beats `increment` (read `seq + 1`, never below stored); two `increment`s collapse to one; `draft` takes `draftChanges`. `draftSeq` advances once per command per view doc (LLD 2 8.4).
- Other same-field conflicts throw `INVARIANT`. Merged draft region computed once per doc id before `w.merge`, order-independent (`WriteSet` unit tests both orders).
- **Shared cards in the drafts doc and region.** `toDraft` reads `red`, `green` and a valid non-empty `shared` list from the stored drafts doc into `ctx.drafts`; a malformed stored `shared` is treated as absent (so `finishWriting` still finishes).
  - `draftFields` writes `{red, green, shared?}` with `shared` omitted when empty (key order red, green, shared, then `seq`/`updatedAt`); `draftRegion` copies the same shape into the actor's view region. An absent `shared` in a command preserves the stored list (old clients cannot clear it); `shared: []` clears it; finish/eviction deletes the drafts doc and sets `draft: null`.

### 5.3 Ordering rules

1. **Reads before writes.** Two `getAll`s: aggregate+ledger first; then actor's draft (`saveDraft`, `finishWriting`), rounds containing a removed card (`removeCard`, from `prev.history`, 6.3), or `roomCodes/{prev.roomCode}` (`deleteGame`, 6.4). Never view docs, other drafts, `hosts`.
2. **Between reads and writes pure:** `decide`, `fanOut`, `makeProjector`, schema parses, size estimates, `buildOutbox`, `extraWrites`.
3. **Writes buffered** and commit together; order irrelevant.

### 5.4 Idempotency and staleness placement

- **Ledger first.** Idem doc checked right after aggregate read, before `decide`: retry of a succeeded command succeeds even if `expectedVersion` stale, before `STALE` guard (E4 beats guard 3 of LLD 1 5.3).
- **Replay result.** `replay()` returns `{kind:"accepted", replay:true, version: idem.version, view: viewFor(prev, actor), draftSeq: idem.draftSeq, meta: idem.meta}`: original `version`, caller's **current** view (original not stored: up to 64 KiB, stale). On replay `result.version` may be below `result.view.version` (LLD 5 section 6 documents; LLD 7 orders by `view.version`).
- **Accepted only.** Rejections write nothing, not recorded; retry may succeed later.
- **`STALE` lives in Engine** (LLD 1 5.3 step 3, compares `expectedVersion` with `round.changedAtVersion`); Store never interprets `expectedVersion`.
- **Same-key concurrency.** Concurrent same-key requests serialize on aggregate lock; second replays committed ledger.

### 5.5 Retries and purity

- Admin-SDK transactions are **pessimistic**: `getAll` locks aggregate, so concurrent commands queue. HLD S1 compare-and-set = lock + SDK retry on `ABORTED`, `maxAttempts: 8`, exponential backoff; callback reruns from top on fresh reads. Version assertion + `create()` on `events/{version}` make lost updates impossible even if locking changes (ST4). The lock is held for the whole callback (tens of ms), fine for at most 10 actors per game; if `command` grows heavier, hold time grows with it, and LLD 2 section 10's 5 ms fan-out budget is the control.
- **Callback re-executable (ST2).** Only Firestore reads/buffered writes via `tx`, `d.clock()`, `d.newSeed()`, `d.mintId()` (fresh per attempt; committing attempt's values committed; its seed stored in event except `finishWriting`/`writeIn`, LLD 1 section 10), and pure functions. No Auth, FCM, Identity, `fetch`, `Math.random`, log counters; mutates only `attempts`/`loadedVersion` (5.9). `extraWrites` pure too (Identity mints `playerId`/secret/hash **before** `runCommand`).
- `command.done` carries `attempts`; `attempts > 1` feeds `dc_txn_retry_total` (LLD 0).

### 5.6 Drafts and the version bump

| `saveDraft` case | `aggregateChanged` | Writes |
|---|---|---|
| Text edits, count unchanged (including a shared-only change) | false | `drafts/{pid}` (seq+1, `shared` written only when non-empty), `views/{uid}` draft region only, ledger. **No** aggregate write, events, fan-out, or other view touched |
| Card added/removed (counts change `writeProgress`) | true | aggregate, `events/{version}` (`events: []`, 9), `views` fan-out (all viewers; `cardsLeft` public), actor's draft region same merge, drafts doc, ledger |

- Draft/view regions of `views/{uid}` are disjoint `mergeFields`, so another's `finishWriting` never wipes your draft and a draft save never touches `version`/`view` (LLD 2 8.4). The drafts doc and draft region carry the player's `shared` list (up to `SHARE_CAP`, omitted when empty); an absent `shared` preserves the stored list, `shared: []` clears it, and `finishWriting` clears both regions and pools the shared cards.
- `finishWriting`/eviction return `draftChanges: [{playerId, draft: null}]`; Store deletes drafts doc, sets `draft: null`. For `finishWriting` actor, `draftSeq` = absolute `seq+1` (draft read); every other clear, incl. self-`leave`/`removePlayer` eviction, uses `FieldValue.increment(1)` because step 1 didn't read that draft and absolute would lower `draftSeq`. No extra read; fan-out `clearDraft` merges into one write (5.2a).
- **Stale views on draft-only command (K-F).** If `store.viewsRev !== PROJECTOR_REV` (behind after deploy, or ahead after non-conforming rollback: fail safe) when a user command commits with `aggregateChanged: false`, Store rebuilds every view (`fanOut(null, prev, {now, storedRev})`), sets `store.viewsRev`/`store.updatedAt` without bumping `version`; rebuilt docs carry same `version` and running envelope `viewsRev`.
  - Behind wins on `(version, viewsRev)`. Ahead only from rollback without higher `PROJECTOR_REV`; rebuild writes lower constant, clients discard at same version. Only no-op system `markReminded` skips (zero-write; next user command or `rebuildViews` refreshes). `rebuildViews` (6.5) is second caller.
- No `getDraft` callable: the draft region of `views/{uid}` is Store-owned (LLD 2 section 8.4) and `drafts/{pid}` stays server-only.
- Ledger written for draft-only saves too, so delayed retry of older save can't overwrite newer text. Reordering in-flight saves is client's concern (LLD 7 serializes).

### 5.7 Write-count budget

Firestore limit 500 writes/transaction; Store enforces `MAX_WRITES = 200` in `WriteSet` (distinct docs), throwing `TOO_MANY_WRITES` before commit. Worst case with 50-join cap:

| Item | Any command except `removeCard` | `removeCard` |
|---|---|---|
| aggregate, events, ledger, room-code delete | 4 | 3 (no room-code delete) |
| round docs | ≤ 1 (`pickWinner`) | one redaction per resolved round containing the card: ≤ one per round played, 91 heavy realistic (reuse only on deck recycle) |
| outbox rows (`WinnerPicked`, `RoundOpened`, `GameFinished`, identity rows, `WritingStarted`, `JudgeChanged`) | ≤ 6 | 0 |
| draft docs deleted (per seated writer) | ≤ 10 | 0 |
| view docs: 10 seated + spectator + unseated host + 40 departed, only when `viewsRev` mismatches (else tombstones skipped); draft writes merge (5.2a) | ≤ 52 | ≤ 52 (card text changes) |
| `join`: Identity `extraWrites` (seat doc, `joinIdem`) | +2 | n/a |
| **Total** | **≤ ~75** | **≤ ~146** |

`removeCard` exceeds 200 only past 145 resolved rounds at 52 views (3 + 146 + 52 = 201), fails closed `TOO_MANY_WRITES` (escape hatch `endGame`). A card in no round touches no round doc. Typical writes: section 12.

### 5.8 Errors and what the caller gets

| Situation | Result | Wire (LLD 5 maps) |
|---|---|---|
| `decide` returns a `Rejection` (incl. `STALE`, `NOT_AUTHORIZED`, `NOT_FOUND` for missing/deleting game) | `{kind:"rejected"}`, nothing written | `{ok:false, reason, version}` (HTTP success; HLD 4.2) |
| Ledger hit | `{kind:"accepted", replay:true}` | `{ok:true, version, view}` |
| Accepted | `{kind:"accepted", version, view}`; `view` is caller's `GameView`, never read back | `{ok:true, version, view, draftSeq?}` |
| `ABORTED` after 8 attempts | `StoreError("CONTENTION")`, nothing committed | `HttpsError("aborted")`; client retries same key (safe, ST3) |
| `UNAVAILABLE`/`DEADLINE_EXCEEDED` and SDK-transient `CANCELLED`, `UNKNOWN`, `RESOURCE_EXHAUSTED`, `INTERNAL` | `StoreError("UNAVAILABLE")`; commit **may** have happened (`UNAUTHENTICATED`/unnamed stay `INVARIANT`) | `unavailable`; same-key retry replays or applies once |
| `EngineInvariantError`, `ALREADY_EXISTS` on `events`/`rounds` create, view parse failure (PJ2), version assertion | `StoreError("INVARIANT")`, nothing committed, logged with `gameId`/`version` (no payload) | `internal`; alert on any occurrence |
| `AGGREGATE_TOO_LARGE`, `TOO_MANY_WRITES` | `StoreError`, nothing committed | `resource-exhausted` |
| `ROOM_CODES_EXHAUSTED` (8 lost room-code races in `createGame`) | `StoreError("ROOM_CODES_EXHAUSTED")`, nothing committed | `resource-exhausted`; deliberately not `CONTENTION` |

Rejection = typed answer about request against current state; failure = system couldn't decide/persist. Failures never carry HLD `reason`; rejections never thrown.

### 5.9 Implementation

- **Planner/shell.** `planCommand(reads, extra, input, {now, seed, mintId})` (`store/plan.ts`) is steps 2–3 pure: outcome + `DocWrite[]`. `runCommand` (`run.ts`) runs `runTransaction` (`maxAttempts: 8`), both `getAll`s, planner, `applyWrites`; `execute` adds diagnostics. `plan.test.ts` covers budget/size guard.
- **Modules.** `idem.ts` (`idemId`), `writeset.ts` (`WriteSet`, `DocWrite`, `increment`, `MAX_WRITES`, `applyWrites`), `outbox.ts` (`buildOutbox`, `NOTIFY_EVENTS`, `IDENTITY_EVENTS`), `events.ts` (`eventDoc`), `redact.ts` (`roundsContaining`, `redact`), `size.ts` (`estimateBytes`, `guardSize`), `errors.ts` (`StoreError`, `mapStoreError`), `plan.ts` (`withStore`, `planViews`), `run.ts`, `load.ts`, `refs.ts`, `types.ts`, `queries.ts`; `index.ts` exports.
  - `DocWrite` = `{op:"create"|"set"|"update", path, data} | {op:"delete", path} | {op:"merge", path, data, fields}`; `increment(n)` → `FieldValue.increment(n)` in `applyWrites`.
- **Rules.**
  - (1) Zero-write return only when nothing planned (K-F rebuild with no aggregate/draft change still commits ledger).
  - (2) Ledger stores `draftSeq` only when response carried one.
  - (3) `actorPlayerId` = pre-state seat else post-state seat (a `join`).
  - (4) Unnamed failures → `INVARIANT`; gRPC `CANCELLED`/`UNKNOWN`/`RESOURCE_EXHAUSTED`/`INTERNAL` → `UNAVAILABLE`; `StoreError` has `kind`, never numeric `code`; mapped errors keep `cause`.
  - (5) `meta` > 1 KiB → `INVARIANT` pre-txn.
  - (6) Outbox only for aggregate change.
  - (7) `endGame` exempt from size hard limit.
  - (8) Deleting missing doc counts in `WriteSet`, not doc diff.
- **`deleteGame`.** `planCommand` returns `{kind:"deleting"}` after phase 0; no ledger/events/outbox/version/size guard; repeat gets `NOT_FOUND` (from `store.deleting`); callable maps `accepted` (same-uid ledger hit) to `NOT_FOUND` since `idemId` has no command type (LLD 5 3.1, API15).
- **Harness/logging.** `storeHarness` (`harness/store.ts`, LLD 0 P9, emulator-only) wraps `execute`: request `now` (else wall), attempt k seed `seeds[k-1]`, `faults.throwAt` (`afterWritesBuffered`/`afterCommit`), `faults.abortAttempts` (`ABORTED`); reports `{outcome, attempts, writes, seeds}`, `defineCallable` with passthrough `{v}` + success schema; `loadedVersion` = latest aggregate version, unread by outcome. After txn logs `command.done` (or error with kind as `reason` + loaded `version`), `command.rejected`, `txn.retry` (`attempts > 1`), `store.size.warn`; ids/codes/counts only (P19).

## 6. Other write paths

### 6.1 `createGame` (room-code allocation)

No aggregate to lock and no `gameId` before it runs, so ledger lives under host: `hosts/{hostUid}/idem/{hash}` (same TTL group).

```ts
export async function createGame(db, d, i: { hostId: Uid; hostName: string; settings?: Partial<Settings>; idemKey: string }) {
  const ledger = db.doc(`hosts/${i.hostId}/idem/${idemId({ kind: "user", uid: i.hostId }, i.idemKey)}`);
  for (let attempt = 0; attempt < 8; attempt++) {
    const gameId = db.collection("games").doc().id, code = newRoomCode(d), hostPlayerId = newPlayerId(); // per attempt
    try {
      return await db.runTransaction(async tx => {
        const [lSnap, cSnap] = await tx.getAll(ledger, db.doc(`roomCodes/${code}`));
        if (lSnap.exists) return { gameId: lSnap.get("gameId"), roomCode: lSnap.get("roomCode"), replay: true };
        if (cSnap.exists) throw new CodeTaken(); // outer loop retries
        const now = d.clock(), seed = d.newSeed();
        const res = decide(null, { type: "createGame", gameId, roomCode: code, hostId: i.hostId, hostPlayerId, hostName: i.hostName, settings: i.settings }, { now, rng: makeRng(seed), mintId: d.mintId, actor: { kind: "user", uid: i.hostId }, drafts: {} });
        if (!res.ok) throw new Rejected(res.error); // CONTENT_REJECTED (host name), INVALID_ARGUMENT
        const a = res.value, w = new WriteSet(tx, { max: MAX_WRITES });
        w.create(gameRef(gameId), withStore(a.state, now));
        w.create(eventRef(gameId, 1), eventDoc(1, now, a, i, seed));
        for (const vw of fanOut(null, a.state, { now, storedRev: 0 })) w.merge(viewRef(gameId, vw.docId), viewFields(ViewDocSchema.parse(vw.doc)), VIEW_FIELDS);
        w.create(db.doc(`roomCodes/${code}`), { gameId, createdAt: now });
        w.create(ledger, { at: now, expiresAt: ttl(now, 7), gameId, roomCode: code, version: 1 }); // 6 writes: game, event, 2 views, roomCode, ledger
        return { gameId, roomCode: code, replay: false };
      });
    } catch (e) { if (e instanceof CodeTaken) continue; throw e; }
  }
  throw new StoreError("ROOM_CODES_EXHAUSTED"); // resource-exhausted
}
```

- In-txn `roomCodes/{code}` read + `create()` guarantees one live game per code (ST8) under race; 8 attempts at (live games/160,000); metric `dc_roomcode_collision_total`. FINISHED/ENDED/`deleteGame` delete the code in their own commits (5.2, 6.4); `Game.roomCode` keeps old string; `findByRoomCode(code)` is one `get` returning `gameId` only for games still holding it (LOBBY/WRITING/PLAYING); rate limiting is Identity's (A4).
- **Ids.** The Store draws `gameId` (auto-id), room code and host `playerId` and passes them to the Engine (LLD 1 section 3.1). `Deps.newGameId?()` may supply the aggregate id for the emulator harness only (the fixture script); the production callable draws the auto-id and the client supplies no `gameId`. `createGame` takes `hostId` from the authenticated host principal and a client `idemKey`.
- **Host game list.** `listGamesByHost` exists because a returning host has no other way to find their games.
- **Implementation.** `store/create.ts` (`planCreate`, `executeCreate`): ledger hit replays before code judgement; present code throws plain `CodeTaken`; else `decide` + six writes.
  - Seeds drawn pre-txn: one derives code (`roomCodeFromSeed`, rejection sampling, `RoomCodeSchema`) and host `p_`+8 (`playerIdFromSeed`, domain-separated hash); other seeds `decide`; `now` in callback (ST2). Outer loop 8; `roomcode.collision` logs losses; `ALREADY_EXISTS` on this code also loss; inner `runTransaction` (`maxAttempts: 8`) absorbs contention; outer loop/harness counts collisions only.
  - Ledger `CreateLedgerDoc`; Store writes only `hosts/{uid}/idem/{hash}` (parent is Identity's); views via `planViews` (`storedRev: 0`). `findByRoomCode` validates `RoomCodeSchema` (malformed → `null` before read), one `get`, returns `{gameId, createdAt}`, no time window (72 h rule is Identity's, LLD 4 §8.1); consumed by `identity/join.ts` (`joinGame`, `lobbyInfo`). Callables in `identity/host.ts`; `listGamesByHost` uses `gamesByHost` with `{createdAt, gameId}` cursor (`__name__ DESC`, `store/list.ts`). Harness ops: `createGame`, `findByRoomCode`.

### 6.2 `join` and Identity (who does what)

| Step | Owner | Detail |
|---|---|---|
| Join recovery lookup | Identity | `keyHash = sha256(idempotencyKey)` (raw never logged/stored); one `get` of `joinIdem/{keyHash}` **before** resolving code, so same-key retry finds committed seat after code expired/released. |
| Rate limit, code to `gameId` | Identity + `findByRoomCode` | `rateLimits` counters (tech-stack 7) |
| Mint `playerId` (`p_`+8), seat uid `seatUid(gameId, playerId)`, secret+hash | Identity | Deterministic from `(gameId, keyHash)` (5.5); `idemKey = keyHash` (2.4). Engine requires `actor.uid === seatUid(game.id, playerId)` (LLD 1 6) |
| Validate, name, room full, moderation, add player, `PlayerJoined` | Engine via `runCommand` | `NAME_TAKEN`/`ROOM_FULL`/`CONTENT_REJECTED` are rejections; **nothing** written, no orphan seat |
| Persist `games/{g}/seats/{playerId} = {uid, secretHash, createdAt, epoch: 0, notBefore: 0, firstSignInAt: null, revokedAt: null}` (`secretHash` nullable) and `joinIdem/{keyHash} = {gameId, playerId, uid, createdAt, expiresAt: +7d}` | Identity pure `extraWrites`, committed by Store | Same txn as aggregate: player exists iff secret hash + `joinIdem` row exist (ST1) |
| Write new viewer `views/{uid}`, refresh others | Store (fan-out) | `viewersOf(next)` includes new seat before response returns |
| Mint custom token for `uid` | Identity, **after** commit | `createCustomToken(uid, {ep: epoch})`: one claim `ep` on seat tokens; no others (K-B). Auth users created lazily at first sign-in; Store never calls Auth. |
| Rejoin/link reissue | Identity | Rewrites `seats/{playerId}` directly (no game command/version bump/view write, PJ10): reissue increments `epoch`, sets `notBefore = ceilToSecond(now)`; `assertSeatLive`/`rejoin` set `firstSignInAt` once |
| Auth disablement + `seats.revokedAt` on `PlayerLeft`/`PlayerRemoved` (Auth deletion in `deleteGame` cascade, 6.4) | Identity (`handleIdentityRow`), from `topic: "identity"` outbox rows (8) | Outbox, not txn, because Auth calls are side effects (ST2) |

**Join recovery lookup**

- Hit returns token/secret only while `seats/{playerId}.firstSignInAt` literally null, else `NOT_FOUND`; absent refused (K-C, LLD 4)

**Mint custom token for `uid`**

- Lost response repaired by same-key retry (replay; Identity mints another token, `meta` echoes `playerId`), only while `firstSignInAt` literally null

### 6.3 `removeCard` versus append-only round docs (resolves LLD 2 open question 3)

Decision: **one documented exception to S3.** Removed card text must leave world-readable history. Host may remove only a card shown to the table (round reveal, resolved round or history; gameplay.md, LLD 1 `removeCard`); Engine refuses removals dropping totals below R_min/G_min (escape hatch `endGame`). In the `removeCard` transaction:

1. Step 1 reads from `prev.history` (id-only) `roundsContaining(prev, cardId)`: rounds whose `greenCardId` or any `plays[].cardId` equals id; those `rounds/{n}` docs fetched in same `getAll`. Bounded by rounds played (reuse only on recycle): ≤ 91 heavy realistic (5.7), under 500 and `MAX_WRITES = 200`.
2. After accept, each doc rewritten by `redact(doc, cardId)`: matching `green.text` or `plays[k].text`/`plays[k].pitch` become `null`, `redacted: true`; nothing else changes.
3. Only `redact` may update a round doc (ST13); creation elsewhere uses `create()`.

No Engine change was needed (`roundsContaining` reads `prev.history`); `remove-card.test.ts` and planner P5 prove it. Unshown card can't be named, so no round doc touched; refused removal writes nothing. Visible card ids are LLD 2's concern.

### 6.4 `deleteGame` cascade (S5)

**Not built (M7).** The hourly redrive of a stalled deletion.

Cannot be one transaction (thousands of docs, external Auth call). **Phase 0** is atomic; rest is resumable cleanup.

**Phase 0, in `runCommand` (5.2).** `decide` authorizes (host only, any phase incl. ENDED), returns `deleteGame: true`. Txn sets `store.deleting`, deletes `roomCodes/{code}` **only if** that doc (step-1 read) still has `gameId == this gameId` (ST8), creates `deletions/{gameId}` with `seatUids` (all `players[].uid` except `hostId`; host Auth never deleted). `seatUids` misses LOBBY leavers (records deleted, LLD 1 7.2), so `identity` also reads `seats/*` (C-SEATS). From commit on, commands reject `NOT_FOUND`; callable returns success immediately.

**Phase 1, runner**, `onDocumentCreated("deletions/{gameId}")` exported `deletionRunner` (LLD 0 `exports.json`, open question 14), `retry: true`, `timeoutSeconds: 540`, plus hourly redrive (`status == "running" and heartbeatAt < now - 15 min`, LLD 6 scheduler):

```ts
const STAGES = [
  ["views",    c => recursiveDelete(c.game/views)],           // first: clients stop seeing the game
  ["drafts",   c => recursiveDelete(c.game/drafts)],
  ["identity", c => purgeSeats(c.gameId, unique([...c.job.seatUids, ...seats/* uids]) minus hostId)], // C-SEATS union
  ["push",     c => deleteWhere(pushSubs where gameId == c.gameId)],
  ["joinIdem", c => deleteWhere(joinIdem where gameId == c.gameId)],
  ["hostIdem", c => deleteHostLedger(c.job.hostId, c.gameId)], // plain __name__ scan, no field index
  ["history",  c => recursiveDelete(rounds, events, outbox, idem, seats, notifLog)],
  ["saves",    c => recursiveDelete(c.game/saves)],           // held cards; decks and claims left alone
  ["aggregate", c => c.game.delete()],                         // last: resume marker
];
runDeletion(db, deps, gameId):
  job = deletions/{gameId}; if missing or done: return {kind:"noop"}
  for [name, run] of STAGES:
    if job.stagesDone includes name: continue
    await run(ctx);                                            // idempotent
    job.stagesDone += name; job.heartbeatAt = deps.clock(); update job (stagesDone, heartbeatAt, attempts += 0)
  update job {status:"done", expiresAt: ttl(now, 7)}
```

- **Batching/failure/order.** `recursiveDelete` uses `BulkWriter`; ≤ a few thousand docs (12), fits 540 s, else retry resumes at first unfinished stage. Progress commits per stage; crash leaves `running`; retry/hourly redrive skips completed (partial stages idempotent); > 1 h raises `deletion.stuck`. Identity failure stalls at `identity`; nothing later runs, so seat Auth users never orphaned. Views first (only client-readable data besides `rounds`); Identity before `history`/aggregate so `seats`/`seatUids` exist; aggregate last.
- **Not deleted / replay.** `hosts/*/decks` (D2) and unexpired `claims` rows (expire by TTL; claim callables answer `NOT_FOUND` when the game is gone, LLD 8 section 2) survive; `hosts/*/idem` rows naming another game or under another host (`hostIdem` scans only `hosts/{job.hostId}/idem`; 7-day TTL); `rateLimits`; backups (12). Phase 0 writes no ledger; step 1 of 5.2 returns `rejected NOT_FOUND` before ledger: same-key replay, second `deleteGame` with new key, and post-cascade `deleteGame` all return `rejected NOT_FOUND` (never `replay: true`); client treats `NOT_FOUND` as success.

**Implementation.** Phase 0 in `planCommand` (`extraReadPaths` reads `roomCodes/{prev.roomCode}`; `newDeletionJob` sets `seatUids` = all `players[].uid` except host). `runDeletion` applies `DELETION_STAGES`: `identity` unions `seats/*` via `identityUids` → `IdentityPort.purgeSeats`; `push`/`joinIdem` use `deleteWhere` (400-row batches; `recursiveDelete` takes no `Query`); `hostIdem` uses `deleteHostLedger` (400-doc `__name__` pages, filters `gameId`, no index); `saves` removes `games/{id}/saves` immediately before `aggregate`; rest `recursiveDelete`.

- Host decks and unexpired `claims` are never touched. `attempts` once/invocation; `stagesDone`/`heartbeatAt` per stage; done → `{status:"done", expiresAt: now+7d}`. `faults.afterStage(stage,"work"|"commit")`; log only `deletion.stuck` (> 1 h).
- Missing/`done` → `{kind:"noop"}`; second run no-op. Harness `runDeletion` returns `{result, purged, logs}` with recording port. Callable must deploy with/after runner (else phase 0 hides game until M7 redrive).

**Deployed runner.** `identity/delete.ts` trigger on `deletions/{gameId}`, `retry:true`, `us-central1`, `fn-runtime`, 540 s; `runDeletion` with real `purgeSeats` (`seat:{gameId}:*`, dedupe, 1000-chunk `deleteUsers`, unknown uid ok, log `auth.purge.partial`, throw `IdentityPurgeError` after all chunks). Deployed triggers return early for emulator-only `harnessGames/{gameId}`.

- **Not proven:** deploy checks trigger shape only; real redelivery, 540 s deployed budget and second deployed run unproven until first staging `deleteGame` (or M7 redrive); second `runDeletion` no-op emulator-only (`delete.test.ts` fake port).

### 6.5 `rebuildViews(gameId)`

Admin-only function: one txn reads aggregate, runs `fanOut(null-as-all, game, {now, storedRev: 0})`, writes all views, sets `store.viewsRev = PROJECTOR_REV` without bumping `version` (rebuilt docs win on `(version, viewsRev)`, K-F; rollback 5.6). Active games need no script: `runCommand` rebuilds on first accepted user command after deploy (5.2, 5.6). Used for idle games after projector deploy (script over `where store.viewsRev < REV`) and incident repair; PJ10 holds (`view.version` = unchanged aggregate version).

**Implementation.** `rebuildViews(db, gameId, {now})` (`store/rebuild.ts`) splits like `createGame`: pure `planRebuild(gameId, doc, {now})` returns outcome + `DocWrite`s; shell runs one `runTransaction` (`maxAttempts: 8`). Writes `gamePath(gameId)`/views from caller's id, not stored `id`. Result `{kind:"rebuilt", gameId, version, viewsRev, writes}` or `{kind:"missing"}`/`{kind:"deleting"}` zero writes.

**Unconditional** (never skips at current rev); `planViews(gameId, null, game, {now, storedRev: 0})`, fanning out every `viewersOf` doc with no `clearDraft`. Sets `store.viewsRev = PROJECTOR_REV`, `store.updatedAt = now`, never bumps `version`, writes no events/ledger/outbox, drafts untouched.

Aggregate read inside txn serialises against `deleteGame`; `store.deleting` refused. Additive only: `gone` tombstone keeps old rev. No sweep script; emulator-only `storeHarness` op `rebuildViews` is only caller.

## 7. Reminder queries: `listWaitingOn`

**Not built (M7).** The hourly sweep that calls the query. The query, `markReminded` and its outbox row are built.

**Who maintains `reminderDueAt` (LLD 1 open question 2, HLD T1 conflict).** Engine only.

`settle` sets `waitingOn`, `episode`, `episodeGen`, `waitingSince`, `reminderDueAt` on every aggregate-changing command (LLD 1 4.2, X8), in WRITING/SUBMITTING/JUDGING (C-WRITING). Definition (LLD 1 4.2, K-E): in WRITING `waitingOn` = seated players with status `writing`; a late joiner with status `writing` joins in any phase without changing episode/others' `waitingSince`; `episodeGen` increments per episode start (incl. after unpause); Store writes the given `Game` only.

`markReminded` is Engine's system command via `runCommand` (serialized/retried, bumps `version`, writes `events/{version}` with `events: []`, no view fan-out under skip-unchanged). T1 should read "Scheduler holds no game logic and writes only via `markReminded`" (open question 3).

```ts
export interface WaitingGame { gameId: GameId; episode: string; episodeGen: number; waitingOn: PlayerId[]; since: number; dueAt: number; version: number }
export interface WaitingPage { items: WaitingGame[]; next: { dueAt: number; gameId: GameId } | null }

export async function listWaitingOn(db: Firestore, o: { now: number; limit?: number; after?: WaitingPage["next"] }): Promise<WaitingPage> {
  const limit = o.limit ?? 100;
  let q = db.collection("games")
    .where("reminderDueAt", "<=", o.now)                       // null never matches a numeric bound
    .orderBy("reminderDueAt").orderBy(FieldPath.documentId())  // keyset; automatic single-field index
    .select("reminderDueAt", "episode", "episodeGen", "waitingOn", "waitingSince", "version")
    .limit(limit);
  if (o.after) q = q.startAfter(o.after.dueAt, o.after.gameId);
  const snap = await q.get();
  const items = snap.docs.map(s => ({ gameId: s.id, episode: s.get("episode"), episodeGen: s.get("episodeGen"), waitingOn: s.get("waitingOn"), since: s.get("waitingSince"), dueAt: s.get("reminderDueAt"), version: s.get("version") }));
  const last = snap.docs.at(-1);
  return { items, next: snap.size === limit && last ? { dueAt: last.get("reminderDueAt"), gameId: last.id } : null };
}
```

- No composite or `paused`/`phase` filters: `reminderDueAt` non-null only while `episode` non-null (WRITING/PLAYING, not paused; LLD 1 4.2, X8), so single-field index exact. Sweep re-checks inside `markReminded` (`episode`/`episodeGen`, `now >= reminderDueAt`, LLD 1 7.1), so stale page row never reminds. Loops pages (`MAX_PAGES = 20`, 2000 games/run; remainder next hour: level-triggered).
- **Transactional delivery.** Per due game calls `runCommand({cmd:{type:"markReminded", episode, episodeGen}, actor:{kind:"system"}, idemKey:"remind:{episode}:{dueAt}"})`.

  On accept with `aggregateChanged:true` (episode/generation matched, due), `buildOutbox` writes one row in same txn: `event={t:"Reminder", episode:prev.episode, episodeGen:prev.episodeGen, dueAt:prev.reminderDueAt, waitingOn:next.waitingOn}` (just-reminded episode/generation + consumed due time, matching ledger key; LLD 6 compares `episodeGen`), `i=0`, id `v{next.version}_0`, plus `roster`/`judgeId`/`paused`/`round`/`waitingOn` (8).

  One row per committed `markReminded`; no-op (episode/`episodeGen` changed, or not due) writes nothing. Both commit or neither: no lost reminder, no double. LLD 6 trigger sends from row, dedupes `(rowId, uid)`. Cost: one query/page (reads = docs) + 2 reads, 4 writes per due game.
- **Implementation.** `listWaitingOn` (`store/waiting.ts`) uses declared `waitingOn` via `registryQuery`; `waitingPageQuery` adds `.select(...)`, `.limit(limit)`, cursor `.startAfter(dueAt, gameId)`. Keyset `(reminderDueAt, document id)`; default 100.
  - Pure `pageOf(docs, limit)` returns exactly `{gameId, episode, episodeGen, waitingOn, since, dueAt, version}` (`since`=stored `waitingSince`); `next` `{dueAt, gameId}` on full page only; full final page yields one empty page then null. No extra filter.
  - Corpus `seedPaging()` (`support/fixtures.ts`): 249 lean Admin-written due games + one real `Table.lobby` patched due (checked vs aggregate), 50 future/50 null; seeded by `reminders.test.ts` (`test:integration`), documented not built. Sweep/production scale M7.

## 8. Outbox

**Not built (M7).** Any consumer of `notify` rows, the push clean-up of `identity` rows and the hourly redrive. Rows are written, and `identity` rows are consumed for revocation.

- **Shape.** `OutboxRow` (2.3). One row per qualifying event in the command txn: `NOTIFY_EVENTS = {WritingStarted, RoundOpened, SubmissionsClosed, WinnerPicked, GameFinished, GameEnded, JudgeChanged, PausedChanged}` (`topic:"notify"`; LLD 1 11.1; C-WRITING; `GameEnded` notifies every seated player, K-D; `PausedChanged` both directions: `paused:true` inert for LLD 6, `paused:false` unpause notice; `planVersion` relies on `paused:true` rows), `{PlayerLeft, PlayerRemoved}` (`topic:"identity"`, 6.2), and `Reminder` (7).

  `buildOutbox(prev, next, cmd, a, now)` is pure: `cmd` + `a.aggregateChanged` identify `markReminded`; events from `a.events`; others only in `events/{v}`. Row id `v{version}_{i}` unique, stable, dedupe key part for N1 (`{rowId}_{uid}`).
- **Self-contained.** Snapshots post-state `roster` (`playerId`/`uid`/`status`), `judgeId`, `paused`, `round?: {number, phase}` (absent when none), `waitingOn` (ids), so LLD 6 decides `WritingStarted` (active players, `waitingOn` = writers), `JudgeChanged` (new judge, `round`/`phase`), unpause (`PausedChanged`, `waitingOn`), `Reminder` from row alone; never a live read of `games/{g}`. Ids only, never text/names (N2).
- **Delivery.** `onDocumentCreated("games/{gameId}/outbox/{rowId}")` (LLD 6 `notify`/`Reminder`; LLD 4 ignores). `identity` rows have **two consumers**: LLD 4 (`handleIdentityRow`) and LLD 6 (`clearSeatPush`), neither gating the other. At-least-once, unordered: handle order/duplicates. Ordering (`version`, `i`) available; Store promises rows of one command exist together and none without its state change (S2).
- **Completion/redrive.** `processedAt`: LLD 6 for `notify` (with `notifAttempts`, `poisonedAt`, `notifSkipped`), **LLD 4 alone for `identity`**. LLD 6 tracks `identity` in `notifDoneAt` (never `processedAt`). Hourly job calls LLD 4 `handleIdentityRow(db, gameId, rowId)` for leftover `identity` rows, own handler for `notify`.

  Query `collectionGroup("outbox").where("processedAt","==",null).where("at","<", now - 10 min)` (4). Since LLD 4 may set `processedAt` before push cleanup, second query retries independently: `collectionGroup("outbox").where("topic","==","identity").where("notifDoneAt","==",null).where("at","<", now - 10 min)`, calling `clearSeatPush`; `buildOutbox` writes `notifDoneAt:null` on every `identity` row.
- **Implementation/retention.** Only on aggregate change; `i` = index in `a.events` (gaps allowed); `Reminder` is `i = 0`; planner fails `INVARIANT` if `markReminded` also emitted a qualifying event at index 0. `expiresAt = at + 14 days`; 1–3 rows/round. Retry cannot duplicate; LLD 6 owns `notifLog/{rowId}_{uid}` (created before send, TTL 30 days) for N1.

## 9. Event log

- **Shape.** `EventDoc` (2.3) at `games/{id}/events/{version}`, written by `create()`. **Version rule (LLD 1 4.1):** every accepted aggregate-changing command, incl. `markReminded`, gets exactly one event doc, so event versions are contiguous with aggregate `version`, no gaps; `events` may be `[]` (`markReminded`, count-only `saveDraft`, `setTableTalk`). No-op `markReminded`/text-only `saveDraft` change nothing, write no event doc or version.
- **Seed/actor.** Stored only for commands minting no card ids: support replays shuffle order, nothing else (card ids from `ctx.mintId()`, CSPRNG, not reproducible from stored seed). For `finishWriting`/`writeIn` both **omitted**, so no stored event + final state reveals pooled-card authorship (E8, C-EV). `writeIn` records `commandType: "confirmSubmission"` and same events as hand play (K-A, LLD 1 section 11). Committing attempt's seed (5.5) stored where stored.
- **Purpose.** Support/debugging (what happened, in order; shuffle replayable from `seed` for non-minting commands), future analytics, tripwire: `create()` on existing `events/{version}` fails loudly on desync. No runtime consumer/client access; notifications read outbox, clients read views.
- **Content.** Ids, counts, enum kinds only (LLD 1 section 11, N2); never text/names/pitches.
- **Implementation.** `eventDoc` omits `seed`/`actorPlayerId` when `a.redactEnvelope` or `writeIn`; `actorPlayerId` = pre-state seat else post-state seat (a `join`), omitted for system actor and unseated host (5.9).
- **Retention.** Kept with game, removed by `history` stage; not TTL'd (2.6).

## 10. Local development and test plan

### 10.1 Emulator seeding and fixtures

- `bun scripts/seed.ts --fixture <name>` runs against Firestore/Auth emulators; refuses unless `GCLOUD_PROJECT` starts `demo-` and `FIRESTORE_EMULATOR_HOST` set (LLD 0 P1).
- Fixtures are **built, not stored**: scripted scenarios (LLD 1 `scriptedRng`, fixed `clock`/ids, e.g. `gFixturelobby3000000`) driven via real `createGame`/`runCommand`. Catalogue: `lobby3`, `writing4`, `submitting5`, `judging6`, `paused3`, `finished6-votes`, `ended4`, `midsize10` (10 players, 91 rounds, 500 votes: size fixture), `departed40` (50 joins), `viewsStale` (`store.viewsRev` lowered).
- Emulator-only knobs mirror LLD 0 P9: env-var `clock()` and `faults` only when `FUNCTIONS_EMULATOR === "true"`. Store suites use `storeHarness` (per-request `now`, `seeds`, `faults`, actor).
  - `Table.lobby` creates via real `createGame`; `Table.seed` only for crafted states (`support/crafted.ts`: oversized aggregate, one-pick-from-finishing, cascade side rows, `store.deleting`). Harness also has `op:"rebuildViews"`, `op:"listWaitingOn"`, `op:"runDeletion"` (`{result, purged, logs}`, recording `IdentityPort`); cascade fixture `support/cascade.ts` seeds the 4-seat resolved-round state with late joiner, LOBBY leaver's `seats/*`, non-LOBBY departure and side rows.
- **Catalogue build.** `fixture-names.ts` names fixtures; `fixtures.ts` builds from the empty emulator via Node bundle `storeHarness`; `scripts/seed.ts` is the CLI. `Deps.newGameId?()` supplies fixture ids (production auto-id, 2.4).
  - Fixed seeds/keys/clock give zero-write replays (`fixtures.test.ts`; only CSPRNG card ids differ). `castVote` is M8, so `finished6-votes`/`midsize10` votes are Admin-patched in `Game.votes` shape and views rebuilt (fixture-only, re-proved 8.2-8.4; `patchVotes` rebuilds only when views differ).
  - Clients share `harnessProject` (`demo-` else `demo-deepcuts`). `midsize10` builds to round 91. `--all` nine fixtures; `midsize10` opt-in. CLI refuses non-`demo-`, missing host, unknown fixture, bad arg (exit 2).

### 10.2 Suites and where they run (LLD 0 CI)

| Suite | Location | Command (LLD 0) |
|---|---|---|
| Pure helpers | `functions/src/store/*.test.ts` | `bun test functions/src` |
| Rules | `rules-test/` | `bun run test:rules` |
| Store integration against Node bundle | `functions/test-integration/store/*.test.ts` | `bun run test:integration` |
| Post-deploy index/rules smoke | `scripts/smoke.ts` | after each deploy |

**Pure helpers**

- `idemId`
- `WriteSet` (both merge orders)
- `buildOutbox`
- `eventDoc`
- `redact`
- `roundsContaining`
- `estimateBytes`/`guardSize`
- `mapStoreError`, planner `planCommand` (5.9; 5.7 budget on 52 views, 91-round `removeCard`)
- `roomCodeFromSeed`
- `playerIdFromSeed`
- `planCreate`
- `waitingPageQuery`/`pageOf`
- `planRebuild`/`rebuildViews` (`listWaitingOn` shell proved by `I27`, 10.3)
- `newDeletionJob`/`isStuck`/`identityUids`/`stuckLine`, index-registry check

### 10.3 Store integration tests

| Test | Setup and assertion | Covers | Status |
|---|---|---|---|
| **Contention** | 9 parallel confirms (10 players); 20 mixed commands (10 actors) | `version` contiguous; one event/version; views = `project` (PJ11); retry via forced ABORTED | Proved (`contention.test.ts`): 2 waves; natural retries unasserted |
| **Same-key race** | 8 concurrent, one key | `version` +1; same `version`; one ledger | Proved (`idempotency.test.ts`) |
| **Idempotent replay** | Resend after staleness; after `expiresAt` before sweep | Original `version` + current view; no write; new-key stale `pickWinner` → `STALE` | Proved (`idempotency.test.ts`), incl. past `expiresAt` |
| **Crash between steps** | `faults.fire("afterWritesBuffered")`; kill post-commit; forced `ABORTED` | Throw: unchanged (ST1); post-commit replay; abort: once, stored seed = committing attempt's | Proved (`crash.test.ts`): throw, replay, ABORTED attempt 1, 8 → `CONTENTION` |
| **Draft path** | 30 text saves, then count change; shared cards saved, preserved by an absent-shared save, cleared by `[]`, minted at finish | Text: aggregate `version`/other views `updateTime` unchanged, `draftSeq` +1, ledger each. Count: `version` +1, `cardsLeft` all views; `finishWriting` clears draft; count-only save → `events: []`; drafts doc and view draft region hold `shared` (omitted when empty) and finish mints the shared cards | Proved (`drafts.test.ts` I5/I5b); PJ10; disabled spectator no view |
| **Skip-unchanged/`viewsRev`** | `castVote`, `markReminded`; `viewsStale` + aggregate; `viewsStale` + text save | `markReminded`: aggregate, events `[]`, ledger, outbox only; stale rebuilds once then skips; text save rebuilds views, sets `store.viewsRev`, `version` unchanged, envelope `viewsRev` (K-F) | Proved (`views.test.ts`): `I6`, `I23`-`I26`; `castVote` M8 |
| **Write budget/size** | `departed40`, `midsize10` | Within 5.7 totals; < 600 KiB; oversize → `AGGREGATE_TOO_LARGE` unchanged; `endGame` succeeds | Proved (`budget.test.ts`, `fixtures-size.test.ts`, P5): `departed40` 55 writes = diff; `midsize10` 118,925 B; stale `endGame` 15 |
| **createGame** | Six docs vs diff; 7, then 8 occupied codes; replay past `expiresAt`/after re-take; parallel same-key/same-code; rejected name/settings | Six docs; LOBBY v1 fresh store, derived `p_`, host view = `makeProjector(load())`, spectator off, ledger +7 d, join accepted; 7 collisions → attempt 8 one game/ledger; 8 → `ROOM_CODES_EXHAUSTED`; replay same ids/no writes; same-key one game, same-code two codes | Proved (`create.test.ts`); `CodeTaken`; fixed `gameId` I22b/`harness.test.ts` H3 |
| **join** | Rejected `NAME_TAKEN`; `extraWrites`; replay; after code release | Rejected: no `seats`/`joinIdem`. Accepted: `seats/{pid}` (`epoch:0`, `firstSignInAt:null`), `joinIdem/{keyHash}`, `views/{uid}`; no raw key (sentinel); `idem` id from `keyHash`; replay `meta.playerId`; `joinIdem` finds seat after code gone | Proved (`join.test.ts`); real Identity writes in `test-integration/identity/join.test.ts` (J13/J15/J16; LLD 4) |
| **Room-code release** | FINISHED; `endGame`; newer `createGame` takes code; `deleteGame` finished | Code deleted same commit; `findByRoomCode` null then newer `gameId`; `load` works; later delete leaves newer code | Proved (`room-code.test.ts`); I30 (2 writes); LOBBY delete removes code |
| **removeCard redaction** | Played/green resolved cards; recycled; hand; below R_min/G_min | Text/pitch `null`, `redacted:true`, other fields equal; refused writes nothing | Proved (`remove-card.test.ts`); 91-round card on planner (P5) |
| **deleteGame** | Cascade fixture (`support/cascade.ts`), side rows; phase 0; faults each stage boundary; rerun; commands during | Phase 0 `deleting` 3 writes (2 if other game has code), no events/idem/version/views/saves/claims change | Proved (`delete.test.ts`) I28-I39; `midsize10` in `fixtures-size.test.ts`; deployed in `identity/delete.test.ts` + `test-integration/identity/delete.test.ts`; redrive M7; `deleting.test.ts` |
| **Reminders** | 250 past, 50 future, 50 `null` | No dupes/gaps, ignores null/future; `markReminded` writes events, one `Reminder` row (context), advances due; 3 phases; replay; changed episode/`episodeGen` no-op; `episodeGen` on row; late joiner in `waitingOn`, `waitingSince` unchanged | Proved (`reminders.test.ts`): phases, replay, no-op, late joiner; paging 250/50/50 (default 100, id tie-break, 5 pages + empty at limit 50, real game = aggregate); `seedPaging()` not built; sweep/scale M7 |
| **Outbox** | `startGame`, full round, pass-judging, pause/unpause, `markReminded` | Stable `v{n}_{i}`, `id`=doc id, post-state `roster`/`round`/`waitingOn` (no `round` in WRITING), inert `paused:true`, no card text (P19) | Proved (`outbox.test.ts`, U3), incl. `identityCleanup` |
| **WriteSet merge** | `removePlayer` departed viewer with draft; both orders | One write; `draftSeq` +1 once; conflict → `INVARIANT`; `draftSeq=7` + self-`leave` → 8 | Proved (`merge.test.ts`, U2) |
| **E8 event log** | `finishWriting`, `writeIn`, shuffle | No `seed`/`actorPlayerId` on those docs; no stored seed reproduces minted id; shuffle has both; K-A: no stored doc marks write-in (`powerUsage` only owner view/aggregate) | Partial (`event-log.test.ts`, U4): `finishWriting`/shuffle; `writeIn`/K-A M8 |
| **Aggregate-only load (S4)** | Delete subcollections, `load`, `decide` | Game continues from aggregate alone | Proved (`load.test.ts`) |

**deleteGame**

- after `done`: subcollections (incl. `saves`) empty, no `roomCodes`/`pushSubs`/`joinIdem`/`notifLog`, job `done` +7 d, fake Identity got non-host uids incl. LOBBY leaver (`seats/*`, C-SEATS)
- resume skips completed
- second run no-op
- commands `NOT_FOUND`
- key replay `rejected NOT_FOUND`
- own ledger gone, `hosts/*/decks`/unexpired `claims`/other-game/cross-host survive
- same-key `createGame` new game
- stale job logs `deletion.stuck`
- 451 `pushSubs`/501 ledger rows cover second pages

**Outbox**

- `PlayerRemoved` → `identity` row `notifDoneAt:null` selected after `processedAt`
- `buildOutbox` takes `cmd`, Reminder only for accepted aggregate-changing `markReminded`

A rebuilt view doc's `version` is the **unchanged aggregate version**: a disabled spectator doc can sit at an older envelope version until a rebuild moves it.

**Table talk.** `functions/test-integration/table-talk.test.ts` (Auth/Firestore/Functions emulators, Node bundle) proves `command` callable and Store path carry `setTableTalk`: strict payload refusals are `invalid-argument` before writes; all eight catalog ids accepted (four per round, proving next-round clear); second emote `ALREADY_TALKED` (no detail/version change); player views carry `players[].talk`; resolved `rounds/1` and `history` contain no talk; next round's views have `talk: null`; no new collections.

**Emulator-only seams.** `harnessGames/{gameId}`: harness writes it on creation, crafted cascade writes it; deployed `deletionRunner`/`identityOutbox` return early only when `FUNCTIONS_EMULATOR === "true"` and marker exists. `.env.demo-deepcuts` raises `RATE_LIMIT_EMAIL_IP` to 1000; staging 20 (`api/limits.test.ts`).

### 10.4 Rules tests

`rules-test/store.rules.test.ts` implements 3.3 table from `rules-test/matrix.ts` (rows 1–23: `saves` row 22 seat epoch-checked, row 23 host own-uid only; deny-all `claims` rows 13/17), with R2 case-count guard; table-vs-2.1 name check is `scripts/rules-coverage.test.ts` (pure, `bun run test`). Seeding uses `withSecurityRulesDisabled`; `enabled` flip (R4) rewrites spectator doc true/false/true between assertions. Proven: content of `firestore.rules`. Not proven: deployed ruleset equals it, App Check enforcement (LLD 0 smoke).

## 11. Invariants

### 11.1 HLD S1 to S5

| # | Mechanism here | Tests |
|---|---|---|
| **S1** Single writer per game | Aggregate lock in `runTransaction`, SDK retry on `ABORTED`, assertion `next.version === prev.version + 1`, `create()` on `events/{version}` (5.5) | Contention, same-key race |
| **S2** State, events, ledger, outbox in one txn | One `runTransaction` per command; every write via `WriteSet` (5.2); views, rounds, drafts, room code join same commit (ST1, ST5) | Crash between steps; all-or-nothing assertions |
| **S3** Round history append-only | Rounds written by `create()` at `pickWinner` only; rules deny client writes; only mutation `redact` (6.3, ST13) | Rules row 3, redaction test, scan that only `redact` calls `set`/`update` on `rounds` |
| **S4** Loadable from stored state alone | `GameDoc` holds all `decide` inputs except actor's draft; no in-memory cache (stateless) | Aggregate-only load test |
| **S5** Persist until host deletes | No TTL on aggregate/rounds/views/events; `deleteGame` only deletion path, cascades (6.4, ST9, ST11) | deleteGame test; lint-style test TTL fields exist only on seven collection groups of 2.1 |

### 11.2 New Store invariants (ST)

| # | Invariant | Mechanism and tests |
|---|---|---|
| **ST1** | One command is one atomic commit: aggregate, drafts, rounds, events, outbox, ledger, views, room-code and Identity `extraWrites`. | Single `runTransaction`; crash tests |
| **ST2** | Callback re-executable: no external side effect or mutation outside `attempts`/`loadedVersion` (5.9); committing attempt's `now`/seed recorded; ids from `ctx.mintId()`. | Lint on `functions/src/store/` (no `fetch`, Auth, FCM, metric loggers, `Math.random`); forced-abort test |
| **ST3** | `(actor, idemKey)` applied at most once; replay returns original `version`, applies nothing, survives concurrency; only accepted recorded. | Ledger doc in commit; replay/race tests |
| **ST4** | Aggregate `version` contiguous (+1 per aggregate-changing command); one `events` doc per version (`events` may be `[]`); event/aggregate versions match, never decrease. | Assertion before write; `create()`; contention test |
| **ST5** | Each aggregate version writes all viewers' docs in same commit (`viewersOf(next)` complete, PJ11/PJ12); strict-schema failure aborts command (PJ2). | Fan-out; contention/`viewsStale` tests; `rebuildViews` at unchanged version (`U11`-`U13`, `I23`) |
| **ST6** | Aggregate size and txn writes bounded: 900 KiB guard (non-growing exempt), `MAX_WRITES = 200`; fail without commit. | Size/budget tests |
| **ST7** | Server-only data unreachable: only 3.3 rows readable, none writable; every 2.1 collection has a denial test. | Rules matrix; name-coverage |
| **ST8** | Room code maps to ≤ 1 game; only LOBBY/WRITING/PLAYING hold one (released FINISHED/ENDED/delete). | `create()` + in-txn read; `ALREADY_EXISTS` same lost race; ledger-first 8-attempt loop replays re-used key even when code moved; `deleteGame` deletes code only if `roomCodes/{code}.gameId` matches; `create.test.ts`, `room-code.test.ts` I30 |
| **ST9** | After `deleteGame`, no command accepted; cascade ordered, idempotent, resumable; `done` leaves nothing referencing game (only `hosts/*/decks`, unexpired `claims`, other games' rows). | `delete.test.ts` I28-I39: stage-boundary faults, second run, commands during/after; saves stage leaves decks and unexpired claims; same-key `createGame` after `done` new game |
| **ST10** | Outbox rows exactly for qualifying events of committed commands, no card text, self-contained (`roster`, `judgeId`, `paused`, `round?`, `waitingOn`), stable unique ids = doc id; `processedAt` on `identity` rows one writer (LLD 4). | Outbox test; sentinel scan |
| **ST11** | Only operational scaffolding TTL'd, exactly seven groups of 2.1; nothing S5 protects expires. | Collection-group TTL listing test |
| **ST12** | Scheduler fields (`reminderDueAt`, `waitingOn`, `episode`, `waitingSince`) written only in a `Game` returned by `decide`. | Code scan; reminder tests; Engine X8 |
| **ST13** | Round doc created once, changed only by `redact` in `removeCard` (blanks text/pitch, sets `redacted`). | Redaction test; `create()` |
| **ST14** | `WriteSet` one write/doc, order-independent merge; `draftSeq` advances once per command per view doc, never decreases: absolute only from step-1 drafts read, else `increment(1)` (5.2a, 5.6). | `WriteSet` unit both orders; merge integration |
| **ST15** | Event log hides authorship: `EventDoc`s for `finishWriting`/`writeIn` omit `seed` and `actorPlayerId`; `writeIn` records `commandType:"confirmSubmission"` (K-A); minted ids not derivable from stored seed (E8, C-EV). | E8 event-log test |
| **ST16** | `deleteGame` `identity` stage purges union of `job.seatUids` and every uid in `seats/*`, so LOBBY leavers' Auth users never orphaned. | `delete.test.ts` I32 with LOBBY leaver + host seat row |

## 12. Backup, export and cost

**Not built (M9).** Production backup, point-in-time recovery and the export tooling.

**Backup/export.** Prod: Firestore **point-in-time recovery** (7-day) and **daily scheduled backup, 14-day retention** (`gcloud firestore backups schedules create --recurrence=daily --retention=14d`); staging none. Backups are restores, not exports; `gcloud firestore export` manual before risky migrations. Deleted games remain in backups ≤ 14 days; accepted, state in delete confirmation if it matters (open question 11). Support export = fixture builder in reverse (aggregate, rounds, events via Admin SDK), not a product feature.

**Cost notes** (list-price, nam5; recheck pricing). Typical 6-player game; "listener reads" = one billed read per changed view doc per connected viewer.

| Command | Reads | Writes | Notes |
|---|---|---|---|
| `confirmSubmission` | 2 | 10 | aggregate, events, ledger, 7 views (6 seats + spectator) |
| last `confirmSubmission` | 2 | 11 | plus 1 outbox row |
| `saveDraft`, text only | 3 | 3 | drafts, own view draft region, ledger |
| `saveDraft`, count change | 3 | 11 | aggregate, events (`[]`), ledger, drafts, 7 views (actor's draft region merges into its view) |
| `finishWriting` | 3 | 11 | draft delete, aggregate, events, ledger, 7 views |
| `pickWinner` | 2 | 13 | aggregate, events, round, ledger, 2 outbox, 7 views |
| `markReminded` | 2 | 4 | aggregate, events (`[]`), ledger, outbox; views skipped |
| `createGame` | 2 | 6 | game, events, 2 views (host, spectator), `roomCodes`, ledger |
| ledger hit (replay) | 2 | 0 | |
| `deleteGame` phase 0, then cascade | 2 | 3 (aggregate update, room-code delete, `deletions` job), then ~1,100 deletes | 7 views, 25 rounds, ~500 events, ~500 ledger rows (expired TTL'd) |

Typical 600-command game: ~6,000 writes, ~1,200 command reads, ~4,000 listener reads, ~1,100 deletes — one to two US cents, under 1 MB. Skip-unchanged (LLD 2 8.2) is the only fan-out reduction relied on.

## Open questions / conflicts

1. **Additions to the collection list.** Resolved (#32): section 2.1 and tech-stack section 5 match, checked by C3.
2. **Composite `(phase, paused, reminderDueAt)`.** Resolved: not needed, the single-field `reminderDueAt` index is exact; section 7.
3. **HLD T1.** Resolved: the Engine's `markReminded` via `runCommand`; HLD T1 and section 7.
4. **HLD 3.5 interface.** Resolved (#33, #34, #35): replaced; sections 5.1, 6.1, 6.5 and 7, and LLD 5 `listGamesByHost`.
5. **Reminder as an outbox row.** Resolved: accepted, written in the `markReminded` transaction; section 7 and LLD 6 section 5.
6. **TTL configuration.** Resolved (#15): `fieldOverrides` in the indexes file; sections 2.6 and 4.
7. **`viewsRev` placement.** Resolved: `store.viewsRev`; section 2.2.
8. **Engine caps to bound the aggregate.** Resolved: 50 joins and 1500 votes; section 2.5 and LLD 1 section 7.1.
9. **Event ids have gaps.** Resolved: no gaps; section 9 and LLD 1 section 4.1.
10. **Replay returns the current view.** Resolved: section 5.4; LLD 5 section 6 and LLD 7 section 4.2.
11. **Backups outlive `deleteGame`.** Open: accepted for up to 14 days (section 12); the delete UI wording is undecided (M9).
12. **`createGame` inputs.** Resolved (#37): section 6.1.
13. **World-readable rounds with spectators off.** Resolved: accepted for v1; section 3.2.
14. **Draft region is Store-owned.** Resolved: no `getDraft` callable; section 5.6.
15. **Pessimistic locking and throughput.** Resolved: fine at this size; section 5.5.
16. **`removeCard` reach.** Resolved: only shown cards, and not below the playability minimums; section 6.3 and LLD 1 section 8.6.
17. **Event log and E8.** Resolved: `seed` and `actorPlayerId` omitted where they reveal authorship; section 9.
18. **LOBBY leavers and orphan Auth users.** Resolved: the cascade purges the union of both seat lists; section 6.4.
19. **Outbox context and consumers.** Resolved: the row is self-contained; section 8.
20. **`deleteGame` replay.** Resolved: `NOT_FOUND`, which the client treats as success; section 6.4 and LLD 5 section 3.1.
21. **Round-2 review fixes.** Resolved: sections 2.1, 5.2a, 5.6, 6.4 and 7.

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 0 Platform | `firestore.rules`, `firestore.indexes.json`, `rules-test/` matrix, integration suites, logs `command.done`/`command.rejected`/`txn.retry` (`attempts`, `latencyMs`), `deletion.stuck`, `store.size.warn` | Emulator harness on Node bundle (P9); `fn-runtime` role; TTL for seven groups (incl. `joinIdem`, `claims`); deploy order rules→indexes→functions (P16); P10 name-coverage; emulator-only `storeHarness` knobs; env clock for real callables |
| 1 Engine | Only caller of `decide`; `expectedVersion` untouched; `ctx` (`now`, `makeRng(seed)`, `actor`, actor-only `drafts`); persists `state`, `events`, `draftChanges`, `roundRecords`, `seed` (non-minting only). Detail below. | LLD 1 section 10 + Interfaces; join/vote caps (8), event-doc-per-version (9), plain JSON `Game` (X2), `markReminded` kept, scheduler fields in `settle` (X8) |
| 2 Projector | `fanOut(prev, next, {now, storedRev})`, strict-parses `ViewDoc` (PJ2), writes `mergeFields` (8.4), `draftSeq`, `viewsRev` (rebuild whenever behind, even `aggregateChanged:false`, K-F), tombstones/`clearDraft`, `rounds/{n}` via `toRoundDoc`, redacts on `removeCard`, rules per 11.8 | `fanOut`, `viewersOf`, `viewerFor`, `makeProjector`, `toRoundDoc`, `draftRegion`, `VIEW_REGION_FIELDS`, `DRAFT_REGION_FIELDS`, `PROJECTOR_REV`, `ViewDocSchema`, `RoundDocSchema` (strict); `redacted` on `RoundDoc` |
| 4 Identity | `findByRoomCode` (`{gameId, createdAt}`, no time window; Identity applies 72 h rule); `runCommand` with `meta` + pure `extraWrites` (seat commits with `join`). Detail below. | Mint `playerId`/secret/hash deterministically from `(gameId, idemKey)` pre-call; tokens after commit; `purgeSeats(gameId, uids)` idempotent, revokes refresh tokens. Detail below. |
| 5 Command API & contracts | `CommandOutcome`, `StoreError` kinds (5.1, 5.8), replay semantics (5.4), `createGame`, `listGamesByHost`, `rebuildViews`, error mapping table | Pass `gameId`, `actor`, `idemKey` (+ `hostId` for `createGame`); never interpret `expectedVersion`; map `StoreError` per 5.8; expose host list; document replay `result.version <= result.view.version` |
| 6 Notifications & Scheduler | Outbox rows (`notify`, `Reminder`), self-contained `roster`/`round`/`waitingOn`/`id`, stable `v{n}_{i}`, 14-day retention, `listWaitingOn` pages, `markReminded`, redrive indexes (incl. identity cleanup, 8), `deletions` stuck-job hook. Detail below. | Triggers on `outbox` by `topic`; `processedAt` on `notify` only (own `notifAttempts`, `poisonedAt`, `notifSkipped`, `notifDoneAt`); use row context; `clearSeatPush` for `identity`. Detail below. |
| 7 Web Client | Readable docs (3.1, 3.3): `views/{ownUid}`, `views/spectator`, `rounds` ordered by `round`; `permission-denied` on spectator = unavailable; missing own view after deletion = game gone | Single-document listeners only; App Check before listeners; order view region by `(version, viewsRev)` (K-F), draft by `draftSeq`; serialize `saveDraft`; `NOT_FOUND` on `deleteGame` = success |

**1 Engine**

- This LLD provides:
  - `ctx.mintId`
  - handles `deleteGame` (6.4), `aggregateChanged:false` (5.6)
  - adopts `markReminded` (7)

**4 Identity**

- This LLD provides:
  - `identity` outbox rows for `PlayerLeft`/`PlayerRemoved`
  - `deletions` job, `seatUids` + `seats/*` union for `purgeSeats`
  - `games/{g}/seats/*` reservation
- This LLD expects:
  - own `seats` (`uid`, `secretHash` nullable, `epoch`/`ep`, `notBefore` strict, `firstSignInAt`, `revokedAt`)
  - hash join key, write `joinIdem/{keyHash}` in `extraWrites` (K-C)
  - export `handleIdentityRow`
  - sole `processedAt` writer on `identity` rows and `hosts/{uid}`
  - host Auth never cascade-deleted

**6 Notifications & Scheduler**

- This LLD provides:
  - `episodeGen` in items/rows (K-E)
  - `WaitingGame` exactly `{gameId, episode, episodeGen, waitingOn, since, dueAt, version}`, cursor `{dueAt, gameId}`
  - context on `WritingStarted`/`JudgeChanged`/`GameEnded`/unpause
  - `notifDoneAt:null` on identity rows at creation
- This LLD expects:
  - own `notifLog` (TTL 30d) + `pushSubs` (`gameId`, `uid`)
  - loop `listWaitingOn`, `runCommand(markReminded)` key `remind:{episode}:{dueAt}`
  - decide sweep cadence
