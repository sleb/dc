# Deep Cuts: High-Level Design

Status: describes the whole design; what is unbuilt is marked "Not built" where it is described, and the LLDs hold the detail.

Companion to [gameplay.md](./gameplay.md), the rules source of truth. Covers components, responsibilities, invariants and contracts; LLDs own schemas, wire formats and UI (LLD pointers mark summaries). Section 8 records Firebase-specific deviations.

## Low-level designs

| LLD | Document | Scope |
|---|---|---|
| 0 | [00-platform-build-deploy.md](./lld/00-platform-build-deploy.md) | Repo, build, CI, Firebase projects, deploy order, TTL/index config, logging, metrics |
| 1 | [01-game-engine.md](./lld/01-game-engine.md) | `packages/engine`: aggregate, `decide`, commands, events, playability, Moderation, tests |
| 2 | [02-view-projector.md](./lld/02-view-projector.md) | `project`, viewers, `ViewDoc`/`RoundDoc`, fan-out, redaction tests |
| 3 | [03-game-store.md](./lld/03-game-store.md) | Firestore model/rules/indexes, `runCommand`, outbox, event log, `deleteGame` cascade |
| 4 | [04-identity-sessions.md](./lld/04-identity-sessions.md) | Principals, host email link, seat join/rejoin/reissue/revoke, room codes, threats |
| 5 | [05-command-api-contracts.md](./lld/05-command-api-contracts.md) | `packages/contracts`, callables, `defineCallable`, errors, rate limiter, versioning |
| 6 | [06-notifications-scheduler.md](./lld/06-notifications-scheduler.md) | FCM push, fan-out, dedupe, reminder sweep, fallback |
| 7 | [07-web-client.md](./lld/07-web-client.md) | PWA screens, sessions, drafts, service worker |
| 8 | [08-deck-library.md](./lld/08-deck-library.md) | Personal decks: saving, claiming, sharing red cards (M10) |

Which tests prove which promise: [testing.md](./testing.md). Which document owns which fact: [documentation.md](./documentation.md).

## 1. Design drivers

| Driver | Consequence |
|---|---|
| **Asynchronous, hours-to-days games, no timers** | No live connection needed for correctness; realtime is convenience. Durable state, retry-safe requests. |
| **Anonymity until the judge picks** | Server holds secrets (who played/wrote what); clients never get them early. Centralized redaction. |
| **No accounts for players; email sign-in for hosts** | Two identity strengths. Player identity is a bearer token for one seat in one game. |
| **Notifications are the "turn" mechanism** | Delivery is core to playability; daily reminders need a scheduler without game timers. |
| **3 to 10 players, small friend groups** | Many small games, not one big one. Cheap per-game serialization removes concurrency bugs. |
| **Phones first** | Installable PWA, flaky networks, backgrounded tabs; idempotent commands. |

## 2. System context

```mermaid
flowchart LR
    subgraph Clients
        P[Player PWA]
        H[Host PWA]
        S[Spectator view]
    end
    P & H & S -->|HTTPS callables: commands and joins| API
    P & H & S -.->|listen: own redacted view doc, round docs| VIEWS[(View docs)]
    API --> ID[Identity & Sessions]
    API --> ENG[Game Engine]
    ENG --> STORE[(Game Store)]
    ENG --> PROJ[View Projector]
    PROJ -->|fan-out in the command transaction| VIEWS
    ENG --> MOD[Moderation]
    ENG -->|domain events via outbox| BUS[[Event Outbox]]
    BUS --> NOTIF[Notification Service]
    SCHED[Scheduler] -->|listWaitingOn, markReminded| STORE
    NOTIF -->|Web Push| PUSH[(Push services)]
    ID -->|sign-in links| MAIL[(Email provider)]
    API --> LIB[Deck Library]
```

Dashed = direct client read of a doc the Projector redacted for that viewer (or a resolved-round doc public by resolution). Scheduler reminders reach Notifications as `Reminder` outbox rows from `markReminded` (section 3.9).

**Not built (M7).** `Notification Service`, `Scheduler` and the push services in this diagram. **Not built (M8).** The spectator view as a client.

## 3. Components

Each component lists **responsibility**, **owns**, **invariants**, **interface**. "Must" statements are testable.

### 3.1 Web Client (PWA)

**Responsibility.** Render for one viewer and issue commands. No authority: everything shown comes from a `GameView`; rules are server-enforced.

**Owns.** Local UI state only: unconfirmed red-card selection (client-side), card-writing draft text (also server-persisted, see Game Engine), notification permission state, session credential.

**Invariants.**
- C1. Never computes game outcomes; renders `GameView` and sends commands.
- C2. Correct after days closed: on open listens to own view doc and rounds collection (LLD 2 section 9), never depends on prior events.
- C3. Every command has a client-generated `idempotencyKey`; retry after network failure is always safe.
- C4. Without push (denied or unsupported), UI still shows "your turn" on open and via page title/badge. The title and badge are not built (M7).

**Interface (consumes).** Callable API (section 5), view-doc and round-doc listeners (section 3.7).

### 3.2 API Layer

**Responsibility.** Sole client entry point: authenticates caller to a `Principal`, validates/rate-limits requests, routes commands to Game Engine. No game rules. Clients read state from Projector view docs (section 3.7), not the API.

**Invariants.**
- A1. Every request resolves to one `Principal` (section 4.1) or is rejected before other components.
- A2. Commands are authorized by *role in the game* (`host`, `player`, `judge`, `spectator`) via Engine `actorRole`, not client-supplied claims.
- A3. Responses never contain data outside the View Projector (game state) or an explicit strict-schema DTO (everything else).
- A4. Join-by-code endpoints rate-limited per IP and code; a 4-letter code is a 72 h convenience, not a secret (section 7, R2). Host email sign-in limits: Firebase throttling plus optional `beforeEmailSent` guard (LLD 5 section 8.1); the Auth SDK sends the link.

**Interface (provides).** Callable API (section 5, LLD 5 section 3).

### 3.3 Identity & Sessions

**Responsibility.** Establish who is calling: host and seat tiers.

| Principal | How established | Strength | Authority |
|---|---|---|---|
| `Host` | Email + single-use sign-in link (SDK email-link flow); Auth session | Verified email | Create games; host controls on own games; deck library |
| `Seat` | Display-name join; server mints one-time custom token bound to `(gameId, playerId)`; personal rejoin link holds long-lived secret | Bearer secret | That player in that game only |
| `Spectator` | Opens link; anonymous session (dedupes People's Choice votes) | Weak | Read-only; vote if enabled. Web entry and votes not built (M8). |

**Owns.** Host profile; per-seat records (rejoin-secret hash, `epoch`, revocation markers; LLD 4). Sign-in links/sessions belong to Firebase Auth.

**Invariants.**
- I1. A seat is valid for exactly one `(gameId, playerId)`; never another game/player.
- I2. Secrets are high-entropy, hash-stored, revocable. Removing a player disables the Auth user and revokes refresh tokens; deletion happens in the `deleteGame` cascade (else a valid custom token could recreate the user). Deleting a game purges seats. Rejoin link works until removal or host reissue (Q3).
- I3. Sign-in links are single-use, short-lived.
- I4. Display names unique among seated players (case-insensitive) so "who hasn't played" is unambiguous; a departed player's name is freed.
- I5. Host principal is the only source of host powers; no "promote seat to host" path (transfer deferred in gameplay.md).

**Interface (provides).** (LLD 4 sections 2 to 6.)
```
// host sign-in: Firebase SDK email-link flow (sendSignInLinkToEmail / signInWithEmailLink); no server function
principalOf(auth) -> Principal                           // pure; Host | Seat | Spectator | guest
assertSeatLive(principal, gameId) -> void | NOT_AUTHORIZED(seat_revoked)   // refuses removed/reissued seats
joinGame(roomCodeOrInvite, displayName, idempotencyKey) -> {gameId, playerId, customToken, rejoinUrl}   // name via Moderation
rejoin(gameId, secret) -> {playerId, customToken}
reissueRejoinLink(gameId, playerId) -> Url               // rotation invalidates old link; players can copy current link
handleIdentityRow(db, gameId, rowId) -> void             // outbox consumer: disable, tombstone, revoke departed seat; idempotent; hourly redrive (not built, M7)
```

### 3.4 Game Engine (domain core)

**Responsibility.** Sole game-rules authority: `(currentState, command)` -> `(newState, events)` or rejection. **Pure, deterministic, no I/O**, so every gameplay.md rule is unit- and property-testable. Seedable `Rng` port supplies shuffle/first-judge randomness; non-replayable CSPRNG `mintId` port supplies card ids (E8).

**Owns.** The game aggregate, one per game (LLD 1 section 3.2):

```
Game
  id, roomCode, hostId, settings, phase, version, paused, totalJoins
  players[]      { id, name, joinOrder, status, hand[], scorePile[], writeProgress, powerUsage }
  pools          { redDeck[], redReserve[], redDiscard[], greenDeck[], greenDiscard[] }   // anonymous; greenDiscard is present but always empty
  round?         { number, judgeId, greenCard, phase, submissions[], revealOrder[] }
  history[]      RoundSummary (ids only; full RoundRecords are written once to rounds/{n})   // immutable
  votes[]        (People's Choice, if enabled; capped)
  waitingOn, episode, waitingSince, reminderDueAt                             // scheduler denormalization
drafts           { playerId, red[], green[] }   // NOT on the aggregate: one private document per player; authorship exists ONLY here
```

**State machine.**

```mermaid
stateDiagram-v2
    [*] --> LOBBY
    LOBBY --> WRITING: host starts (>=3 players)
    WRITING --> PLAYING: all active players finished writing
    state PLAYING {
        [*] --> SUBMITTING
        SUBMITTING --> JUDGING: all submitted OR closed early
        JUDGING --> SUBMITTING: judge picks (next round opens, judge rotates)
    }
    PLAYING --> FINISHED: a player reaches target
    LOBBY --> ENDED: host ends
    WRITING --> ENDED: host ends
    PLAYING --> ENDED: host ends
    FINISHED --> ENDED: host ends
```

"Fewer than 3 active players" is derived (`paused`), not a phase; while paused, `PLAYING` commands fail with `PAUSED`. Pause start notifies nobody; pause end notifies waited-on players (section 3.8).

**Invariants.** (Heart of the design.)

*Structural*
- E1. Commands are validated against current phase and actor role; invalid commands get a typed reason, change nothing.
- E2. Each command is atomic: state and events commit together or not at all.
- E3. `version` increases by exactly 1 per accepted command changing the aggregate; one total order per game. Text-only `saveDraft` changes no aggregate or `version`. Every version has exactly one event doc, no gaps (LLD 1 section 7.1).
- E4. Idempotency: replaying `(gameId, actor, idempotencyKey)` returns original result, no further effect.

*Cards and decks*
- E5. **Conservation.** Each card is in exactly one place: a pool (red reserve included), hand, discard, score pile (green only), or current-round submissions. Only `writeIn` creates, `removeCard` destroys (host/moderation; shown cards only, Q13), `startGame` creates pack cards. The registry is the source for every card.
- E6. Hands hold at most 7; after resolution, every player who played is topped up to 7. Red deck order: written deck, then pack reserve (150 family / 210 adult) shuffled in and emptied once, then reshuffled discard.
- E7. Green cannot run out before game end (`green count >= players × target`); late joiners add green before becoming active. Green comes from the pack, not players (119 family / 158 adult at launch; 10 players × 8 fits). `WRITING -> PLAYING` is refused unless pools meet the playability minimums below, which also set required red writes (Q7, Q9).

*Anonymity*
- E8. **No authorship in the pool.** Author exists only in private drafts; finishing writing moves cards to anonymous pools and drops the link. No later tool, log or event reconstructs authorship: card ids aren't derived from replayable seeds; card-minting events (`finishWriting`, `writeIn`) carry neither seed nor actor. `startGame` is intentionally unredacted (pack ids from injected mint, not seed), so seed+actor replay shuffles without authorship. Write-ins recirculate like any card; nothing stored or shown to others marks one (no `variant` in events, outbox rows, round docs, history; `powerUsage` server-only, owner-projected; LLD 1, LLD 2). Pack and shared cards are ordinary `{kind, text}` pool cards with no origin marker; aggregate, view, round doc and log don't distinguish system, written or shared; only public `settings.pack` exists, no per-card origin. Residual: unfamiliar text may reveal write-ins; pack text may be recognised.
- E9. A submission's owner is recorded but exposed to nobody (including judge/host) until result commit.
- E10. `revealOrder` is fixed once at reveal and persisted; refresh never reshuffles judge's view.
- E11. Judge picks only a submission in `revealOrder`, only while `JUDGING`.

*Rounds and scoring*
- E12. Exactly one judge per round; judge never submits or scores that round; rotation follows `joinOrder` over *active* players.
- E13. At most one confirmed submission per player per round, from their own hand. Confirmed submissions final.
- E14. A round resolves exactly once, awarding one green card to one non-judge player.
- E15. Game finishes when a score reaches `target`; after `FINISHED` only reads, `castVote`, `endGame`, `deleteGame` accepted (`castVote` for final round).
- E16. Write-in and Redraw: once each per player per game; votes can't target own card, never affect scoring. Max `MAX_VOTES` (1500) votes per game (`VARIANT_UNAVAILABLE`, detail `vote_cap`). Declared weakness: with spectator voting on, a seated player can vote anonymously for their own card or twice; scoring unaffected, impact only the award (LLD 1 section 8.8). Not built (M8).

*Membership*
- E17. Removing/losing a player returns hand to red pool, including any unrevealed submission, and recomputes "who the round waits on". Departing score pile returns to green deck; points leave (Q12). Removed judge passes judging to next active player.
- E18. Late joiners are `WRITING` until finished, enter next round boundary with 7 cards and 0 points, never get mid-round cards. While paused, ready players activate immediately and sit out in-flight round. Max 10 seated, `MAX_TOTAL_JOINS` (50) joins total via monotonic `totalJoins`, lobby leavers included (`ROOM_FULL`, detail `join_cap`).

**Playability minimums.** For `N` active players and target `T`, counting every card in red/green pools, hands and (red) discard:

```
G_min = N × T                       // green
R_min = 7N + max(2N, 7)             // red: initial deal plus a draw pile of at least 2N, and never fewer than 7
```

- *Green.* Longest game before `T` is `N(T-1) + 1` rounds; `N × T` is a safe bound. Pack supplies it (`N × T <= 100` at launch); no green written.
- *Red.* A round draws at most `N-1`; `2N` draw pile lasts ~2 rounds before reshuffle, floor 7 allows Redraw. New game: `10N` written + pack reserve (150 family / 210 adult), above `R_min <= 10N` (`N=3`: 28 vs 30; `N=4`: 36 vs 40; `N=10`: 90 vs 100). Reserve never lowers each player's 10 red writes.
- *Write counts (Q7).* Each player writes 10 red, 0 green (pack supplies green). Cards shared from saved decks (M10, LLD 8) are added on top and never lower the count.
- *No-repeat envelope.* Full record with `R = N(T-1)+1` rounds needs `7N+(N-1)R` unique red cards. Written `10N`+150 covers default targets: 3/T8 180/65; 4/T8 190/115; 5/T7 200/159; 6/T6 210/197. At 7/T5 (220/223) no text repeats through round 28, final top-up lands 3 repeats; 8–10 player default records are accepted tail. Raised targets repeat sooner: 5/T10 219/200; 6/T7 227/210.
- *Late joiners.* Both minimums grow with `N` (target frozen); pack green covers larger table. Late joiner writes configured 10 red, or more to restore `R_min` at new `N`; authored minimum unchanged.
- *Removals.* Hand to red pool, score pile to green (E17); totals unchanged as `N` shrinks, minimums only get easier.
- *Enforcement.* `finishWriting`/`join` recompute minimums; play cannot start (nor late joiner activate) while unmet. `removeCard` below minimums is refused (`NOT_PLAYABLE`, detail `below_minimum`); host escape `endGame`. UI shows each player's remaining write count.

**Interface (provides).** Pure core plus a thin application service:

```
// pure
decide(state: Game, cmd: Command, ctx: {now, rng, mintId, actor, drafts}) -> Result<{state: Game, events: DomainEvent[], ...}, Rejection>

// application service (sole caller of Store write path)
execute(gameId, cmd, principal, idempotencyKey) -> CommandResult      // Store.runCommand, section 3.5
```

**Commands** (actor in brackets; exact payloads in LLD 1 section 7, wire form in LLD 5 section 2.4):

| Command | Actor | Phase | Effect |
|---|---|---|---|
| `createGame(settings)` | Host (own callable) | - | New `LOBBY` game, room code. Settings: pack (default `family`; profanity filter gates UI offer only, server accepts `adult` with `profanity: "on"`) and target |
| `updateSettings(...)` | Host | LOBBY (`profanity` also WRITING, PLAYING) | Target, pack (LOBBY only, frozen at start), profanity, variants, and spectators. `variants`/`spectators` replaced, not merged |
| `join(name)` | Anyone (own callable) | any non-ended | Adds player (`LOBBY` or late-join `WRITING`); `ROOM_FULL` at 10 seated or join cap (`join_cap`) |
| `leave()` | Player | LOBBY, WRITING, PLAYING | See E17 |
| `removePlayer(id)` | Host | LOBBY, WRITING, PLAYING | See E17 |
| `removeCard(id)` | Host | LOBBY, WRITING, PLAYING | Only a shown card; else `NOT_FOUND` (hidden cards unprobeable). Refused below playability minimums. See E5 |
| `startGame()` | Host | LOBBY | Needs >=3 players; to `WRITING` |
| `saveDraft(red[], green[])` | Player | WRITING | Replaces private drafts (Moderation-validated); text-only edits change no aggregate |
| `finishWriting()` | Player | WRITING (or late joiner in PLAYING) | Full counts required; pools cards, drops authorship (E8) |
| `confirmSubmission(cardId)` | Player (non-judge) | SUBMITTING | E13 |
| `closeSubmissions()` | Host | SUBMITTING | To `JUDGING` with current submissions (>=1 required) |
| `pickWinner(submissionId)` | Judge | JUDGING | E11, E14; scores, deals, opens next round or finishes |
| `passJudging()` | Host | SUBMITTING, JUDGING | Judge becomes next active player; gameplay.md "Stalled judge" |
| `writeIn(text)` / `redraw()` | Player | SUBMITTING | Variants, once each. Not built (M8). |
| `castVote(submissionId)` | Player/Spectator | PLAYING, FINISHED (resolved rounds) | People's Choice if enabled; `vote_cap` at `MAX_VOTES`. Not built (M8). |
| `endGame()` | Host | LOBBY, WRITING, PLAYING, FINISHED | To `ENDED` |
| `deleteGame()` | Host (own callable) | any | Permanently deletes game, history, seats; only removal path (S5) |
| `markReminded(episode)` | System (Scheduler) | WRITING, PLAYING | Advances reminder clock, records reminder intent (section 3.9); no-op if episode changed or not due. Built; no Scheduler calls it (not built, M7). |

**Domain events** (consumed by event log and Notifications; ids and kinds, never card text): `GameCreated`, `SettingsUpdated`, `PlayerJoined`, `PlayerLeft`, `PlayerRemoved`, `WritingStarted`, `PlayerFinishedWriting`, `PlayStarted`, `PlayerActivated`, `RoundOpened{judge}`, `SubmissionConfirmed{playerId}`, `HandRedrawn`, `SubmissionsClosed`, `JudgeChanged{reason: passed|left|removed|resumed}`, `RoundVoided`, `WinnerPicked`, `VoteCast`, `CardRemoved`, `GameFinished`, `GameEnded`, `GameDeleted`, `PausedChanged` (LLD 1 section 11). Notifying subset: section 3.8.

### 3.5 Game Store

**Responsibility.** Durable game aggregate persistence with safe concurrent access.

**Owns.** Game aggregates (current state), private drafts, resolved-round docs, append-only event log (one doc/version), idempotency ledger, outbox, per-seat identity records, deletion job.

**Invariants.**
- S1. **Single writer per game.** Aggregate lock + version assertion (Admin SDK pessimistic transactions; `next.version === prev.version + 1` check and `create()` on `events/{version}` prevent lost updates). Concurrent commands can't both succeed at one version; loser waits or retries.
- S2. State, events, idempotency record, outbox rows and view docs commit in one transaction (transactional outbox); no event lost/published without its state change.
- S3. Round history is append-only; `RoundRecord`s never edited, except `redact`: host `removeCard` blanks that card's text in resolved-round docs containing it (LLD 3 section 6.3).
- S4. Always loadable from stored state alone; no in-memory dependency.
- S5. **Games persist until the host deletes them**, any phase; no game-defining state expires (only operational scaffolding TTLs, LLD 3 section 2.6). `deleteGame` is atomic phase 0 (un-commandable) then resumable cascade removing views, drafts, seat Auth users, push subscriptions, history, aggregate.

**Interface.** (LLD 3 section 5.1.)
```
runCommand(input) -> CommandOutcome                 // read, decide, fan-out, write in one transaction
createGame(...) / findByRoomCode(code) -> gameId?
listWaitingOn(page) -> [{gameId, episode, waitingOn, since, dueAt, version}]     // Scheduler
listGamesByHost(hostId, page) -> GameSummary[]
rebuildViews(gameId)                                // repair after projector change
```

### 3.6 View Projector (redaction)

**Responsibility.** The **only** path from game state to client: pure `(Game, Viewer)` -> `GameView` with exactly what that viewer may know now.

**Invariants.**
- V1. `project` is total and side-effect free; `GameView` is separate from `Game`, preventing accidental raw-aggregate serialization.
- V2. **Hands are private.** A view contains only the viewer's own hand.
- V3. **Submissions anonymous until resolved.** `SUBMITTING`: viewer sees own submission and who has/hasn't submitted (not what). `JUDGING`: judge and non-judges see same shuffled list, opaque `submissionId`s, no owners. Result commits owners to round record. Declared limit: if a player leaves/is removed during `JUDGING`, or host passes judging to a submitter, that card vanishes from `reveal`/`submittedBy`, revealing its owner to prior viewers; only a withdrawn, unwinning card is affected (LLD 2 open question 8). Signal exists only for `leave`, `removePlayer`, `passJudging`; host `removeCard` is silent (Engine tracks players in `Round.played`).
- V4. No view includes card authorship (absent after E8) or others' drafts.
- V5. Spectator views are a strict subset of player views.
- V6. Views carry aggregate `version`, so clients detect staleness and order responses.
- V7. History exposes only resolved rounds; in-progress round never appears.

**Verification.** Property tests cover V2–V5: random games, every viewer role, assert no forbidden field/value anywhere in the serialized view.

**Interface.** (LLD 2 sections 2, 3 and 7.1.)
```
project(game: Game, viewer: Viewer) -> GameView
makeProjector(game) / viewerFor(game, uid) / viewersOf(game) / fanOut(prev, next, opts) -> ViewWrite[]     // one view doc per viewer, written in command transaction
toRoundDoc(record) -> RoundDoc;  projectFeed(records, sinceRound?) -> RoundDoc[]                          // viewer-independent; tests/tools
```
`Viewer` = `{kind: 'player', uid, playerId, isHost} | {kind: 'spectator', uid|null, isHost} | {kind: 'departed', uid, playerId, reason}`.

### 3.7 Change Feed (realtime): realized as view-doc listeners

Firestore listeners on per-viewer, already-redacted documents (LLD 2 section 9); no SSE endpoint.

**Responsibility.** Show connected clients a change as soon as it commits.

**Invariants.** (LLD 2 section 9.1)
- F1. **Only pre-redacted data**: viewer's own `views/{uid}` doc (or `views/spectator`) and immutable `rounds/{n}` docs public at resolution. No other game-data channel; the Projector writes these docs, so push never re-implements redaction.
- F2. Lossy by design: missing/duplicate/reordered snapshots harmless; each is a complete doc ordered by `version`.
- F3. Not required for correctness; fallback one-shot reads on open, focus, low-rate polling.
- F4. Read access: `views/{uid}` only by that uid; `views/spectator` by any signed-in user while spectators enabled; `rounds/*` by any signed-in user. Spectator access = capability by gameId, not membership (LLD 2 open question 2, LLD 3 section 3.2).
- F5. Views and round docs change only inside the command transaction, so a listener never sees uncommitted state.
- F6. Cross-doc consistency is eventual: a view saying round `n` is resolved without `rounds/n` shows a loading state.

**Interface.** Firestore `onSnapshot`/`getDoc` on `views/{uid}` or `views/spectator`, plus a `rounds` query ordered by `round`.

### 3.8 Notification Service

**Not built (M7).** Only the outbox rows it would consume, and the removal of a seat's subscriptions on reissue and deletion, exist.

**Responsibility.** Deliver "it's your turn" and daily reminders, max one visible per trigger, no game content leak. Push when **newly** waited-on; remind daily while waited-on, in waiting phases: WRITING (unfinished writers), SUBMITTING (non-judge non-submitters), JUDGING (judge).

**Owns.** Push subscriptions (per seat/game, max 5 devices) and per-(outbox row, recipient) delivery records.

**Trigger table** (LLD 6 section 9; max one notification per recipient per command; `WinnerPicked` merges into next `RoundOpened`/`GameFinished`).

| Event | Notified | Title |
|---|---|---|
| `WritingStarted` | players with cards to write | Time to write |
| `RoundOpened` (first and later) | non-judge players (activated late joiner included) | Your turn |
| `SubmissionsClosed` (all in or host closed) | judge | Time to judge |
| `JudgeChanged` | new judge ("Time to judge" if all cards in, else "You're judging"); old judge only if now owing a card ("Your turn") | |
| `PausedChanged{paused:false}` | players the game waits on | Game resumed |
| `WinnerPicked` | all seated, late joiners still writing included (non-judges merge into next `RoundOpened` as "Your turn") | Round result |
| `GameFinished` | all seated, including late joiners still writing | Game over |
| `GameEnded` (host ended) | all seated (writing, ready or active), also paused | Game ended ("The host ended the game.") |
| Daily reminder (`Reminder`) | players waited on in WRITING/SUBMITTING/JUDGING, plus late joiners still writing | Reminder |
| pause, `PlayerLeft`, `PlayerRemoved`, `PlayerJoined`, others | nobody | |

Paused sends nothing except `GameEnded` (all seated); copy is generic (no card text/names). A late joiner waited-on in WRITING is already in-app, no push.

**Invariants.**
- N1. **At most one visible notification per `(outbox row, recipient)`** (rare duplicate possible); pre-send delivery record prevents redelivery double-notify. A crash between provider acceptance and record update may resend once with same collapse key/tag: one notification shown, may alert twice.
- N2. Never card text or anything not already visible to recipient (payloads: ids and generic copy; client fetches content).
- N3. Reminders only to currently waited-on players (WRITING: unfinished writers; SUBMITTING: non-judge non-submitters; JUDGING: judge), **at most one per 24 h per `(player, game)`**, stopping on pause/finish/end.
- N4. Push failure never fails/delays a command (async, backoff retries; dead subscriptions pruned on unregistered/invalid token).
- N5. Email only for host sign-in links in v1 (gameplay.md: no email notifications to start).

**Interface.** (LLD 6 sections 2 and 9)
```
// consumes
onDomainEvent(row) -> void                                        // outbox trigger
registerSubscription(uid, gameId, fcmToken, deviceId?) -> void
unregisterSubscription(uid, gameId, fcmToken) -> void
```

### 3.9 Scheduler

**Not built (M7).** The sweep. `listWaitingOn` and `markReminded` are built.

**Responsibility.** Only time-based behavior: daily reminder sweep. No game timers, so it decides nothing about the game.

**Invariants.**
- T1. No game logic; never edits game fields itself. Only write is Engine `markReminded` via `Store.runCommand`, advancing reminder clock and recording reminder intent in outbox in one transaction.
- T2. Idempotent: two sweeps produce same notifications once (N1/N3); replayed `markReminded` key writes nothing.
- T3. Time enters Engine only via `ctx.now`, never ambient clocks inside `decide`; Scheduler and Notifications use an injected clock.

**Interface.** Hourly: `Store.listWaitingOn`, then `Store.runCommand(markReminded)` per due game; Notifications delivers the `Reminder` outbox row.

### 3.10 Moderation

**Responsibility.** Apply the host's profanity setting to user-supplied text (display names, card text, pitch-it).

**Invariants.**
- M1. Applied server-side at write time (`join`, `saveDraft`, `writeIn`, pitch), never only client-side. `writeIn` not built (M8).
- M2. Filter mode is a game setting; changes affect future writes, never existing cards (host can still `removeCard`).
- M3. Returns verdict + user-facing reason ("this word isn't allowed in this game").
- M4. Deterministic, local wordlist; no third-party call on the hot path, so card text cannot leak.

**Interface.**
```
check(text, kind: 'name'|'card'|'pitch', mode: 'on'|'off') -> {ok} | {ok:false, reason}
```

### 3.11 Deck Library (M10, in progress)

**Responsibility.** Any player keeps red cards in private decks and shares some into later games. Design: [LLD 8](./lld/08-deck-library.md). Built-in packs are not the library: they supply the red reserve and green deck. Contracts, Engine, Store, rules and all five deck/claim callables (`saveCard`, `editDeck`, `startClaim`, `previewClaim`, `claimCards`) are shipped (10.1–10.5), and the web bookmark controls, shared lazy saves listener and seat leave warning are shipped (10.6); the remaining web screens (claim/sort/share/deck screens), the privacy extension and e2e remain (10.7–10.10). Not built (M10): claim, sort, share and deck screens, privacy extension, e2e.

**Invariants.**
- D1. Decks belong to one account (email-link user), invisible to others.
- D2. Saved cards carry no authorship or game/player ids. A card held before claiming is private to the saving seat (LLD 8 section 6).
- D3. Shared cards pool like written ones, max 10 per player, and never reduce writing, so E5-E7 hold.

**Interface.**
```
saveCard(seat or host with live seat, gameId, text, saved) -> void
startClaim(seat or host, gameId) -> Ticket
previewClaim(account, ticket) -> text[]
claimCards(account, ticket, adds) -> void
editDeck(account, op) -> { deckId } on create; void otherwise
saveDraft(..., shared[]) -> void      // sharing is part of the draft
```

## 4. Cross-cutting contracts

### 4.1 Principals and roles

```
Principal = Host{hostId} | Seat{gameId, playerId} | Spectator{uid} | Guest
Role (per game, derived by Engine) = host | player | judge | spectator
```
The host also plays: both `host` and `player` in the same game, with a seat and hand (Q1).

### 4.2 Command envelope

```
{
  v,                     // wire contract major (LLD 5 section 2.6)
  gameId,
  idempotencyKey,        // client-generated UUID
  expectedVersion?,      // guard for user-seen state (required for the five round commands)
  type, payload
}
-> { ok: true,  version, view, draftSeq?, replay, sv }        // view: caller's fresh GameView; replay: idempotent; sv: contract version
 | { ok: false, reason: <typed enum>, version, detail?, retryAfterMs?, sv }
```
`expectedVersion` is required for five round commands (`pickWinner`, `confirmSubmission`, `writeIn`, `closeSubmissions`, `passJudging`): if the round changed under the user (e.g., host passed judging), reject `STALE`. Rejections are HTTP-success bodies; only gates (no auth, bad shape, `CLIENT_OUTDATED`) and infra failures are transport errors (LLD 5 section 1).

### 4.3 Error taxonomy

Typed, stable client-renderable codes (LLD 5 section 2.3): `NOT_AUTHORIZED`, `WRONG_PHASE`, `STALE`, `NOT_IN_HAND`, `ALREADY_SUBMITTED`, `ROOM_FULL`, `NAME_TAKEN`, `CONTENT_REJECTED`, `PAUSED`, `RATE_LIMITED`, `NOT_FOUND`, plus Engine `NOT_PLAYABLE`, `INVALID_ARGUMENT`, `VARIANT_UNAVAILABLE`. Optional `detail` from closed per-code set (no leak): `join_cap` (`ROOM_FULL`), `vote_cap` (`VARIANT_UNAVAILABLE`), `seat_revoked` (`NOT_AUTHORIZED`, removed/reissued seat). `CLIENT_OUTDATED` is a gate answer (`HttpsError` detail), not body reason. Rejections never reveal hidden state: failed `pickWinner` can't distinguish "no such card" from "card not in this round"; `removeCard` returns `NOT_FOUND` for unknown/never-shown cards.

### 4.4 Time

Only Scheduler and Notifications read wall-clock time. Engine receives `now` as input (history timestamps); no rule depends on it.

### 4.5 Observability

Structured logs keyed by `gameId` and `version`; never card text, display names beyond a hash, or tokens. Metrics: command latency and rejection rates by reason, version-conflict retries, push delivery success, reminder volume. Push delivery and reminder metrics: not built (M7).

## 5. External interfaces (sketch)

Illustrative; exact shapes in LLD 5. All client calls are Firebase callables; no custom REST API.

**Callables** (LLD 5 section 3)
```
command          { v, gameId, idempotencyKey, expectedVersion?, type, payload }     // every in-game command (section 4.2)
createGame       { v, idempotencyKey, hostName, settings? }  -> { gameId, roomCode, inviteUrl }
deleteGame       { v, gameId, idempotencyKey }               -> { deleting: true }          // a replay answers NOT_FOUND, which the client treats as success
joinGame         { v, target: {code} | {gameId}, displayName, idempotencyKey } -> { gameId, playerId, customToken, rejoinUrl }
lobbyInfo        { v, target }                               -> { joinable, playerCount? }  // pre-join, minimal; never returns the gameId
rejoin           { v, gameId, secret }                       -> { playerId, customToken }
spectate         { v, gameId }                               -> { available, vote }
registerPush / unregisterPush { v, gameId, fcmToken, deviceId? } // not built (M7)
reissueRejoinLink { v, gameId, playerId } -> { rejoinUrl };  signOutEverywhere;  listGamesByHost;  hostProfile
// host email sign-in is the Firebase SDK flow, not a callable
```
**Reads** (Firestore listeners, section 3.7)
```
views/{uid}  or  views/spectator      -> ViewDoc { schema, viewsRev, enabled, version, view: GameView | null, draftSeq?, draft? }
rounds  (ordered by `round`)          -> resolved RoundDocs  (the catch-up feed)
```
**Representative `GameView`** (LLD 2 section 4.2, LLD 5 section 2.5; what a player may see):
```
{ audience: 'player', gameId, version, phase, paused, settings, target, targetFrozen, writeCounts,
  you: { playerId, status, isHost, isJudge, turn, score, hand[], writeTarget, cardsLeft, powerUsage, yourSubmission?, myVotes },
  players: [{id, name, score, status, isHost, cardsLeft, departure, progress}],   // progress: saved/target counts while writing
  waitingOn: [playerId],                                   // top-level list, not per-player flag
  round?: { number, judgeId, green, phase, expected[], submittedBy: [playerId],     // who, not what
            reveal?: [{submissionId, text, pitch}] },                               // no owners
  resolved,                                                 // highest resolved round: fetch rounds/{n}
  winnerId?, awards?, host?: {...} }                        // no `result` object: history is in round docs
```

## 6. Key flows

**Submit and reveal (anonymity path).**
1. Player selects locally (no server state), confirms `confirmSubmission(cardId)`.
2. Engine checks E13, appends submission with owner recorded, emits `SubmissionConfirmed{playerId}`, bumps version.
3. Same transaction: Projector rewrites affected view docs; listeners fire, showing "N of M played" and *who*, not *what*.
4. Last submission (or host closes early): Engine emits `SubmissionsClosed`, fixes `revealOrder` (E10); Notifications pings judge. The ping is not built (M7).
5. Judge's view has `reveal[]` with opaque ids. `pickWinner` resolves round (E14), emits `WinnerPicked`, writes `rounds/{n}`; next views carry `resolved = n`, round doc has owners.

**Returning after two days.** Open link, stored seat session; view-doc listener returns current state, `rounds` query returns resolved rounds. No event replay (C2).

**Retry on flaky network.** Resend envelope; Store finds idempotency record, returns original result (E4).

## 7. Risks and mitigations

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Anonymity leak** via overlooked field, log, event log or notification | Single Projector path (V1); property tests (V2–V5); no authorship after pooling or from events/ids (E8); no card text in push/logs (N2, section 4.5) |
| R2 | **4-letter codes guessable**; open late joins admit strangers | Long unguessable invite token in shareable link; 72 h code window, rate-limited lookups (A4); no room lock (Q2), so token, window and rate limit are the gates |
| R3 | **Push unreliable**, especially iOS without installed PWA | Works without push (C4); onboarding prompts install; daily reminder; v1 accepted; revisit email if insufficient (Q4). Push, install prompt and reminder not built (M7). |
| R4 | **Lost seat token** (cleared storage, new phone) | Persistent personal rejoin link, host-reissuable (Q3, I2) |
| R5 | **Host absence stalls game** (accepted in gameplay.md) | Accepted v1; `hostId` indirection makes transfer a small later change |
| R6 | Lost updates under concurrent commands | S1/S2 single writer (lock + version assertion), plus idempotency |
| R7 | Abandoned games accumulate | Accepted (S5, Q6); host-initiated delete; revisit if storage cost matters |

## 8. Technology

Firebase backend (Firestore, Cloud Functions, Auth, FCM, Hosting) with a TypeScript React PWA; see [tech-stack.md](./tech-stack.md). Firestore rules cannot hide aggregate fields, so:
- Change Feed (3.7) is listeners on per-viewer, pre-redacted view docs (LLD 2 section 9.2 lists changed passages: F1, F4, C2, 3.6 interface, section 5 endpoints, section 6 flows, section 9 build order).
- Store interface is `runCommand` not `load`/`commit` (3.5); S1 is lock + version assertion.
- Identity uses Firebase SDK email-link flow and Auth custom tokens (3.3).

## 9. Suggested build order

0. **Platform** (LLD 0): Bun workspace, CI, emulator harness, Firebase projects, rules/indexes/TTL deploy. Everything lands on it.
1. **Engine + Projector + property tests** (no I/O): full ruleset incl. anonymity, runnable in tests.
2. **Store + API + Identity** with view-doc listeners: playable end to end.
3. **Deck Library** (M10).
4. **Production launch** (M9), no push, no optional variants other than pitch.
5. After launch: **Notifications + Scheduler** (M7) for practical async play; **variants** and **spectators / People's Choice** (M8). Independent.

## 10. Decisions and open questions

Resolved decisions (requirements; gameplay.md matches):

| # | Question | Decision |
|---|---|---|
| Q1 | Does the host also play? | Yes: seat and host role. |
| Q2 | Room lock | None for now; late joins stay open to anyone with the invite. |
| Q3 | Seat recovery | Personal rejoin link works until removal; host can reissue (rotates old link out). |
| Q4 | Players who deny push | Acceptable v1; revisit email if insufficient. |
| Q5 | Saved decks vs. writing | Players write the full count and may share up to 10 saved cards on top (LLD 8). |
| Q6 | Retention | Games persist until host deletes them. |
| Q7 | Cards written per player | 10 red, no green (pack supplies green). Shared saved cards are extra (LLD 8). A late joiner writes 10, or more if minimums need it. |
| Q8 | Profanity filter changes mid-game | Future writes only (M2). |
| Q9 | Playability minimum | `G_min = N × T`, `R_min = 7N + max(2N, 7)`; see section 3.4 "Playability minimums". |
| Q10 | Finished-game access | Readable with history/awards via same links until host deletes; spectators too. |
| Q11 | Notifications on every turn | Push when newly waited-on, any phase incl. WRITING ("write your cards"), new judge, unpause; daily reminder while waited-on (section 3.8; LLD 6). |
| Q12 | Leaver's score pile | Returns to green deck; points leave (E17). |
| Q13 | `removeCard` reach | Only a shown card (played into reveal or resolved round), refused if totals drop below playability minimums; `endGame` escapes (E5, LLD 1 section 8.6). |
| Q14 | Write-in cards after use | Stay in deck, indistinguishable from other cards (E8). |
