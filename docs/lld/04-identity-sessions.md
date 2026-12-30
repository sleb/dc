# Deep Cuts: LLD 4, Identity & Sessions (Firebase Auth)

Status: Built: principals, host and seat flows, rejoin and revocation, the `spectate` callable, room codes and limits (sections 1–13). Designed only: the spectator client and voting (sections 2, 7, 9, 12) (M8); redrive and push clean-up consumers (section 6) (M7); host sign-out in the web client (section 3) (no milestone); the Auth email-volume alert (section 3.3) (no milestone).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1), [02-view-projector.md](./02-view-projector.md) (LLD 2), [03-game-store.md](./03-game-store.md) (LLD 3). Specifies how callers become a `Principal`, host email-link flow, seat join/rejoin/reissue/revocation, spectators, room codes/invites, identity limits, threat model and tests. Builds on `seatUid`, `actorRole`, `runCommand` `meta`/`extraWrites`, `seats` doc, `identity` outbox topic and `deletions` job unchanged; conflicts at end. Keeps HLD I1-I5, A1, A4; new invariants ID1 onward. Code in `functions/src/identity/` (Admin SDK, Node 22); imports `@dc/engine` (`seatUid`) and `@dc/contracts`; Store access only via `runCommand`, `findByRoomCode` and its `seats` docs.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Custom claims | **One developer claim, `ep` (seat epoch), on seat custom tokens; no others.** Seat identified by uid (`seat:{gameId}:{playerId}`) plus `seats` check `ep` vs `seats/{playerId}.epoch` | uid binds `(gameId, playerId)`; player list is authority (I1); `ep` names seat rotation, so rotation kills older tokens, redeemed or not (ID16) |
| Seat session length | Until removal, reissue, or cleared storage. Custom token lasts 1 h as one-time ticket; session is refresh token | Q3, I2: link, not session, is durable credential |
| Seat revocation | Disable Auth user (disabled tombstone if never signed in), revoke refresh tokens, null secret hash. Auth users deleted by `deleteGame` cascade | Deleted user recreatable by live custom token (1 h); disabled cannot sign in |
| Immediate cutoff | `command` checks player list (Engine) **and** one `seats/{playerId}` read (`revokedAt`, token `ep` vs `epoch`, `auth_time` strictly after `notBefore`) per seat call | Closes 1 h ID-token window; `checkRevoked` per command costs latency/quota |
| Rejoin secret | 128 random bits, base64url (22 chars), HMAC-derived at join (repeatable retries), random at reissue | LLD 3 requires reproducible `join` writes across reruns |
| Secret storage | `SHA-256` with domain separation; no salt/pepper/slow hash | 128-bit uniform secret: offline guessing infeasible |
| Host sign-in | Client SDK `sendSignInLinkToEmail`/`signInWithEmailLink`; no email provider or Dynamic Links | tech-stack; Dynamic Links shut down, mobile-only |
| Same-device vs cross-device completion | Email in `localStorage` same device; otherwise ask again | Firebase pattern; never put email in continue URL |
| Multi-game devices | Named Firebase app `game-{gameId}` for seat/anonymous sessions; default app only host | One current user per Auth instance; second game must not sign out first/host |
| Room code | 4 consonants (LLD 3), valid at lookup **72 h** after creation and only while held (LOBBY, WRITING, PLAYING); never reveals `gameId` to `lobbyInfo` | "Short-lived convenience" (R2); section 8 |
| Invite | `{origin}/g/{gameId}`; same route with `#k={secret}` is rejoin link | tech-stack: game id is unguessable invite |

## 2. Principal model

### 2.1 Auth users and uids

| Principal | Firebase mechanism | uid | `firebase.sign_in_provider` | Created |
|---|---|---|---|---|
| Host | Email link | Firebase-generated, 28 chars (`hostId`) | non-`anonymous`, non-`custom` (email-link; only enabled provider) | first email-link sign-in |
| Seat | Custom token | `seat:{gameId}:{playerId}`, 5 + 20 + 1 + 10 = 36 chars (limit 128) | `custom` | lazily, at client's first `signInWithCustomToken` (LLD 3 6.2) |
| Host's own seat | Host email-link user | `hostId`; `players[].uid = hostId` | as host | with host |
| Spectator | Anonymous Auth | Firebase-generated, 28 chars | `anonymous` | client `signInAnonymously` |
| Guest | none | none | none | n/a |

- **uid ratification (resolves LLD 1 open question 15).** `seatUid(gameId, playerId) = "seat:" + gameId + ":" + playerId`; `gameId` is 20-char Firestore auto-id; `playerId` is `p_` + 8 lowercase RFC 4648 base32 chars (`a-z2-7`). Strict regex: `^seat:([A-Za-z0-9]{20}):(p_[a-z2-7]{8})$`.
- Only Functions runtime produces `seat:` uids (custom tokens, 6.2 tombstones); client providers generate 28-char uids, so no collision with seat uids or literal `spectator` doc id (LLD 2 3.4).
- **Host seat has no `seats` doc, secret, rejoin link or custom token.** Host returns by email link (I5); `PlayerLeft{hostPlayerId}` has no identity work (6.2).

### 2.2 Principal resolution (A1)

```ts
export type Principal =
  | { kind: "host"; uid: Uid } | { kind: "seat"; uid: Uid; gameId: GameId; playerId: PlayerId; authTime: number; ep: number }
  | { kind: "spectator"; uid: Uid } | { kind: "guest" };
const SEAT_UID = /^seat:([A-Za-z0-9]{20}):(p_[a-z2-7]{8})$/;
// principalOf(auth) pure; toActor(principal); mintSeatToken(uid, epoch) = createCustomToken(uid, {ep: epoch});
// assertSeatLive(db, p, gameId, now) checks gameId + seat doc and stamps firstSignInAt (details below).
```

- **`firstSignInAt`.** `assertSeatLive` stamps first seat call; `rejoin` too (5). Listener-only leaves null, so same-key join replay works until first seat call; key lives only in joining tab `sessionStorage` until response persists (4.1; threat table, open q19). Stamp only when literally `null` (absent left alone: replay refuses, fail closed; non-null never overwritten). Failed write logs `seat.stamp.error` (`gameId`,`playerId`; no secret/token) and lets call through (the alert). Outside tx; refusal writes nothing; concurrent first calls both write, later `now` wins.
- **`notBefore` strict, second-granular.** `auth_time` whole seconds; reissue/revocation set `notBefore = ceilToSecond(now)` (`Math.ceil(now/1000)`); sessions need `auth_time > notBefore`. Same-second fresh sign-in rejected once `seat_revoked`; within 3 s of own `signInWithCustomToken`, client waits 1 s, retries once with same still-valid correct-`ep` token before Gone (LLD 7).
- **Roles stay in Engine.** `command` passes `toActor(principal)` to `runCommand`; `actorRole` maps uid to `playerId` via `game.players[].uid` (host powers and host seat share identity, tech-stack 4); `Principal` has no roles (A2).
- **Callable `allow`** (`callable()` LLD 0 P12 gets `allow`, default signed in):

| Callable | guest | spectator | host | seat | Notes |
|---|---|---|---|---|---|
| `lobbyInfo`, `joinGame`, `rejoin` | yes | yes | yes | yes | pre-membership (`allow` contains `"guest"`) |
| `spectate` | no | yes | yes | yes | needs signed-in user for follow-up read |
| `command` | no | yes (`castVote`, reads) | yes | yes (after `assertSeatLive`) | Engine authorizes. `castVote` not built (M8). |
| `reissueRejoinLink`, `signOutEverywhere`, `createGame`, `listGamesByHost` | no | no | yes | no | host only |

- **Only developer claim `ep`.** Minted only via `mintSeatToken`; copied into each session ID token. Claims can't be revoked short of expiry, so nothing granting power goes in one; `ep` grants nothing and lets `assertSeatLive` reject earlier-rotation sessions (`ep !== epoch`), closing reissue race (5). Reissue increments `epoch`, killing pre-reissue custom tokens, redeemed or not. No `setCustomUserClaims`; `createCustomToken` only in `mintSeatToken` (lint, ID12).
- **App Check.** `enforceAppCheck: true` on every function. Tokens not replay-protected (`consumeAppCheckToken` needs per-call limited-use tokens costing reCAPTCHA assessments); section 9 counters are the control. Auth endpoints (`signInAnonymously`, `sendSignInLinkToEmail`, `signInWithCustomToken`) covered only after Identity Platform upgrade (13).

**Refusal half.** `liveSeats` (`functions/src/api/seatGuard.ts`) is `defaultSeatGuard` for every game-scoped spec. `NOT_AUTHORIZED` for: seat token for another game (before read), missing `seats/{playerId}`, `revokedAt` not literal `null` (set, absent or non-number such as `Timestamp`), uid mismatch, `ep` not `epoch`, `notBefore` absent/non-number/not strictly before `authTime`. All but cross-game carry `seat_revoked`; every body version `0`. One point read, no writes. Both time fields required (missing refused, not defaulted); every writer writes both. Same file holds stamp; `rejectingGuards` stays exported rollback lever.

## 3. Host flow

### 3.1 Sign-in

```ts
// apps/web contract (LLD 7 owns screens): sendSignInLinkToEmail with
// { url: `${location.origin}/host/finish?next=${encodeURIComponent("/host")}`, handleCodeInApp: true } (no email/Dynamic Links);
// keep email in localStorage for same device; on /host/finish signInWithEmailLink, clear email, replaceState(next).
```

- **No `requestHostSignIn`/`redeemHostSignIn` callables.** Client SDK sends/redeems; Auth generates/consumes code. HLD 3.3 calls realized by these SDK calls (open q1).
- **Dynamic Links (resolves LLD 0 open q9).** Not used. Web flow needs only authorized `url` and `handleCodeInApp: true`. Link points at Auth handler (`https://{authDomain}/__/auth/action`) redirecting to `url` with `oobCode`; code consumed only by `signInWithEmailLink`, so mail scanners don't burn it. Set `authDomain` to custom domain when available (13).
- **Same vs cross-device.** Same device finds email in `localStorage`; different browser (or installed iOS PWA vs Safari) prompts; wrong email fails `auth/invalid-email`. Email never in continue URL. **I3.** Single-use/short expiry are Firebase's; UI says "the link expires soon" and offers resend.
- **Host principal.** Verified email, neither anonymous nor custom (`principalOf`); only email link enabled at project (LLD 0 2).

**Proof.** Web side is LLD 7's. 4.4 proves SDK contract against Auth emulator `oobCodes`: send, fresh-client cross-device redeem, second redeem fails (I3), wrong email fails, continue URL has neither address nor `#k`. Emulator prints recipient/full link (12.2); test address random `host-<uuid>@example.test`.

### 3.2 Host profile, session, sign-out

- `hosts/{hostUid}` created lazily/idempotently by `ensureHostProfile(uid)`, called by `hostProfile`, `createGame`, `listGamesByHost` before work (`create()` ignoring `ALREADY_EXISTS`); original `createdAt` returned on concurrent loss. Fields `{ schema: 1, createdAt: number }`. Email not copied (HLD 4.5). The deck and claim callables (`saveCard`, `editDeck`, `startClaim`, `previewClaim`, `claimCards`) do not call it: `editDeck` never writes the `hosts/{uid}` profile document (its `create`/`delete` touch only nested `hosts/{uid}/decks/{deckId}` and `hosts/{uid}/deckMeta/count`).
- **Session persistence.** Firebase default IndexedDB on default app; refresh token never expires; signed in until `signOut`, revocation or cleared storage.
- **Sign-out.** `signOut(auth)` on this device. `signOutEverywhere` revokes refresh tokens for host uid: refresh stops at once, issued ID tokens live up to 1 h; idempotent. `deleteGame` compares `auth_time` with `getUser(uid).tokensValidAfterTime` (ID12). Auth emulator supports `revokeRefreshTokens` and advances `tokensValidAfterTime` (H12), proving callable/advance; real refresh-token rejection is staging smoke (`scripts/smoke.ts`), not a 4.4 row. Email-link sign-in is SDK's; no 4.4 path holds recipient address. The callable is built; no web control signs out (not built, no milestone).
- **Account lifecycle.** Cascade never deletes host Auth user (LLD 3 6.4); no self-service deletion v1. Same email → same uid; admin-deleted user gets new uid on sign-in and old games become unmanageable (`hostId` mismatch). Admin rule: don't delete host users with live games (open q9).

### 3.3 Email-link throttling and abuse (A4)

Client calls Firebase directly, so per-email cap on `sendSignInLinkToEmail` cannot be enforced by our code; per-IP cap enforced by `beforeEmailSent`. Controls, in order:
1. Firebase per-project quota and per-IP throttles on Auth endpoints (tech-stack 7).
2. After Identity Platform: App Check enforcement on Auth.
3. Client cooldown 60 s/send, 5 sends/hour/browser (UX only).
4. Alerting on Auth sign-in-email volume metric (LLD 0 `ops/`). Not built (no milestone).
5. `beforeEmailSent` enforces per-IP cap (`email_ip`, 20/h) via `limits.consume`, fails open on infrastructure errors; registered `us-central1`, listed in `exports.json`.

**Per-email cap unenforceable on pinned SDK.** `firebase-functions` 7.4.0 `beforeSendEmail` carries `ipAddress`, `userAgent`, `emailType` but **no recipient**; per-email `email_addr` bucket removed from §9/LLD 5 §7.3; only `email_ip` wired. Residual: Firebase quota/per-IP throttles; the LLD 0 alert is not built (no milestone). LLD 5 §8.1 has evidence and fail-open. Remaining abuse: third-party inbox spam with Firebase-branded sign-in email; accepted v1 (open q1).

## 4. Player join

### 4.1 Contract

```ts
interface JoinInput { target: { code: string } | { gameId: GameId }; displayName: string; idempotencyKey: string /* credential (K-C) */ }
type JoinResult =
  | { ok: true; gameId: GameId; playerId: PlayerId; customToken: string; rejoinUrl: string; version: number; replay: boolean }
  | { ok: false; reason: ErrorCode; version: number; detail?: string }; // NOT_FOUND, NAME_TAKEN, ROOM_FULL, CONTENT_REJECTED, WRONG_PHASE, RATE_LIMITED
```

`rejoinUrl = {APP_ORIGIN}/g/{gameId}#k={secret}`, only in this response body; wrapper never logs results (P19). Rejections follow LLD 5 `RejectionSchema`: `version` is aggregate version decided against where a game was read (`out.version`), else `0` (rate limit, unknown/expired code, key-lookup miss); wrapper adds `sv`.

- **Join `idempotencyKey` is a credential (K-C).** Until first sign-in a holder can replay join and receive custom token and rejoin secret. Client generates it, keeps only in `sessionStorage` until response persisted (secret stored, LLD 7), then deletes; never logged (logger redacts, LLD 5). Server stores only `keyHash = sha256(idempotencyKey)` (base64url, 43 chars, same form as `idemId`); join ledger doc id derives from it (Store `idemKey`), recovery index `joinIdem/{keyHash}`. Raw key only in-memory HMAC input (4.2), so DB read + leaked derivation key still cannot compute a secret.
- **`joinIdem/{keyHash}`** (top-level, server-only, rules deny all; LLD 3 owns row): `{ gameId, playerId, uid, createdAt, expiresAt }`, created in join tx as `extraWrites` beside seat doc, Firestore TTL on `expiresAt = createdAt + 7 days` (sixth TTL group). `expiresAt` is `Timestamp.fromMillis(createdAt + IDEM_TTL_MS)`, not number (TTL reads it); handler `now` sets both seat `createdAt` and `expiresAt`. `joinGame` reads it **before** room code, so same-key retry recovers committed seat after code expiry/release.
- **Replay only before first sign-in.** Replay (`joinIdem` or Store ledger replay) returns token and rejoin secret only while `seats/{playerId}.firstSignInAt == null`. After first sign-in (stamped by `assertSeatLive` or `rejoin`), replay returns `NOT_FOUND` no detail; use rejoin link.

### 4.2 Deterministic minting (LLD 3 5.5 and 6.2)

`runCommand` callback may rerun; `extraWrites` must be pure. Random-looking values derive from server key and client `(gameId, idempotencyKey)`, never drawn inside call:

```ts
const K = defineSecret("SEAT_DERIVATION_KEY"); // base64 text (13), 32 bytes or deploy bug
const key = () => { const b = Buffer.from(K.value(), "base64"); if (b.length !== 32) throw new Error("need 32 bytes"); return b; };
const mac = (label, g, k) => createHmac("sha256", key()).update(`${label}\0${g}\0${k}`).digest();
const derivePlayerId = (g, k) => "p_" + base32lower(mac("pid", g, k).subarray(0, 5)); // 40 bits→8 chars
const deriveSecret = (g, k) => mac("secret", g, k).subarray(0, 16).toString("base64url"); // 128 bits→22 chars
const hashSecret = (g, secret) => createHash("sha256").update(`dc-seat-v1\0${g}\0${secret}`).digest("base64url"); // no playerId (5)
```

- HMAC key makes secret unpredictable; still credential because replay before first sign-in returns it (4.1, ID19). Key in Secret Manager (`fn-runtime` only), bound only to `joinGame`, read at call time never import. `seat.ts` also holds `seatKeyFromText` (trim newline; canonical base64 44 chars/one `=`/round-trip, exactly 32 bytes else fails closed), `joinKeyHash`, `safeEqual`. Wrong length fails every `joinGame`. `mintSeatToken` is only `createCustomToken` call, `{ep}` only; only Auth failure (`auth/...`/`HttpsError`) → `unavailable` (LLD 4 4.4, LLD 5 6.5), other throws `internal`. Missing `serviceAccountTokenCreator` self-grant surfaces `auth/insufficient-permission` → `unavailable` until granted (LLD 0 6).
- **Hash choice.** 128 uniform random bits: at 10^12 guesses/s exhaustive 2^128 takes ~10^19 years, so salt/pepper/slow KDF (bcrypt/argon2: tens of ms per rejoin for no security) add nothing. SHA-256 because lookup is by hash (5), which salted/slow breaks. Domain prefix + `gameId` binding stop cross-game copied hashes; seat binding is doc location + `uid`.
- Same key = same join (`joinIdem` hit or ledger replay ST3 when racing past read); honest UUIDs collide negligibly. `playerId` collisions within a game (40 bits, ≤50 joins) ~10^-9; seat `create()` fails, Store maps `INVARIANT`, client retries new key.

### 4.3 Sequence

```mermaid
sequenceDiagram
    participant C as Client
    participant J as joinGame
    participant S as Store/Engine
    participant A as Auth
    C->>J: idempotencyKey (sessionStorage) + target/name (App Check)
    J->>S: consume limits; get joinIdem/{keyHash} BEFORE code
    alt hit: seat live/never signed in/hash ok
        J->>A: mint {ep:epoch}; reply replay:true + credentials
    else hit but signed in/rotated/revoked/departed
        J-->>C: NOT_FOUND (seat_replaced only rotated before sign-in)
    else miss
        J->>S: resolveCode (72 h); derive player/secret/hash; runCommand(join, extraWrites seat+joinIdem)
        alt rejected/deleting
            J-->>C: rejection (no writes) / NOT_FOUND
        else accepted
            J->>A: mint {ep:0}; reply token + rejoinUrl
            C->>A: signInWithCustomToken; store secret; delete key; replaceState; first command stamps firstSignInAt
        end
    end
```

### 4.4 Ownership, failure and retry

| Step | Owner | Failure | Result and recovery |
|---|---|---|---|
| Rate limit, `joinIdem` read, code lookup | Identity | counter exceeded; unknown/expired/released code (only on `joinIdem` miss) | `RATE_LIMITED` or `NOT_FOUND` (uniform, 8.3, `version: 0`); nothing written |
| Validate, name, room, moderation, add player | Engine in tx | any rejection | Typed rejection; **no ledger row, seat doc or Auth user** |
| Seat doc | Identity pure `extraWrites`, Store commits | tx aborts | Player/seat absent; retry safe (ID5) |
| Commit | Store | `UNAVAILABLE` after send | Same-key retry replays or applies once (ST3) |
| `createCustomToken` | Identity after commit | IAM/network | `unavailable`; seat exists, secret unknown until same-key retry hits `joinIdem/{keyHash}` (even after code expiry/release), re-derives secret, mints fresh token, if never signed in |
| Client `signInWithCustomToken` | Client | token >1 h | Client calls `rejoin` with stored secret (5) |

- **Orphaned Auth users.** Exist only after client sign-in post-commit. No live seat via: removed then redeemed pre-removal token (blocked by disabled tombstone, 6.2); game deleted (cascade covers LOBBY leavers, 6.3); **late redeem** of join token (1 h) after `purgeSeats` (left/game deleted within hour), recreating enabled user nobody purges. `assertSeatLive` refuses missing/revoked seat; views/seats deleted so no capability; user inert. Residual: one dormant user per late redeem (≤one per join in last hour before purge); no sweep (open q16).
- **No orphaned seats.** Lost response (closed page after commit) leaves lobby entry; same-tab retry fixes for 7 days (`joinIdem`/ledger TTL) even after code expiry; closing tab loses key. Host removes ghost; past TTL player rejoins or host removes. Accepted (open q6).
- **Replay.** Reads `seats/{playerId}`; `firstSignInAt !== null` → `NOT_FOUND` no detail (K-C; use rejoin link). Else re-derive hash vs `secretHash`; reissued/revoked → `NOT_FOUND` detail `seat_replaced` (ID6). Skips `runCommand`; seat doc + aggregate authoritative; `version` = aggregate current version; `replay: true`.
- **Code-target retry names own game.** `joinIdem` hit by code re-resolves code only to compare row `gameId`: live code for another game → `NOT_FOUND`; non-resolving code keeps blind replay (code may expire/release inside key window; seat still key's own). Comparison read is not an attempt; handler refunds `code_ip`.
- **Same-uid caveat.** `actor.uid` server-derived; unauthenticated `joinGame` never asserts uid; Engine check `actor.uid === seatUid(game.id, playerId)` (LLD 1 6) true by construction, guards bug not attacker.
- **Edge cases.** `expiresAt <= now` → `NOT_FOUND` no detail (TTL sweep, not boundary; miss would collide on seat `create`). Non-string `secretHash` → `seat_replaced`. Non-array partial `players` → `NOT_FOUND`, not `internal`. `firstSignInAt` only when literally `null`; absent refused by replay. `join.ts` writes seat + `joinIdem` in one `extraWrites` closure from `now`; ledger `idemKey` = `keyHash`; fresh join mints `{ep: 0}` after commit; replay paths use `replayJoin`.

```ts
// joinGame: read joinIdem/{keyHash} BEFORE code; hit → replayJoin; miss → resolveCode, derive player/uid/secret/hash,
// runCommand(join, extraWrites seats/{playerId} + joinIdem/{keyHash}); rejected/deleting/replay handled; fresh mints {ep:0}.
```

`SeatDoc = { uid, secretHash: string | null, createdAt, epoch, notBefore /* seconds */, revokedAt: number | null, firstSignInAt: number | null }`; `notBefore`/`firstSignInAt` added to LLD 3 fields. `JoinIdemDoc = { gameId, playerId, uid, createdAt, expiresAt: Timestamp }`.

### 4.5 Client session behavior

- After `signInWithCustomToken` SDK holds refresh token; ID tokens refresh hourly; custom token 1 h expiry irrelevant. Client stores `{gameId: secret}` (IndexedDB per game) to show "copy my link" and recover via `rejoin` if Auth user gone (Safari 7-day storage cap can clear both; link restores). LLD 7 tells players to save link (R4).
- Redeem/join calls `history.replaceState(null, "", "/g/{gameId}")`. Join `idempotencyKey` only in `sessionStorage` until response persisted (secret stored), then deleted; never IndexedDB/localStorage/URL/logs (K-C, LLD 7).
- **Second client (#111).** Seat CLI (`scripts/playtest.ts`, `docs/playtest-agents.md`) non-browser client of `joinGame`/`rejoin`/`command`: `joinGame` key written to state file before call, dropped after response persists, never printed; rejoin secret + refresh token in gitignored 0600 state file; revoked/reissued seats need explicit `rejoin`. `leave` in FINISHED returns `WRONG_PHASE`, treated like gone/revoked (removes state, exit 0, #117). `round` reads `games/{gameId}/rounds/{n}` (signed-in, rules-gated); no server surface. App Check token work bounded 5 s per token call (register/exchange/delete/cleanup listing incl. abortable `gcloud` header spawn); timeout aborts request/kills spawn. Register/exchange failure before callable (`join`/`view`/`round`/`command`/`rejoin`/`leave`) means not sent, no `--key` needed, state untouched (`leave` pending-join removal deferred; held-seat leave fails before removing state). `cleanup` has no callable; proceeding (`--seat`/`--state` or `--all --force`) removes seat state before bounded token listing; `cleanup --all` without `--force` refuses over state before token calls. Failed delete after result redacts debug token name/id/app id/project number, logs one `playtest:` warning `run cleanup to sweep it`; JSON/exit 0 stand; listing/delete failure redacted, exit 1. Tokens registered per invocation; `APPCHECK_DEBUG_TOKEN` overrides; cleanup sweeps.

**Seat lock.** Per-seat commands (except `leave --all`, `cleanup --all`, bare `cleanup`) hold `.playtest/<seat>.lock` (`v:1` JSON `v,pid,host,startedAt`, 0600, atomic `StateIO.create` temp+link); concurrent same-seat exits 1 `seat <seat> is in use by <pid>` (+ ` on <host>` foreign) before token/callable/state write, leaving state/lock unchanged. Dead same-host pid (`process.kill(pid,0)`, `EPERM` alive), malformed or unknown-version lock taken over; live/foreign refused. Takeover, `--force`, release and stale sweep use `StateIO.removeIf(path, expected)` (quarantine rename, verify, restore without overwrite on mismatch): changed content untouched/re-read, fresh live lock refused even `--force`; release only own lock; sweep leaves fresh live lock replaced between read/removal. `leave --seat`/`cleanup --seat` rely on that release; lockless `--all --force` variants conditionally remove only record read. `StateIO.create` removes temp on failure. `cleanup` sweeps stale/orphan locks + `.claim`/`.tmp` with dead pid or foreign-host record >5 min; never removes live owner temp/claim; leaves lock without state. `leave --all`/`cleanup --all` refuse if any state exists (exit 1, one `playtest:` stderr line naming each seat+game/pending, no stdout/token/callable, state/locks untouched) unless `--force` (proceeds, removes locks); `--force` on `--seat` overrides live lock; `--force` without `--seat`/`--all` (incl. `--force --state <path>`) usage error. State `v:1` 0600; lock no secret/token; 5 s bounds/redaction cover contention/refusal. Not proven: real two-process race on one `.playtest/`, network-FS locks; staging confirms multi-driver behaviour.

## 5. `rejoin(secret)`

```ts
interface RejoinInput { gameId: GameId; secret: string }
type RejoinResult = { ok: true; playerId: PlayerId; customToken: string } | { ok: false; reason: "NOT_FOUND" | "RATE_LIMITED"; version: 0 };
const RejoinInputSchema = z.object({ ...v, gameId: z.string().max(64).catch(""), secret: z.string().max(64).catch("") }); // malformed → ""; uniform NOT_FOUND (ID10)
// rejoin: wrapper consumes rejoin_fail_ip/game BEFORE lookup (ID11); shapeOk; query seats by secretHash; check not revoked/hash match;
// check game player SEATED/uid/deleting; mint {ep: seat.epoch}; re-read seat (ID16) reject revoked/hash/epoch change;
// stamp firstSignInAt if null; every failure awaits limits.fail(ip)+limits.fail(game) then NOT_FOUND version 0.
```

- **Lookup without a name.** Link carries only `gameId` + secret; seat found by equality on `secretHash` in that game's `seats` (automatic index; LLD 3 doesn't exempt). Timing leaks nothing; `timingSafeEqual` is defense in depth.
- **No existence leak (ID10).** Unknown game, wrong secret, revoked seat, rotated secret, departed player, malformed input, deleting game return identical `NOT_FOUND` (`version: 0`, deliberate exception) and status. Malformed wrong type/missing field: wire schema `z.unknown()` (LLD 5) so wrapper cannot produce `invalid-argument`; handler maps shape failures to `NOT_FOUND`. Every failure awaits counter write. Rate limits uniform existing/non-existing (keyed on claimed `gameId`).
- **What rejoin changes.** Token mint plus at most one seat write (`firstSignInAt` if null): no version bump, no view write (PJ10); `notBefore` untouched so **other devices stay signed in**. Only reissue (6.1) and removal (6.2) end sessions. Works in FINISHED/ENDED (Q10) while seat not revoked.
- **Reissue race (ID16, closed by K-B).** Rejoin matching old hash before reissue mints old-`ep` token. Post-mint re-read discards most; reissue after re-read leaves token redeemable, but old `ep` makes `assertSeatLive` reject `seat_revoked`, like any pre-rotation token (redeemed or not, even if `auth_time` passes `notBefore`). Listener `views/{uid}` denied too: LLD 3 view rule compares token `ep` with `seats/{playerId}.epoch` (open q20 resolved).
- **Brute force.** 2^128 secrets; limits (9) cap cost/noise. **`rejoin_fail_game` DoS (item 25, accepted).** Per-game failure counter (30/h, 15 min lock) keyed on claimed `gameId`; invite holder locks `rejoin` 15 min with 30 bad secrets; joins/commands/live sessions unaffected. Accepted: invite is entry credential, effect short/cosmetic; hashing secret in key would allow validity probing. Client shows retry-after copy (LLD 5).
- **Implementation.** `rejoin.ts` seams `RejoinStore` + injected mint (V1-V4 unit). `.catch("")` maps malformed/10 KB to `""` → uniform `NOT_FOUND`; non-object body lacks `v` → `CLIENT_OUTDATED` (HTTP V1, V14). No `gameIdOf` (guard `seat_revoked` breaks uniform body). `rejoinLimits` keys claimed `gameId` sliced 64 (ID15), IP on `ipHash`; malformed `gameId` → `""` bucket. `firstSignInAt` only when literally `null`, awaited (failure fails call). Not proven by unit: real custom-token signing and post-re-read rotation (K-B covers commands, view rule reads; 1 h open-listener residual accepted).

```mermaid
sequenceDiagram
    participant C as New device
    participant R as rejoin
    participant F as Firestore/Auth
    C->>R: /g/{gameId}#k=secret; {gameId,secret} (App Check)
    R->>R: wrapper consumes limits before lookup
    R->>F: seats where secretHash==H(gameId,secret)
    alt failure (malformed/no match/revoked/not seated/deleting/rotated during mint)
        R-->>C: await fail counters; NOT_FOUND version 0
    else match
        R->>F: check seated; mint {ep:epoch}; re-read seat; stamp firstSignInAt if null
        R-->>C: customToken → C signs in same uid, stores secret, replaceState
    end
```

## 6. Lifecycle: reissue, leave and remove, delete

### 6.1 Host reissue

```ts
// reissueRejoinLink({gameId,playerId}) → {rejoinUrl}: tx auth game/seat (NOT_AUTHORIZED not host/deleting, NOT_FOUND not
// seated/missing/revoked); new random secret; update secretHash, epoch increment(1), notBefore: ceilToSecond(now);
// after commit revokeRefreshTokens(uid) (ignore auth/user-not-found), then clearSeatPush(db,gameId,uid).
```

- **Reissue before first sign-in.** Auth user lazy (2.1) may not exist; `revokeRefreshTokens` `auth/user-not-found` treated as success (no sessions; epoch bump kills unredeemed old token); callable returns new link. Existing users revoked; other Auth error fails callable (retry rotates again). `reissue.ts`; pure `rotationPatch(gameId, now, secret)` = `{secretHash, epoch: 1, notBefore: ceilToSecond(now)}`; consumes `reissue_uid` 30/h. Not proven by emulator: 1 h open-listener residual, real refresh-token revocation (staging smoke).
- `clearSeatPush(db, gameId, uid)` exported by LLD 6 push module, runs after commit (not inside: ST2); deletes seat's registered devices so reissued-out sessions stop pushes; new sessions re-register. Not an Engine command (LLD 1): no version bump, events or view write (PJ10). Reads aggregate for authorization (short lock; commands queue tens of ms).
- **Effects.** Old link stops at once (hash replaced). Existing sessions die: `revokeRefreshTokens` stops refresh; `assertSeatLive` rejects on next command any wrong `ep` or `auth_time` not after `notBefore`. Pre-reissue custom tokens (join, replay, racing `rejoin`) carry old `ep`, so later-redeemed sessions rejected too. Listener opened with still-valid ID token can keep reading `views/{uid}` up to 1 h (rules can't check revocation), accepted v1. Session redeemed after reissue from pre-reissue token cannot read at all: LLD 3 view rule checks `ep` against `seats/{playerId}.epoch` (open q20 resolved).
- Legit player signs in with new link on every device; host delivers out of band. **Host learns new secret and can act as that player**; host trusted with `removePlayer`, `passJudging`, `closeSubmissions`; wider than gameplay.md (open q4). Retry rotates again (not idempotent by design: each call fresh link; last wins). Players copying own link is client-only: `{origin}/g/{gameId}#k={stored secret}`; server can't reproduce secret from hash.

### 6.2 Leave and remove (revocation)

Triggered by `topic: "identity"` outbox rows for `PlayerLeft`, `PlayerRemoved` (LLD 3 8). Consumer derives uid from event, needs no roster.

```ts
// identityOutbox = onDocumentCreated("games/{gameId}/outbox/{rowId}", retry: true) → handleIdentityRow(db, gameId, rowId)
// Exported hand-off (C-IDHANDOFF): identity rows only, skip processedAt!==null; PlayerLeft/PlayerRemoved → revokeSeat;
// then set processedAt (only L4). revokeSeat: assert uid===seatUid; update seat {revokedAt: ?? now, secretHash:null,
// notBefore: ceilToSecond(now)}; updateUser disabled (or createUser disabled tombstone); revokeRefreshTokens; log auth.revoke.
```

- Steps individually safe, whole idempotent; crash re-delivers trigger (at-least-once) or hourly redrive (LLD 3 8, LLD 6), which calls `handleIdentityRow(db, gameId, rowId)` for each unprocessed `identity` row past threshold. L6 `redriveOutbox` (hourly) imports `handleIdentityRow`; never calls `revokeSeat` directly. Trigger/function in `revoke.ts`; deployed trigger has `retry: true`. Uid not `seat:{gameId}:{playerId}` fails invariant before writes. `processedAt` written after effect (crash re-delivers); hourly redrive is M7. `seats/*`/`outbox/*` doc already deleted by cascade (Firestore `NOT_FOUND`) is completed no-op, never retry (ID18). Not proven by emulator: disabled user's real sign-in refusal (staging smoke), M7 redrive. The hourly redrive is not built (M7).
- **Two consumers, one `processedAt` writer.** L4 (revocation) reads `identity` rows and alone writes `processedAt`; L6 (push cleanup) uses own fields (`notifDoneAt`, `notifAttempts`, `poisonedAt`; LLD 3 `OutboxRow`); neither gates the other. L6 is not built (M7).
- **Revoked-seat errors.** Refused command/read carries `NOT_AUTHORIZED` detail `seat_revoked` (added to `DETAIL_BY_CODE` by LLD 5) for Gone screen. `assertSeatLive` uses detail for `revokedAt !== null`, missing seat doc, `ep !== epoch`, `auth_time <= notBefore`.
- **Deletion vs disabling.** Task text (HLD, tech-stack 4) says "delete the Auth user"; a deleted user could be recreated by `signInWithCustomToken` with a token minted up to 1 h before removal, reopening tombstone and `rounds`. Disabled users cannot sign in; cascade deletes them (6.3). Cost ≤50 dormant users per game until deletion, budgeted by tech-stack 10 (open q3).
- **Departing player's own client.** Receives tombstone view (LLD 2 4.3), must `signOut` its `game-{gameId}` app and may `signInAnonymously` to follow spectator doc. Removed player wanting back joins fresh: new `playerId`, uid, secret. Following the spectator doc is not built (M8).

### 6.3 `deleteGame` hand-off (LLD 3 6.4 stage `identity`)

```ts
export interface IdentityPort {
  /** Idempotent. Deletes given seat uids of one game; unknown success. Throws IdentityPurgeError on failure. */
  purgeSeats(i: { gameId: GameId; uids: Uid[] }): Promise<{ requested: number; deleted: number }>;
}
// purgeSeats filters `seat:${gameId}:` + SEAT_UID, chunks deleteUsers at 1000, logs auth.purge.partial, throws on failure.
```

- **Which uids (C-SEATS).** `identity` stage passes UNION of `job.seatUids` (`players[].uid` minus `hostId`, including removed/departed non-LOBBY players) and every uid in `games/{g}/seats/*`. LOBBY leavers' records are deleted (LLD 1), so their `seats/*` docs (revoked, disabled tombstone) identify them; `seats` survives until `history` stage so union catches/purges them. Deleting invalidates refresh tokens (no separate revoke); seat docs go with `history` after.
- At 50-join cap (LLD 1 open question 9) one call suffices; loop makes 1000 limit irrelevant. Resumable: failed stage reruns whole call; second run deletes nothing.
- **Implementation.** Store `IdentityPort` + `identity` stage passing union (emulator fake `delete.test.ts` I32; host seat row proves exclusion). `purgeSeats` (`accounts.ts`) logs `auth.purge.partial` via `safeLog`, throws `IdentityPurgeError`; deployed `deletionRunner` is `delete.ts`. Integration proves LOBBY leaver tombstone purged, host survives, collections empty after `done` (V21). `deleteGameBody` answers `NOT_AUTHORIZED` if host Auth record gone (`auth/user-not-found`, not 500) and `NOT_FOUND` for Store `accepted` arm (ledger replay).

### 6.4 Seat and host summary

| Event | Seat doc | Auth user | Sessions |
|---|---|---|---|
| `join` | created with hash, `epoch: 0`, `firstSignInAt: null`; `joinIdem/{keyHash}` created | created lazily by client | tokens carry `ep: 0` |
| first seat call or rejoin | `firstSignInAt` stamped once | untouched | join-key replay ends |
| rejoin | untouched apart from stamp | untouched | others stay valid |
| reissue | new hash, `epoch+1`, `notBefore=ceilToSecond(now)` | refresh tokens revoked (skipped if user absent) | old sessions and every pre-reissue custom token rejected on next command (`ep` mismatch) |
| leave, remove | `revokedAt`, `secretHash=null` | disabled (tombstone if absent), tokens revoked | commands rejected at once, listener reads end at tombstone or 1 h |
| `deleteGame` | deleted by cascade | deleted by `purgeSeats` | gone |
| host sign-out everywhere | n/a | host tokens revoked | `deleteGame` rechecks |

## 7. Spectators

**Not built (M8).** The web flow (anonymous sign-in and the `spectate` call) and `castVote`. The callable, the spectator doc and its rule are built.

- **Flow.** Client opens `/g/{gameId}` with no seat session, calls `signInAnonymously` on `game-{gameId}` app, `spectate({ gameId })`, then `onSnapshot(views/spectator)`.
- **`spectate` callable** (`{ gameId } -> { available: boolean; vote: boolean }`): signed-in non-guest, per-IP limited. One `games/{gameId}` read; `available = !deleting && settings.spectators.enabled`, `vote = available && variants.peoplesChoice && spectators.vote`. Grants **nothing**: access is rule `signedIn() && resource.data.enabled == true` on `views/spectator` (LLD 3 3.1). Jobs: rate limit, clean answer without `permission-denied` round trip, post-removal fallback (LLD 2 4.3). Unknown game returns `{ available:false, vote:false }` like spectators off (ID10). `spectate.ts` no `gameIdOf`, consumes `spectate_ip` 60/h; missing/partial doc or `store.deleting` → `{available:false, vote:false}`. Client copy/named-app behaviour are LLD 7's.
- **`enabled` flag** owned by Store: next command after host toggles it rewrites doc (LLD 3 3.2). Finished games keep `enabled` as set, so spectators read history/awards (Q10) until `deleteGame`.
- **Vote dedupe.** Engine keys votes `s:{uid}` (LLD 1 8.8): one anonymous uid = one vote per round; clearing storage mints a new vote. HLD's "weak" tier by design. Spectator `castVote` limited 60/h/uid (9); cap is Engine `MAX_VOTES` (`vote_cap`, resolved: LLD 1 open q9). With `spectators.vote` on, a seated player can vote anonymously for own card or twice; E16 weak by design (threat table item 3).
- **Garbage.** Spectators are anonymous users, one per browser profile. On Identity Platform enable **automatic cleanup of anonymous accounts** (30 days inactivity); returning cleaned-up client signs in again, earlier votes stay in `votes[]` unchangeable. Seat users never touched (ID13). Finished-game spectators allowed/unlimited; after `deleteGame` views deleted first (LLD 3 6.4), so `get` is missing and rule denies.

## 8. Room codes and invites

### 8.1 Format and allocation (coordination with LLD 3 6.1)

- Alphabet `BCDFGHJKLMNPQRSTVWXZ`, length 4, 160,000 codes, normalized upper case, whitespace stripped. Allocation, collision retry, one-live-game-per-code are LLD 3's (ST8). Identity adds validation/lookup.
- **Lookup (`resolveCode`).** One `get` of `roomCodes/{code}` via `findByRoomCode`; returns `gameId` only if doc exists **and** `now - createdAt <= CODE_WINDOW_MS` (72 h param). `findByRoomCode` normalizes/validates with `RoomCodeSchema` and returns `{gameId, createdAt}` (or null) with no window; `resolveCode` checks window itself. Past window doc stays until release but lookups ignore it; host shares link. Invite links never expire. Host code refresh needs Store change (open q5).
- **Invite.** `inviteUrl = {APP_ORIGIN}/g/{gameId}`; same path with `#k=` is rejoin link. Client dispatches on fragment: `k` present → `rejoin`, stored session → open game, neither → join form for this `gameId`. Code resolution and `lobbyInfo`/`joinGame` are 4.5 (Player join).

### 8.2 `lobbyInfo`

```ts
interface LobbyInput { code: string } | { gameId: GameId }
type LobbyResult = { joinable: false } | { joinable: true; playerCount: number };
```

- Returns `{ joinable: false }` for unknown, malformed, expired, released, full, finished, ended or deleting game. "Full" = Engine's two `ROOM_FULL` paths: 10 seated **or** `totalJoins >= MAX_TOTAL_JOINS` (LLD 5 8.2 `join_cap`). `playerCount` counts **seated** players (same as `listGamesByHost`). Invalid room code is a miss, not `invalid-argument`; structurally wrong `target` is validation error. With `CODE_LOOKUP_ENABLED=false`, code lookup is `NOT_FOUND` (kill switch) and refunds `code_ip`/`code_code` (no lookup) so NAT is not locked out after switch returns; normal miss keeps charge. Invite lookups work. Wrong-code and full-room deliberately indistinguishable (UI: "Check the code. The game may also be full."). Actual join still yields `ROOM_FULL` once code hit proven by lookup.
- Never returns `gameId`, host name, phase or player name. Code never leads to game id except through `joinGame`, which gives a seat/id only after Engine accepts join. Cost: one `roomCodes` get, plus one aggregate get only on hit. `join.ts` `lobbyInfoBody` applies `CODE_WINDOW_MS` (default 72 h) and kill switch before any read, refunds `code_ip` on live code hit, returns same `{ ok: true, joinable: false }` for every not-joinable cause; switch refunds both buckets, `joinGame` disabled path refunds `code_ip`. Wire schemas in `@dc/contracts`/`CALLABLES`; body never carries `gameId`.

### 8.3 R2 guessing analysis

Assume `L` live codes (games created last 72 h, not finished), `p = L / 160,000` per uniform guess, expected guesses to first hit `160,000 / L`. Per-IP limit: **30 `lobbyInfo` or code-`joinGame` lookups/hour, 1 h lockout** (9). Per LLD 5, `code_ip` **counts misses and refunds hits**: live-code lookup refunded, so 30/h bounds misses, not legitimate use; ten people joining one game don't exhaust it. Table bounds misses per IP.

| Scenario | Expected guesses to any live game | Time at 30/h, one IP | With 100 IPs |
|---|---|---|---|
| `L = 50` | 3,200 | 107 h | 1.1 h |
| `L = 200` | 800 | 26.7 h | 16 min |
| `L = 1000` | 160 | 5.3 h | 3.2 min |
| One specific game (`L` irrelevant, 1 of 160,000) | median 110,900 | 3,700 h (154 days) | 37 h |

- A 4-letter code is **not a secret** against multi-IP attacker (HLD R2); stops casual/single-IP guessing and practical specific-game targeting, not random-game safety. Q2 (no room lock) leaves invite+rate limits as gates; mitigations: (1) 72 h window bounds live `L`; (2) per-IP/code/game counters, 15 code joins/h/game; (3) global miss alert (`rate.limited` + miss rate >300/min) and `CODE_LOOKUP_ENABLED=false` kill switch (`lobbyInfo`/code joins `NOT_FOUND`, invites work); (4) host removes stranger (E17); no hands/drafts/owners exposed (V2-V5). Invite links (`gameId`, 62^20 ≈ 2^119) not enumerable; 60/h only bounds cost.
  1. 72 h window bounds `L` to recent games, ending exposure of old games without host action.
  2. Per-IP/code/game counters (9); per-game code joins capped 15/h so floods can't fill 10 seats and next hour reopens.
  3. **Global miss alert** (`rate.limited` events plus lookup-miss rate over 300/min) and kill switch `CODE_LOOKUP_ENABLED=false` → `lobbyInfo`/code joins `NOT_FOUND`, invite links work.
  4. Stranger who joins can be removed by host (E17), cannot see hands, drafts, submission owners (V2-V5).
- Invite links (`gameId`, 62^20 ≈ 2^119) not enumerable; per-IP 60/h only bounds cost.

## 9. Rate limits and App Check per callable

Counter mechanism (`rateLimits/{kind}_{key}`, fixed window, lockout, `expiresAt` TTL) is LLD 5's. Identity limits:

| Callable | Counter key | Limit | On exceed | App Check |
|---|---|---|---|---|
| `lobbyInfo` (by code) | `ipHash` (`code_ip`) | 30 misses/h (hits refunded, LLD 5) | `RATE_LIMITED`, locked 1 h | required |
| `lobbyInfo` (by code) | code | 120/h | `RATE_LIMITED`, 15 min | required |
| `lobbyInfo` (by `gameId`) | `ipHash` | 60/h | `RATE_LIMITED`, 1 h | required |
| `joinGame` (by code) | `ipHash` (`code_ip`) | 30 misses/h, shared with `lobbyInfo` (hits refunded) | `RATE_LIMITED`, 1 h | required |
| `joinGame` | `ipHash` | 20 joins/h | `RATE_LIMITED` | required |
| `joinGame` | `gameId` | 15/h by code, 40/h by invite | `RATE_LIMITED` | required |
| `joinGame` | `keyHash` | none (`joinIdem/{keyHash}` and ledger dedupe; raw key keys nothing) | n/a | n/a |
| `rejoin` | `ipHash` | 10 **failures**/h | locked 1 h | required |
| `rejoin` | `gameId` (claimed) | 30 failures/h | locked 15 min (only attacker knowing valid `gameId` can trigger) | required |
| `spectate` | `ipHash` | 60/h | `RATE_LIMITED` | required |
| `reissueRejoinLink` | `hostUid` | 30/h | `RATE_LIMITED` | required |
| `signOutEverywhere` | `hostUid` | 5/h | `RATE_LIMITED` | required |
| host sign-in email | per email, per IP | Firebase-managed (3.3) | Auth error | after Identity Platform |
| anonymous sign-in | per IP | Firebase-managed | Auth error | after Identity Platform |
| `command` (`castVote`, spectator) | `uid` | 60/h | `RATE_LIMITED` | required. Command not built (M8). |

- Client IP is **last** `X-Forwarded-For` entry, walked back by `TRUSTED_HOPS` (gen2 appends observed address; leftmost client-supplied). Socket address never fallback; missing header or excess hops is unresolved: per-IP buckets skipped, `ip.unresolved` logged (LLD 5 7.2, `api/ip.ts`). IPv6 reduced to `/64`, hashed twice: `keyHash(RATE_LIMIT_HASH_SALT, "ip", ip)` is builder `ipHash` (32 hex), counter id hashes that with bucket kind (double HMAC), so neither counter nor log has raw address. Limits sized for ten people joining from one Wi-Fi in an hour.
- Counters never store code, game id or IP in clear text (LLD 0 P19; docs keyed by hash).
- Failures count after work (`rejoin`; `limits.fail` awaited on every rejection path before response); successes and failures count before it (`lobbyInfo`, `joinGame`).

## 10. Threat model

| Threat | Impact | Mitigation | Residual |
|---|---|---|---|
| **Stolen rejoin link** | Control of one seat, not host | Reissue rotates secret, bumps `epoch`, kills refresh tokens, rejects old sessions and pre-reissue tokens next command (`ep`, ID7, ID16); removal revokes | Up to 1 h listener reads on open ID token (later sessions denied by view rule `ep`, q20); thief acts before host notices |
| **Reissue/rejoin race** | Rejoin racing reissue returns old-secret token | Post-mint re-read; old `ep` rejected by `assertSeatLive` (K-B) | Commands none (closed); listener reads above |
| **Leaked join `idempotencyKey`** | Replay returns seat token + rejoin secret | Key only in `sessionStorage` until response persisted, then deleted; never logged; stored only as `keyHash`; replay credentials only while `firstSignInAt == null`, then `NOT_FOUND` (ID19) | Holder replaying commit→first seat call gets seat; needs joining tab storage |
| **Shoulder-surfed/leaked room code** | Stranger joins as new player | 72 h window, rate limits, host removal, no hand/author exposure | Accepted by Q2 |
| **Link in history/referrer/logs** | Secret disclosure | Fragment not sent to servers/`Referer`/logs; client `replaceState` strips; Hosting `Referrer-Policy: no-referrer`; no body logging; service worker never caches/logs fragment | URL history may hold link before scripts run; equal to chat link |
| **Link preview bots** | Could fetch link | Fragment not in HTTP; page inert on GET without JS | None |
| **Shared device** | Next user sees seat | Session per-game app storage; "Leave this device" calls `signOut`, deletes stored secret; seat stays | Player responsibility; host can reissue |
| **Host email compromise** | Attacker is host | Email-link only, single-use links, `signOutEverywhere`, `deleteGame` rechecks `tokensValidAfterTime` | Mailbox owner is host; no recovery beyond mailbox (R5 accepted) |
| **Spectator-identity voting** (item 3) | Anonymous session votes for own card/repeats | `castVote` per-uid limit, `MAX_VOTES` cap; People's Choice never affects scoring | **E16 weak by design.** Own-card exclusion keys on `p:` only; anonymous uids free; award cosmetic; host can disable `spectators.vote` |
| **Rejoin lockout by invite holder** (item 25) | `gameId` holder locks `rejoin` 15 min | Counters keyed on claimed `gameId`; joins/commands/live sessions unaffected | Accepted (5) |
| **Malicious spectator** | Spam votes; read public data | Rules expose only spectator doc and `rounds`; per-uid limits; vote cap | New anonymous uid = new vote; removed player as spectator can vote own card |
| **Removed player replays old token** | Continued commands/reads | Player-list check + `assertSeatLive` `revokedAt` immediate; user disabled so no new tokens; live custom token cannot sign in; tombstone view | Listener reads end at tombstone or 1 h ID-token expiry |
| **Cross-game uid reuse** | Use game A seat in B | uid embeds `gameId`; `assertSeatLive`/Engine reject other game (ID2); rules compare uid per view doc | None |
| **Brute-force rejoin/enumeration** | Seat takeover; learn games exist | 128-bit secret; uniform failures; per-IP/game counters (ID10, ID11) | None material |
| **Anonymous/custom-token farming** | User growth, cost | Firebase per-IP throttles; Identity Platform cleanup; join/10-seat caps; purge on delete | ≤50 dormant users/game |
| **Host impersonating player after reissue** | Host sees hand | Host trusted; documented | Open q4 |
| **Derivation key leak** | Secrets for known `(gameId, idempotencyKey)` computable | Key in Secret Manager bound only to `joinGame`; raw keys never stored (`joinIdem`/ledger only `keyHash` ids; HMAC takes raw key) | Rotating key invalidates in-flight join replay only; stored hashes verify |
| **Database read of `joinIdem`** | Learn `(gameId, playerId)` joined by key hash | Server-only, rules deny all (ID-R4); hash of 122-bit UUID irreversible; 7-day TTL | None material |

## 11. Invariants

HLD I1-I5, A1, A4 map as follows; new invariants ID1 onward.

| # | Invariant | Mechanism | Tests |
|---|---|---|---|
| **I1** | Seat credential valid for exactly one `(gameId, playerId)` | Strict uid parse (2.2); `assertSeatLive` gameId; Engine resolves uid | ID2, cross-game replay |
| **I2** | Tokens high-entropy, hashed, revocable; removal revokes | 128-bit secret, SHA-256 (4.2), `revokeSeat`, cascade | ID4, ID8 |
| **I3** | Host links single-use, short-lived | Firebase email-link (3.1) | Second redeem fails |
| **I4** | Display names unique per game | Engine `join` (`NAME_TAKEN`) | Rejected join leaves no seat |
| **I5** | No path from seat to host power | Only verified-email non-custom `host`; no claim setter; `ep` grants nothing; host seat no secret | ID12 |
| **A1** | Every request resolves to one principal or is rejected | `principalOf` total; unknown provider throws; explicit `allow` | ID1 |
| **A4** | Join/sign-in rate-limited per IP and code | Section 9 | ID11 |

| # | New invariant | Mechanism | Tests |
|---|---|---|---|
| **ID1** | `principalOf` maps every token to one kind or rejects; `guest` only where `allow` contains `"guest"` | Pure function + `allow` | Unit table; lint `allow` on every callable |
| **ID2** | Seat acts only in game embedded in uid | gameId check; strict regex | g1 seat on g2 rejected; other uid shapes rejected |
| **ID3** | Seat accepted only if exists, `revokedAt === null`, `ep === epoch`, `auth_time > notBefore` (strict; `notBefore = ceilToSecond(now)` at reissue/revocation), plus Engine player-list check | `assertSeatLive` | Old-token command after reissue/remove rejected; equal `auth_time` rejected; `ep` one below rejected; missing `ep` rejected |
| **ID4** | Rejoin secret never persisted/logged clear; only in `joinGame`/`reissueRejoinLink` responses and URL fragment | Hash-only storage; log allowlist; wrapper skips bodies | P19 sentinel; `SeatDoc` has no secret field |
| **ID5** | Seat doc exists iff player record exists (until revocation/deletion); no Auth write before join commits | `extraWrites` in join tx; mint after commit; Auth user by client | Fault injection before/at commit/mint |
| **ID6** | Join idempotent: same key → same `playerId`, secret, hash, one player/seat, also after code expiry/release; replay after rotation/revocation never stale secret | HMAC derivation; `joinIdem` before code; `replayJoin` hash check | Join twice; expired code; reissue replay `seat_replaced` |
| **ID7** | After reissue old secret fails `rejoin`, old sessions fail commands, new secret works, no Engine state/view changes | Rotation transaction (6.1) | Version/view `updateTime` unchanged; old/new credentials |
| **ID8** | After `PlayerLeft`/`PlayerRemoved`: seat revoked, user disabled/tombstone, refresh tokens revoked, rejoin fails; idempotent; host untouched | `revokeSeat`; missing seat no-op | Twice; pre-removal sign-in fails; host leave no Auth effect |
| **ID9** | `purgeSeats` deletes only `seat:{gameId}:*` for that game, never host/other game; idempotent; 1000 chunks; throws on failure | Prefix/regex filter; failure count | Mixed list; 2,500 uids; forced failure retried |
| **ID10** | Failures indistinguishable for `rejoin` (unknown/wrong/revoked/rotated/departed/deleting/malformed), `lobbyInfo` (unknown/expired/released/full/finished), `spectate` (unknown/disabled) | One shape per endpoint | Byte-for-byte body/status table |
| **ID11** | Limits consumed before lookup/Auth; lockouts `RATE_LIMITED` | `limits.consume` first | N+1th limited; hashed keys |
| **ID12** | Only claim is `ep` on seat tokens; host-only callables require host; `deleteGame` rejects host session older than `tokensValidAfterTime` | Lint bans `setCustomUserClaims` and `createCustomToken` outside `mintSeatToken`; `allow` | Lint; decoded token only `ep`; revoked host `deleteGame` rejected |
| **ID13** | Anonymous spectators get at most read access to `views/spectator` and `rounds`; votes dedupe by uid | Rules (LLD 3 3.3 rows 3, 8-11); key `s:{uid}` | Rules matrix + Engine tests |
| **ID14** | Room codes resolve only within 72 h and only to games holding them; `lobbyInfo` never returns `gameId` | `resolveCode` window; response type | Clock 71/73 h; type test |
| **ID15** | Identity logs only `gameId`, `playerId`, hashed IP, counts: no secrets/tokens/keys/emails/names/fragments | `log.ts` allowlist (LLD 0 9) | P19 sentinel scan |
| **ID16** | No pre-reissue token yields a `command`-accepted session or `views/{uid}` read: tokens carry `ep`, reissue bumps `epoch`, `assertSeatLive` rejects `ep !== epoch`, LLD 3 rule denies mismatched `ep`; `rejoin` re-reads after mint and `NOT_FOUND` on changed hash/`epoch`/`revokedAt` | `mintSeatToken`; epoch check; post-mint re-read | Hooks before/after re-read; unredeemed pre-reissue token same; ID-R6 |
| **ID17** | `identity` stage purges union of `job.seatUids` and all `seats/*` uids (LOBBY leavers); only inert late-redeem orphans survive | C-SEATS union; missing seat refused | LOBBY leaver tombstone gone; late-redeem `seat_revoked` |
| **ID18** | `handleIdentityRow(db, gameId, rowId)` idempotent, writes `processedAt` only for `identity` rows, sole `revokeSeat` entry for trigger/redrive; `reissueRejoinLink` calls `clearSeatPush` only after commit | Exported function; L6 redrive imports | Twice/redrive one revocation; fault before `processedAt`; L6 `notifDoneAt` separate |
| **ID19** | Join `idempotencyKey` credential: never stored (only `keyHash` in `joinIdem`/ledger id) or logged; replay returns token/secret only while `firstSignInAt == null`, then `NOT_FOUND` no detail; stamped by `assertSeatLive`/`rejoin` | `replayJoin`, `joinIdem` in tx, stamp 2.2/5 | Replays after first `command`/second-device `rejoin` are `NOT_FOUND`; raw key absent |
| **ID20** | Identity rejection body satisfies LLD 5 `RejectionSchema` (`version`: Engine version for join rejections, else `0`; always `0` for `rejoin`); every `rejoin` rejection awaits counter write | Handlers (4.4, 5) | Schema fixtures; awaited counter |

## 12. Tests

### 12.1 Unit (`bun test functions/src/identity`)

`principalOf` table (custom tokens with/without `ep`, non-integer `ep`); `assertSeatLive` table (`ep` equal/one below; `auth_time` equal/one above `notBefore`); `mintSeatToken` passes exactly `{ ep }`; uid regexes; derivation determinism/distinctness across labels; `hashSecret` vectors; `safeEqual`; code normalization; `joinLimits`/`rejoinLimits` key builders contain no raw IP.

### 12.2 Integration (Auth + Firestore + Functions emulators, Node bundle, LLD 0 P9)

| Coverage | Assertions / invariants |
|---|---|
| Join/retry/replay/race | Seat + Auth uid created, token signs in, `views/{uid}` works; four rejections leave no seat/ledger/Auth user, carry `version`; unknown code/rate limit `version:0` (I4, ID5, ID20). Fault before mint: same-key retry `replay:true`, same player/secret, one seat, 7-day `joinIdem` (even after code expiry/release; ID6, ID19). Replay after first sign-in/`rejoin` → `NOT_FOUND` no detail; race one seat/loser replay; raw key absent from docs/logs, ids derive `keyHash` (ID4, ID15, ID19); join→reissue→retry `seat_replaced` (ID6) |
| Rejoin | Second device same uid, first valid, no view/aggregate write, stamp if null; all failure/malformed shapes identical `NOT_FOUND version 0`, never `invalid-argument` (ID10); counter awaited (ID20) |
| Reissue | Old secret/ID token fail, pre-reissue unredeemed token signs in then first `command` `seat_revoked` (`ep`), new secret works, `version` unchanged (ID7, ID16); before first sign-in swallows `auth/user-not-found`; existing refresh tokens revoked; same-second retry after 1 s succeeds |
| Remove/leave | Outbox row processed; seat revoked, user disabled, pre-removal token sign-in fails, commands rejected, tombstone readable only by that uid; never-signed-in tombstone blocks sign-in; host leave no Auth effect (ID8) |
| Purge/deletion | `purgeSeats` excludes host/foreign uids, chunks, idempotent, reruns after fault (ID9); LOBBY leaver tombstone purged via `seats/*` union; late redeem `command`/view denied (ID17); deployed `identityOutbox` trigger from real `removePlayer` (V20), deployed `deletionRunner`, collections empty after `done`, signed-out host refusal (V21); reissue before/after post-mint re-read (ID16); `handleIdentityRow` replay no-op, `processedAt` only L4 (ID18) |
| Spectator/cross/limits/codes | Anonymous sign-in, `spectate`, `views/spectator` enabled/disabled, `castVote` `s:{uid}` replace (ID13); g1 seat on g2 `command` rejected (ID2); each section 9 row trips at N+1, hashed keys (ID11); 71 h code resolves, 73 h not, uniform `lobbyInfo` (ID10, ID14). `castVote` replace: not built (M8). |
| Host email/suites | Emulator `oobCodes`: same-page/cross-device redeem, second fails (I3), wrong email fails, clean URL; `ensureHostProfile` idempotent; emulator prints recipient/link documented/not sentinel, random address. Suites `join.test.ts` J12-J20, `limits.test.ts` J21, `rejoin.test.ts` V13-V15, `reissue.test.ts` V16-V19, `revoke.test.ts` V20, `delete.test.ts` V21, `spectate.test.ts` V22, `game.test.ts` V23; emulator reuses `auth_time` so V18/demo delete Auth user (test-only); P19 literals scanned by `bun run test:integration:logs` |
| Disabled-user/sentinel | Emulator asserts disabled/tombstone (V20) but not second sign-in; staging probe (mint, sign in, disable, second sign-in must fail, delete) = `scripts/smoke.ts` signer-gated probe run by `deploy-staging`; **unproven in emulator**. No secrets/tokens/emails/names in emulator logs (ID4, ID15) |


### 12.3 Security rules (extends LLD 3 section 3.3, same `rules-test/` harness)

Add principals `seatOther` (`seat:g2:pA`, provider `custom`) and `anonB` (anonymous). Rows:

| # | Resource | Allowed |
|---|---|---|
| ID-R1 | `games/g1/views/seat:g1:pA` | `get` by `seatA` only; `seatOther` (same player id, other game) denied |
| ID-R6 | `games/g1/views/seat:g1:pA` after reissue (`seats/pA.epoch` 1) | `get` by `seat:g1:pA` session with `ep: 1` only; pre-reissue token (`ep: 0`) or no `ep` denied (LLD 3 rows 4, 21; open q20) |
| ID-R2 | `games/g1/views/spectator` (enabled) | `get` by `anonB`, `spec`, any signed-in; not `anon0` |
| ID-R3 | `games/g1/seats/pA` | none, including `seatA`, `host` |
| ID-R4 | `roomCodes/ABCD`, `rateLimits/*`, `deletions/*`, `joinIdem/*` | none |
| ID-R5 | Principal token uid `spectator` | denied on `views/spectator` when `enabled: false` (LLD 3 row 20) |

**Rules matrix.** `rules-test/matrix.ts` has `seatOther` (`seat:g2:pA`, `ep: 1`) and records trace: 4 → ID-R1, 21 → ID-R6, 8 → ID-R2, 20 → ID-R5. `seatOther` denied on `games/g1/views/seat:g1:pA`; `seatA`/`seatAold`/`seatAnoEp` cells prove epoch/uid match.

### 12.4 End to end (Playwright)

Join by code, close tab, reopen (session persists); rejoin link in second context (both live); host reissues (first context signed out on next command, "ask the host" screen); host removes (tombstone, spectator fallback); second game on same browser doesn't sign out first (named apps). Spectator fallback: not built (M8).

## 13. Required setup and items for LLD 0

| Item | What | Where in LLD 0 |
|---|---|---|
| Auth providers | Email link + Anonymous only; authorized domains `web.app`, `firebaseapp.com`, preview hosts, custom domain | section 2 |
| Identity Platform upgrade | Blaze (free tier covers scale, confirm); enable **anonymous-account auto-cleanup** and **App Check for Auth** | section 2 + walkthrough |
| Auth email sender/action URL | Custom sender domain + `authDomain` before launch; SPF/DKIM | walkthrough step 4 + checklist |
| `fn-runtime` roles | `roles/firebaseauth.admin` (`createUser`, `updateUser`, `revokeRefreshTokens`, `deleteUsers`, `getUser`); `serviceAccountTokenCreator` self-grant + `iamcredentials.googleapis.com` | section 2 |
| `SEAT_DERIVATION_KEY` | 32 random bytes base64 text, 32-byte check (wrong length fails `joinGame` closed); out of band; bound only to `joinGame`; emulator dummy, deploy needs real (V11) | section 7 secrets |
| Existing secrets | `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT` | section 7 |
| Function params | `APP_ORIGIN` per env, `CODE_WINDOW_MS` default 72 h, `CODE_LOOKUP_ENABLED` default true; read at call time | section 7 params |
| `callable()` options | `allow: Principal["kind"][]` default signed-in (`"guest"` on three pre-membership callables); no body logging | P12 |
| Hosting headers | `Referrer-Policy: no-referrer` all paths in `firebase.json` | section 4 |
| `exports.json` | 15 names (identity: `joinGame`, `lobbyInfo`, `rejoin`, `spectate`, `reissueRejoinLink`, `deleteGame`, `identityOutbox`, `deletionRunner`, `createGame`, `hostProfile`, `listGamesByHost`, `beforeEmailSent`) | section 4 |
| `beforeEmailSent` | Blocking function `us-central1`; per-IP `email_ip` only (no recipient in event); fail open, log `email.guard.error`; register on Identity Platform after first staging deploy | section 11 |
| Firestore TTL | `joinIdem` on `expiresAt` (sixth group, LLD 3) | TTL list |
| Identity probe | `scripts/smoke.ts` signer-gated probe with `SMOKE_IDENTITY_SIGNER` (`fn-runtime`): custom token fresh `smoke-<uuid>` `{ep:0}`, IAM `signBlob` keyless, sign in web API key, assert `ep==0`, disable (`accounts:update`), prove fresh sign-in `USER_DISABLED`, delete `finally`. Needs `ci-deployer` `roles/iam.serviceAccountTokenCreator` on `fn-runtime` (`provision-staging.sh iam`, `verify-staging.sh` V8); unset skips; binding/variable operator actions | section 11, `scripts/README.md` |
| Metrics | `auth.join`, `auth.rejoin`, `auth.reissue`, `auth.revoke`, `auth.purge.partial`, `rate.limited`; alert revoke retries >5 and global lookup-miss rate | section 9 |

## Open questions / conflicts

1. **HLD 3.3 vs Client SDK. Partly resolved (issue #41).** No host sign-in callables; SDK sends/redeems link. `beforeEmailSent` lacks recipient → per-email cap **not enforceable**; only `email_ip` applied; residual accepted (§3.3, LLD 5 §8.1).
2. **Renames:** `resolveSession`/`issueRejoinLink`/`revoke` → `principalOf`/`assertSeatLive`/`reissueRejoinLink`/`revokeSeat`/`purgeSeats`.
3. **"Delete the Auth user" on removal. Resolved (issue #43).** Disable/tombstone + revoke; delete only in `deleteGame` cascade (live token could recreate for 1 h); ≤50 dormant users/game.
4. **Host can read reissued secret** (exceeds gameplay.md host powers/E9); claim-once link rejected for retry-safety. Open product decision; cheap alternative: tell players.
5. **Room code expiry/refresh.** LLD 3 releases at FINISHED/ENDED/delete; 72 h lookup window here. Host "new code" needs Engine + Store change (not proposed v1); `lobbyInfo` shape drops `gameId`.
6. **Lost join response past TTL** leaves unknown-secret seat; host removes. 7-day retries work after code expiry (K-C); "never signed in" marker not built.
7. **LLD 1: host cannot re-take seat** (`join` needs `actor.uid === seatUid`; host uid `hostId`); workaround second identity via `joinGame` in `game-{gameId}` app; `takeSeat` not requested.
8. **LLD 3 `seats` fields:** adds `notBefore`, `firstSignInAt`, nullable `secretHash`; `epoch` is claim `ep`. LLD 3 owns `joinIdem/{keyHash}` (server-only, TTL, deny-all); `command` adds one `seats` read outside tx.
9. **Host account lifecycle.** No self-service deletion; admin-deleted host orphans games; needs runbook or export/delete flow.
10. **iOS PWA/email links.** Opens Safari not installed PWA; optional host custom-token flow not designed.
11. **`rawRequest.ip`/shared IPs.** Confirm client IP behind Google front end + household tolerance at first staging deploy; limits are params.
12. **Identity Platform cost. Resolved (issue #9):** first 50,000 MAU free for Email/Anonymous; anonymous not counted with auto-cleanup on ([pricing](https://cloud.google.com/identity-platform/pricing)); applied on staging (V6); no `listUsers` sweep.
13. **App Check replay protection** (`consumeAppCheckToken`) not adopted: limited-use tokens add latency/quota an attacker can exhaust.
14. **Event payloads:** `PlayerLeft{playerId}`, `PlayerRemoved{playerId}`, `seats/{playerId}` for every non-host player.
15. **Hosting fan-out:** `Referrer-Policy: no-referrer` and `game-{gameId}` named app are asks of LLD 0/7.
16. **Late-redeem orphans (B3):** inert enabled user after `purgeSeats`; missing seat refused; sweep not built.
17. **Identity hand-off (C-IDHANDOFF). Resolved (issue #43):** `handleIdentityRow` exported for trigger/L6 redrive; `reissueRejoinLink` calls L6 `clearSeatPush`; `processedAt` single-writer (L4); L6/LLD 3 must name these.
18. **`rejoin_fail_game` lock and spectator-identity voting:** accepted (5, threat table).
19. **Join key replay window (K-C):** resolved; residual session with no seat call open until `firstSignInAt`; `beforeSignIn` stamping not built.
20. **Reissue/rejoin race. Resolved (K-B + LLD 3 view rule):** commands closed by `ep`/strict `auth_time > notBefore`/epoch bump; seat view rule checks `ep == seats/{playerId}.epoch` (extra billed read); 1 h already-open listener residual remains (6.1).

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 0 Platform | Setup/IAM list (13), log events/counters, secret/param names, `diag` probe extension, exports, Hosting `Referrer-Policy` ask | `callable()` `allow`/`guestOk` + no body logging; `fn-runtime` `firebaseauth.admin`; Identity Platform upgrade; `SEAT_DERIVATION_KEY`; Auth email-link/custom-token emulator harness (P9) |
| 1 Engine | Ratified `seatUid` (`seat:{gameId}:{playerId}`, alphabet `a-z2-7`); `playerId`/`hostPlayerId`/`hostId` minting; uid-to-player rule; revocation from `PlayerLeft`/`PlayerRemoved` | `join` check `actor.uid === seatUid(...)`; events carry `playerId`; `castVote` key `s:{uid}`; vote cap request (LLD 1 open q9); conflict 7 host seat for future `takeSeat` |
| 2 Projector | Stable uid across rejoin/reissue; `spectate`→`views/spectator`; tombstone-compatible revocation; host seat doc keyed `hostId` | No uids/secrets in views (PJ7); tombstones for removed players; `enabled` on `views/spectator` |
| 3 Store | `findByRoomCode` consumer with 72 h window; pure `extraWrites` creating `seats/{pid}`; `meta.playerId`; `IdentityPort.purgeSeats`; `identity` outbox consumer + `revokeSeat`; `seats` additions (`notBefore`, `firstSignInAt`, nullable `secretHash`, `epoch` as `ep`); `joinIdem/{keyHash}` via `extraWrites`; `idemKey = keyHash` | `runCommand` `meta`/`extraWrites`/replay (ST2); `deletions` `identity` stage calls `purgeSeats` with union non-host `seatUids` + all `seats/*` uids (C-SEATS); `identity` outbox rows with `playerId`; seats rules server-only; `roomCodes.createdAt`; `joinIdem` row, deny-all, TTL `expiresAt` (sixth group) |
| 5 Command API & contracts | `Principal`, `principalOf`, `toActor`, `assertSeatLive`; zod shapes `JoinInput/Result`, `RejoinInput/Result`, `LobbyInput/Result`, `reissueRejoinLink`, `spectate`; errors (`NOT_FOUND` uniform; `NOT_AUTHORIZED` detail `seat_revoked`); section 9 limits | Rate limiter keyed as 9; `command` calls `principalOf` then `assertSeatLive` before `runCommand`; per-uid `castVote` limit; `GUEST_OK` allow-lists; `code_ip` misses/refunds hits; `idempotencyKey` hashed at boundary, logger-redacted; `rejoin` schema `z.unknown()`; `RejectionSchema.version` (`0` when no state read); `command` passes `now`; `createGame`/`listGamesByHost` call `ensureHostProfile`; never log identity bodies |
| 6 Notifications & Scheduler | `identity` topic ownership (ignore `notify`), exported `handleIdentityRow(db, gameId, rowId)` redrive hook, optional tombstone sweep (conflict 3), `pushSubs` keyed seat uid | Don't write `processedAt` on `identity` rows (own `notifDoneAt`); hourly redrive calls `handleIdentityRow`; export `clearSeatPush(db, gameId, uid)`; `auth.revoke` retry alerts |
| 7 Web Client | Named app `game-{gameId}` for seats/anonymous, default host; join/rejoin/email-link flows (3-5); fragment stripping; stored per-game secret + "copy my link"; `rejoin` recovery; sign-out clears storage; tombstone→spectator fallback | App Check on every named app; secret never in path/query/log; handle `RATE_LIMITED`/uniform `NOT_FOUND`; join key only `sessionStorage` until response persisted then deleted/never logged; on `seat_revoked` within 3 s of fresh sign-in wait 1 s, retry once; explain codes expire, links don't |
