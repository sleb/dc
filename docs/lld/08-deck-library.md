# Deep Cuts: LLD 8, Deck Library

Status: Built: contracts, engine, store, rules, callables and web bookmarks (sections 2–8). Designed only: the other web screens, end-to-end run, privacy extension and playtest (sections 3, 7, 9, 10) (M10).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD 3.11), [LLD 1](./01-game-engine.md) (engine), [LLD 3](./03-game-store.md) (store), [LLD 4](./04-identity-sessions.md) (identity), [LLD 5](./05-command-api-contracts.md) (contracts) and [LLD 7](./07-web-client.md) (web). Screens: [mockups](../mockups/m10-decks.html).

Players keep red cards in private decks and bring some of them into later games: an in-joke that only one group understands is saved once and reused with that group.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Who owns decks | Any player. Joining and playing stay account-free; an email-link sign-in is needed only to keep cards | The right deck may be a guest's, not the host's |
| Account | The email-link user of LLD 4 (`principal.kind === "host"`), whether or not they ever host; no new provider | One sign-in flow and one principal |
| What can be saved | Any red card the player wrote, holds or saw played. The server does not check which | A player can type any text into their own deck, so a check protects nothing and would need card provenance |
| Saving in a game | Held against the seat, claimed into decks later | Checking email mid-round would stop the game |
| Sharing into a game | Optional, at most 10 cards per player (`SHARE_CAP`), on the writing screen, on top of the 10 new cards | New cards stay at least half of the written deck |
| Transport of shared cards | Card texts in the player's draft; the server never reads a deck on behalf of a game | A shared card is moderated and pooled exactly like a written one; no cross-identity call |
| Game deck | New and shared cards shuffled together, then the pack's red reserve, then the discard pile | No new pool and no new deal rule |
| Deck privacy | Owner only; cards are plain text with no author, game or player id | D1, D2 (HLD 3.11) |

The earlier finished-game deck-import seam (LLD 1 section 13) was never built; the library replaces it.

## 2. Data

```ts
// @dc/contracts (deck.ts): private, owner-readable
interface DeckDoc  { name: string; cards: string[]; createdAt: number; updatedAt: number }  // hosts/{uid}/decks/{deckId}
// @dc/contracts (deck.ts): per seat per game
interface SavesDoc { cards: string[] }                                                     // games/{gameId}/saves/{uid}
// functions/src/deck/editDeck.ts: server only
interface DeckCountDoc { count: number }                                                   // hosts/{uid}/deckMeta/count
// functions/src/store/types.ts (uses firebase-admin Timestamp): server only
interface ClaimDoc { gameId: GameId; uid: Uid; expiresAt: Timestamp; claimedBy: Uid | null } // claims/{lower-case hex sha256(ticket)}
```

- `hosts/{uid}` keeps its path and name for every account (`ensureHostProfile` creates it on first use). Renaming it buys nothing. The counter guard `hosts/{uid}/deckMeta/count` is a nested document, not the host profile: `editDeck` never calls `ensureHostProfile`.
- `DeckCountDoc` (`hosts/{uid}/deckMeta/count`) is the server-only per-host deck counter and create/delete guard. `editDeck` `create` and `delete` read and write it in the same transaction as the deck, so concurrent creates conflict and retry even under optimistic transactions where a collection query would not conflict with a phantom insert; deletes decrement it (floor 0). An absent or malformed counter is seeded from the existing decks collection count (so pre-existing or seeded decks are included) and the transaction still writes the counter, serializing concurrent creates.
- A card's identity inside a deck is `cardKey(text)`: NFC, trimmed, whitespace collapsed, lower-cased. It lives in `@dc/contracts` (`deck.ts`). It is deliberately weaker than Moderation's `nameKey` (no leet fold), so near-spellings stay separate cards. Adding a card whose key is present does nothing.
- Caps (`@dc/contracts` limits): `MAX_DECKS` 20, `MAX_DECK_CARDS` 500, deck name `TEXT_LIMITS.name`, card `TEXT_LIMITS.card`, `MAX_HELD_CARDS` 100 per seat, `SHARE_CAP` 10. Wire ids and bounds (`@dc/contracts` `deck.ts`): `DeckIdSchema` is 20 alphanumerics, `TicketSchema` is opaque and bounded 1..`WIRE_TEXT_MAX`, and every card/name/list string at the edge is bounded by `WIRE_TEXT_MAX`/`MAX_DECK_CARDS`/`MAX_HELD_CARDS`/`MAX_DECKS` (LLD 5 section 3.3).
- `SavesDoc` has no source, card id or timestamp.
- A claim ticket is 16 random bytes as base64url (22 chars). The claim document id is the lower-case hex SHA-256 of the ticket, unsalted and with no domain separator; only that hash is stored at `claims/{hash}` with `{gameId, uid, expiresAt, claimedBy}` and the raw ticket is never stored or logged.
- `claims` expire after 7 days and join the TTL groups (LLD 3 section 2.1); the claim callables also fail closed at `now >= expiresAt` and on any malformed claim document.

**Rules.** `decks`: owner `get`/`list`, no client writes (as LLD 3 section 3.1 already states). The `deckMeta` counter is server-only, denied to every client by the `firestore.rules` catch-all (`match /{document=**}`, LLD 3 section 3.1): the non-recursive `hosts/{hostUid}` match covers only the profile and its `decks` subcollection. `saves/{uid}`: `get` by that uid only, with the same seat-epoch check as `views/{uid}`, no `list`, no writes. `claims`: deny all.

**Deletion.** The cascade (LLD 3 section 6.4) has a `saves` stage immediately before `aggregate`. Hosts' `decks` and unexpired `claims` rows are never touched by it; a claim whose game is gone answers `NOT_FOUND` and expires by the 7-day TTL.

## 3. Saving and claiming

### 3.1 Holding a card

`saveCard {v, gameId, text, saved}` (seat, or host with a live seat: the game's player entry with the host uid, not left or removed; otherwise `NOT_AUTHORIZED`). One transaction: refuse a missing or deleting game (`NOT_FOUND`), then add or remove `text` in `saves/{uid}` (a seat uses its seat uid, a host saves under its host uid), matched by `cardKey`. Allowed in every phase, including FINISHED and ENDED. No aggregate change, no version, no event, no view fan-out; rejections carry `version: 0`. The text passes `check(text, "card", "off")` (length and characters only; the cleaned text is stored) and a new card over `MAX_HELD_CARDS` is `INVALID_ARGUMENT`; a duplicate add or an absent remove writes nothing. The game's filter applies if the card is later shared. Spectators cannot save; a seat token for another game is refused by the seat guard, and a guest is unauthenticated.

The client listens to its own `saves` doc to draw bookmark state: one shared lazy listener per session (LLD 7 section 7).

A player who leaves or is removed loses their seat session (LLD 4 section 6), so unclaimed cards are lost with it. The **seat** leave confirm says so when that seat's saves list is non-empty; a seated host saves under its host uid and can still `startClaim` as game host without a live seat, so the host leave confirm does not warn.

### 3.2 Claiming

**Not built (M10).** The email link, claim screen and confirm on the web. The three callables are built.

A claim needs two identities (the seat that holds the cards and the account that receives them), and the email link may open in a browser that has no seat session. A one-time ticket joins them.

| Callable | Principal | Effect |
|---|---|---|
| `startClaim {v, gameId}` | seat or game host | Returns a random 128-bit (16-byte base64url) ticket; stores `{gameId, uid, expiresAt, claimedBy: null}` at `claims/{lower-case hex sha256(ticket)}` |
| `previewClaim {v, ticket}` | account (`host`) | Returns the current held texts from `saves/{claim.uid}` |
| `claimCards {v, ticket, adds: [{deckId, cards}]}` | account (`host`) | One transaction: add chosen held cards to the caller's decks, remove only those texts from `saves/{claim.uid}`, set `claimedBy` |

- The ticket travels in the email link's continue URL, `/host/finish?next=/decks/claim#t={ticket}` (encoded). Already signed in: the client calls `startClaim` on the seat app and goes to the claim screen.
- A claim never happens without the confirm on the sort screen, which lists the cards. So a link carrying someone else's ticket cannot silently put cards in a deck.
- `startClaim` accepts a live seat (the pipeline seat guard) or the game's host (`game.hostId === uid`), in any non-deleting phase. The host needs neither a live seat nor held cards. It runs one transaction over the game and the new claim document (never saves), so a concurrent delete conflicts, retries and answers `NOT_FOUND`; a missing or deleting game is `NOT_FOUND`; a non-host account or another game's seat is `NOT_AUTHORIZED`; a guest is unauthenticated.
- `previewClaim` and `claimCards` read the claim and game first: an unknown, expired (`now >= expiresAt`), malformed, missing/deleting-game or other-account-claimed ticket is one byte-identical `NOT_FOUND` (`version: 0`, no `detail`, no echoed values). The game existence/non-deleting check precedes the claimed-by check, so a gone game is `NOT_FOUND` even for the same account. A same-account claimed ticket still previews the current live held list in stored order (malformed saves read as empty).
- `claimCards` is one transaction over the claim, game, `saves/{claim.uid}` and each unique target deck `hosts/{callerUid}/decks/{deckId}`. A same-account repeat returns `{ok:true}` with no writes and ignores `adds`; another account's claimed ticket is `NOT_FOUND`. Requested cards match the current held list by `cardKey`, and the stored cleaned held text is used; an unheld text rejects the whole call `INVALID_ARGUMENT`; a missing or other-account deck is `NOT_FOUND`. Duplicate `deckId` entries apply in order with the atomic `MAX_DECK_CARDS` cap; a changed deck preserves `name`, `cards` and `createdAt` and updates `updatedAt`. Only the claimed texts are removed from `saves/{claim.uid}`; the claim's `claimedBy` is set; aggregate, version, events and views do not change. Duplicate and empty `adds` are allowed; an empty `adds` consumes the ticket without touching saves. Rejections carry `version: 0`; cards typed by hand go through `editDeck`.

## 4. Decks

`editDeck {v, op}` (account, `allow: ["host"]`), with `op` one of `create{name}`, `rename{deckId, name}`, `delete{deckId}`, `add{deckId, cards}`, `remove{deckId, card}`. Each call is one transaction over `hosts/{uid}/decks`; `create` and `delete` also read and write the server-only per-host counter guard `hosts/{uid}/deckMeta/count` in that transaction (seeding it from the collection when absent), so concurrent creates conflict and retry and deletes keep the count accurate. `create` uses a Firestore auto-id, checks `MAX_DECKS` against the counter in that transaction, returns the new `deckId`, and is **not idempotent** (the client reconciles via its listener); the other ops return no `deckId`. `create` and `rename` store the cleaned name from `check(name, "name", "off")`; `add` checks every card with `check(card, "card", "off")` and stores cleaned texts, rejecting the whole call if any fails. `add` and `remove` match by `cardKey`: a duplicate add or absent remove writes nothing, and an add that would exceed `MAX_DECK_CARDS` rejects atomically. A missing deck, including another account's deck id, is `NOT_FOUND`; bad name/card is `CONTENT_REJECTED`; rejections carry `version: 0`; `editDeck` never calls `ensureHostProfile`. Moving a card is `add` then `remove`. Reads are Firestore listeners on the default app, so there is no `listDecks`. Errors: `NOT_FOUND`, `INVALID_ARGUMENT` (caps), `CONTENT_REJECTED` (length, characters), `RATE_LIMITED`.

## 5. Sharing into a game

### 5.1 Draft

`Draft` gains `shared?: string[]`; `saveDraft` accepts it. In contracts, `DraftSchema.shared` and `saveDraft.shared` are optional and additive (`DraftSchema` strict, loose draft region tolerant); `saveDraft.shared` is edge-bounded by `WIRE_DRAFT_MAX` strings of `WIRE_TEXT_MAX` characters.

- Stored drafts and the viewer draft region carry `shared` only when non-empty, in key order red, green, shared (`Draft.shared` omitted otherwise). An absent `shared` in a command preserves the stored list (so a client built before M10 cannot clear it); `shared: []` clears it; a present non-empty list replaces it. A malformed stored `shared` is treated as absent.
- Guard 7 (`payload`) rejects a non-string array or more than `SHARE_CAP` entries, or any two entries with the same `cardKey`, as `INVALID_ARGUMENT` (no detail). Near-spellings stay distinct (`cardKey`: NFC, trim, whitespace collapse, lowercase; no leet or diacritic fold). Guard 8 moderates every text on every call, red then green then the effective shared list (`cmd.shared` when present, otherwise the preserved stored shared list); the first failure rejects the whole call `CONTENT_REJECTED`, and cleaned texts (NFC, trim, collapsed whitespace) are stored.
- A shared-only change leaves `aggregateChanged` false and writes only the drafts doc and the actor's draft region; `writeProgress`, `writeTarget` and `cardsStillToWrite` ignore `shared`: a player still writes 10.
- Sharing has the same window as writing (status `writing`, including late joiners) and is final at `finishWriting`.
- The draft is returned to its owner only, as red drafts are.

### 5.2 `finishWriting`

The red/green count precondition ignores `shared`; a malformed stored `shared` is treated as absent and `finishWriting` still finishes. Mint order is written red then green, then one red card per `shared` entry, **skipping** any whose `cardKey` matches a red card already in the registry: the reserve (materialised by `startGame`), pack reds, this finisher's written reds, earlier shared mints, and any red card already in the registry. A green match is not skipped, and a defensive duplicate stored shared key is skipped by the same rule. A written card minted later that matches an earlier shared one stays: written duplicates are accepted (gameplay.md "Setup"), and a writer always contributes their full count. Minted shared red ids join the written reds in the `redDeck` shuffle (green shuffle unchanged; `redReserve` stays the untouched tail). Shared cards are ordinary `{kind:"red",text}` cards with no marker and no author link (E8), and the event omits `seed` and actor as today.

### 5.3 What this does to playability

Shared cards only add red cards. `writeCounts`, `lateJoinerRequirement` and the minimums are unchanged. There is no deck-import command or event (LLD 1 section 13 no longer declares one). `settings.writeCountsOverride` and the pre-populated-registry branches of LLD 1 section 9.3 have no caller and stay unused, pinned by the compat baseline (LLD 5 section 2.6; `CONTRACT_V` 1, no command schema added to the snapshot).

A written deck now holds up to 20 cards per player. With 4 players that is up to 80, of which 28 are dealt at once.

## 6. Privacy

- **One accepted exception to E8.** A card saved while writing is stored server-side under its author's uid until claimed or the game is deleted. Only that uid can read it, and it carries nothing that says whether it was written, held or seen. A server operator could infer authorship of a card saved before play began. The anonymity oracle (LLD 2 section 11) treats `saves/{uid}` as that owner's private data and asserts that no other audience receives it. The oracle's `saves` check is not built (M10).
- Nobody else learns which cards a player shared. The host's playability totals rise by a finishing player's card count, so the number shared can be inferred.
- `removeCard` does not reach held lists or decks: they are the owner's private copies.
- Card texts, deck names, deck ids and tickets are never logged.
- Accounts now include players, so more email addresses are stored by Auth (LLD 4 section 3.2 still copies none into Firestore).

## 7. Web client

- **Sessions.** The account lives on the default app, the seat on `game-{gameId}` (LLD 7 section 3.1), so a player holds both at once. Session resolution (LLD 7 section 3.2) takes the seat first, and a signed-in non-host has no `views/{uid}` doc, so a player signing in keeps their seat session and sees no host controls; saving uses the seat uid on the game app, while a seated host saves under its host uid on the default app.
- **Bookmarks** (built, 10.6): a bookmark on each non-empty writing row, each hand card (a sibling outside its radio, reserving 48 px inside the 144 px card cell so the text fit uses `HAND_CARD_FIT_K` 140 for 84 px, and a separate native Tab stop beside the one roving radio stop) and each round-result played card (`ResultPanel` only: the winner line and each "Also played" row with non-null text). It is its own control (`aria-pressed`, 44 px, native button for keyboard and touch), never part of card selection; empty/whitespace text has no active control, redacted `[card removed]` has none, and spectators and an unseated host get no bookmark. Pressing sends `saveCard {gameId, text, saved}` on the session app; pressed state follows the player's own `saves/{uid}` doc through one shared per-session lazy listener (non-array malformed body reads empty; an array keeps string entries, matching server `cardsOf`), a pending save makes only that control inert (`aria-disabled`, ignores repeat activation, keeps keyboard focus and shows a pending style), no optimistic flip is shown, and rejections show lazy copy without a false pressed state. A thrown `unauthenticated` refreshes both tokens once and retries the same `saveCard`, then on persistent auth probes App Check (failure blocks the app) and the seat (revoked → `NeedsLink`); a `NOT_AUTHORIZED` reply routes `seat_revoked` straight to `NeedsLink` without probing, probes only without detail, and never probes a host. A listener error keeps the last state unloaded/not empty, detaches, and retries with backoff while the session still wants the saves doc, resetting on a successful snapshot and cancelling on unmount/abort/dispose. The seat leave confirm appends the unclaimed-saves warning from the same lazy listener state when that seat's saves doc is non-empty (seated host does not warn; loading or a listener error does not warn). A signed-in non-host resolves first as the seat session (`Lobby` V8 starts from those facts and mounts the resolved state) and saves on the seat app under the seat uid.
- **Screens still to come** (mockups, 10.7–10.10; not built, M10): the "Your decks" share panel and picker on the writing screen; the claim prompt on game over; sort; `/decks` and `/decks/:deckId`; a "Your decks" entry on Home.
- "Surprise me" is a client-side random pick up to the cap.
- **Size.** Bookmark code, copy and the saves listener ride the existing lazy `Sheets` chunk and `i18n/lazyCopy.ts`; the clean entry is 299,893 B gzip, 107 B under the 300 KB cap (LLD 7 section 10.1), and the `scripts/web-build.test.ts` marker guard fails if bookmark copy, control or the saves path enters the entry.

## 8. Rate limits

Per uid, starting values: `saveCard` 120/min (`save_uid`), `editDeck` 60/min (`deck_uid`), each a one-minute aligned window with no lock (LLD 5 section 7.3); the three claim callables share `claim_uid` 20/h in a one-hour aligned window with no lock. Sign-in emails stay under the existing per-IP cap (LLD 5 section 8.1), which a table of players behind one address now shares with its host.

## 9. Testing

- Contracts: `packages/contracts/test/deck.test.ts`, `commands.test.ts`, `view.test.ts`, `ids-limits-errors.test.ts` and `callables.test.ts` pin the caps, `DeckIdSchema`, opaque bounded `TicketSchema`, `cardKey` (NFC, trim, whitespace collapse, lowercase, idempotent, empty-safe, near-spellings distinct), `saveCard`/`editDeck`/`startClaim`/`previewClaim`/`claimCards` request/response schemas (strict success/rejection arms, bounds, no authority fields), web `LOOSE_RESPONSES` coverage for all five deck/claim callables and optional additive `Draft.shared`/`saveDraft.shared`; the five are in `CALLABLES`, `functions/exports.json` and the additions-only compat snapshot (`CONTRACT_V` 1); the snapshot adds those five callables plus the optional `shared` property. `ClaimDoc` lives in `functions/src/store/types.ts` and is type-checked there.
- Engine: `shared` guard 7 cap/duplicate `cardKey` and guard 8 moderation red then green then shared; absent preserves, `[]` clears, shared-only change not an aggregate change; no change to write counts/targets/`lateJoinerRequirement`; `finishWriting` mint/skip/shuffle into `redDeck` ahead of the reserve, malformed stored `shared` ignored; property that shared cards leave no author link (E8) and the conservation checker models skipped shared keys; the retired deck-import seam is gone and the engine changes added nothing further to the compat snapshot (`CONTRACT_V` 1).
- Store and rules: planner reads/writes `shared` in the drafts doc and draft region (P4, emulator `I5b`); the denial matrix covers `saves` (row 22 seat epoch-checked, row 23 host owner-only, and collection-group row 17), deny-all `claims` (rows 13/17), `decks` owner-only (row 15) and collection-group queries; the cascade removes `saves` immediately before `aggregate` and leaves decks and unexpired claims; `claims` has its TTL config and wait/deploy checks (`firestore.indexes.json`, `wait-indexes.ts`, `verify-staging.sh`).
- API: `functions/src/deck/deck.test.ts` owns the pure deck helpers (paths, cleaned text, `cardKey` dedupe, caps, no-op) and `functions/src/deck/claim.test.ts` owns the claim helpers (16-byte base64url ticket, unsalted lower-case hex SHA-256 hash, fail-closed claim parsing and `now >= expiresAt` expiry, held-text `cardKey` mapping, empty/duplicate `adds` planning). `functions/test-integration/deck/` owns `saveCard`, `editDeck` and the three claim callables over the Node bundle: `saveCard` and `editDeck` cover phases, host live seat, auth refusals, missing/deleting games, caps including concurrent attempts, duplicate `cardKey` no-ops, other-account isolation, `CONTENT_REJECTED`, no aggregate/view/event change, both per-minute buckets at N+1 and sentinel log check with no card text, deck name or deck id logged; the claim suite covers the two-identity seat-save/start/preview/claim flow including post-ticket saves, same-account preview and no-op repeat, byte-identical `NOT_FOUND` for unknown/expired/malformed/missing-or-deleting-game/other-account tickets, atomic unheld `INVALID_ARGUMENT` and missing/other-account deck `NOT_FOUND`, atomic `MAX_DECK_CARDS` including concurrent adds, duplicate/empty `adds` and same-deck order, role refusals, concurrent different-account and same-account claims, the shared `claim_uid` 20/h bucket at N+1, `startClaim` seat/host/phase/deletion rules, and sentinel checks with static card/deck/name sentinels and dynamically recorded tickets (rejections echo none). Web bookmark controls, the shared lazy saves listener, the seat leave warning, session precedence and the lazy/size guards are owned by `apps/web/src/bookmarks/Bookmark.test.tsx`, `state.test.tsx`, the `Write`/`Hand`/`ResultPanel`/`Me`/`Lobby` screen tests, `session/resolve.test.ts`, `game/GameSession.test.tsx`, `screens/lazyScreens.guard.test.ts` and `scripts/web-build.test.ts` (10.6); remaining web screens, claim/sort/share and e2e are 10.7–10.10.
- Privacy: extend the oracle and add a mutant that leaks another seat's held list. Not built (M10).
- e2e: save while writing, finish a game, sign in from a second browser context, sort, share into a new game, see the card dealt. Not built (M10).

## 10. Steps (M10)

| Step | Content |
|---|---|
| 10.1 | Contracts: docs, caps, `cardKey`, callable schemas, `Draft.shared`; compat snapshot |
| 10.2 | Engine: `shared` in `saveDraft` and `finishWriting`; retire the deck-import seam |
| 10.3 | Store, rules, TTL, cascade: `saves`, `claims`, `decks` |
| 10.4 | Callables: `saveCard`, `editDeck` |
| 10.5 | Callables: `startClaim`, `previewClaim`, `claimCards` |
| 10.6 | Web: bookmarks, within the size budget |
| 10.7 | Web: sign-in for players, claim and sort |
| 10.8 | Web: deck list and deck screens |
| 10.9 | Web: share panel and picker |
| 10.10 | e2e, privacy, staging playtest |

10.1 to 10.3 go in order; 10.4 and 10.5 follow; web steps follow their callables.

**Not built (M10).** Steps 10.7 to 10.10.

## Open questions

1. **Other players' cards.** Assumed yes: a played card can be saved by anyone who saw it.
2. **Shared decks** between accounts. Not in M10; several players each bring their own.
3. **Which shared card was refused** by the filter. The rejection names no entry, so after "Surprise me" the player must find it. The filter is removed at launch (#256), which may make this moot.
4. **Account deletion.** There is no self-service deletion (LLD 4 section 3.2), and players will now have accounts holding text.
