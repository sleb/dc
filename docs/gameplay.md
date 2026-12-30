# Deep Cuts: Gameplay & Rules

## Overview

A rotating judge picks a green adjective card from the built-in pack; everyone else secretly plays the red noun card from their hand that best fits it; the judge picks a favorite and that player wins the round. First to the target score wins the game. Players write ten red cards each at the start and the green deck comes from a shared, rated pack (family or adult), so the table's in-jokes sit on top of a tested deck; it's built for friends and family, not strangers.

The web version should support:

- Joining a game in under 10 seconds with a room code or link, no account required
- Asynchronous play on phones and desktops, 3 to 10 players: everyone takes their turn when they have time
- Games that run over hours or days, with a notification whenever it's your turn
- Anonymous submissions until the judge decides, so the reveal stays fun

## Players & components

The game supports 3 to 10 players; 4 to 8 is the sweet spot. One player is the judge each round, and the role rotates in join order every round.

| Component | What it is | Count |
|---|---|---|
| Pack | The built-in green deck and red reserve, rated `family` or `adult` and chosen when the game is created | One per game |
| Green card | An adjective or adjective phrase ("Sticky", "Dangerous", "Overrated"). The judge draws one per round. | `N × T` from the pack; players write none |
| Red card | A noun: person, place, thing, event or idea ("Pizza", "The Moon", "Tax Day"). Played to match the green card. | 10 written per player, plus the pack's red reserve (150 family; 210 adult) |
| Hand | Red cards a player holds | 7 per player |
| Score pile | Green cards a player has won; one point each | Starts at 0 |

For `N` players and score target `T`, a game needs at least `N × T` green cards and `7N + max(2N, 7)` red cards (the initial deal plus a draw pile of at least `2N`, never fewer than 7). The pack supplies the green deck (119 family / 158 adult green cards) and every player writes 10 red; the pack adds its red reserve on top of the written red deck (150 family cards, or 210 in the adult pack with the 60 mature extras). The game shows each player how many red cards they still need to write.

**Built (5.11):** the written red cards are pooled and shuffled at game start, and the pack's reserve sits behind them as a separate tail — the deal and the first rounds use written cards, then the reserve is shuffled in once when the written deck empties, and only after that does the discard pile get reshuffled. Green cards come from the pack and are not written. With one green card per player per point of the target, the pack's green deck can't run out before someone wins.

### Red no-repeat envelope

The built-in reserve is sized to the record length, not to the typical game. With `N` players and target `T`, the maximum rounds is `R = N(T-1) + 1`, red plays are `(N-1)R`, and a full record needs `7N + (N-1)R` unique red cards. The written deck is `10N`; the family pack adds 150 (the adult pack adds 210, so its tail is longer still).

| N, target | Unique red (10N + 150) | Record-length need | Result |
|---|---|---|---|
| 3 / 8 | 180 | 65 | no repeat at full record length |
| 4 / 8 | 190 | 115 | no repeat at full record length |
| 5 / 7 | 200 | 159 | no repeat at full record length |
| 6 / 6 | 210 | 197 | no repeat at full record length |
| 7 / 5 | 220 | 223 | no played text repeats through round 28; the final round's top-up repeats 3 |
| 10 / 4 | 250 | 349 | no repeat through round 20; round 21's top-up starts repeating |

So the family reserve covers a full record-length game at the default target for the table size (3/T8, 4/T8, 5/T7, 6/T6); at 7/T5 (the default) no played text repeats through round 28 and only the final round's top-up repeats, and 8–10 player record games at their default target are the accepted tail. A host-raised target shortens the no-repeat range: 5 players at target 10 need 219 unique red cards against 200, and 6 players at target 7 need 227 against 210. The 150-card reserve stays at that size; the engine mechanics are built and proved at the default targets (5.11).

## Setup

1. A host creates a game and gets a 4-letter room code plus a shareable link. The host signs in with an email and a sign-in link (no password), which is how they return to their host controls.
2. Players join with a display name (no account needed) and appear in the lobby.
3. The host sets options: the pack (`family` always; `adult` only when the profanity filter is off; the create form's picker is built in 5.13, #137) and the score target (default by player count, see below). Both are frozen when the game starts. Players write 10 red cards each and no green cards. Players with saved decks can also share up to 10 cards from them into the game (M10, not built in the app; see "Saved decks"). Sharing never reduces the 10 each player writes.
4. The host starts the game once at least 3 players have joined.
5. **Write cards:** Each player privately writes 10 red noun cards ("My first car", "The DMV"). The green cards come from the chosen pack, so players write no green cards. Cards are pooled anonymously and shuffled into a red deck; when that written deck empties, the pack's reserve (150 cards family / 210 adult) is shuffled in once, before any discard reshuffle (built, 5.11). No one sees who wrote what. Written cards are pooled with no author link, so an author may see their own card played or picked by someone else, and a judge may pick a card they wrote; no provenance cue exists (#149). Players can write over as many sittings as they like; play begins once everyone has finished. While writing, everyone at the table sees how many cards each other writer has saved against their own target ("Alex: 4 of 10 red"), counts only, never the text (#132). Players who get stuck can tap for a few example prompts.
6. Each player is dealt 7 red cards from the written deck. The first judge is chosen at random. Duplicate texts are accepted: two players can write the same noun, and one hand can hold both cards (pinned by `packages/engine/test/writing.test.ts`).

## Round flow

1. **Green card:** The judge's green card is revealed and every other player is notified that it's their turn.
2. **Submit:** Every non-judge player picks one red card from their hand and submits it face down. They can change their pick until they confirm. There is no timer: the round waits, and everyone can see who hasn't played yet.
3. **Reveal:** Once everyone has submitted (or submissions are closed early, see below), the judge is notified and all submitted red cards are shown in random order, with no names attached.
4. **Judge:** The judge picks the red card they think best matches the green card. They can take as long as they like.
5. **Result:** The winning card's owner is revealed and gets the green card as a point. Everyone is notified and sees who played what.
6. **Next round:** Each player who played a card draws back up to 7. The judge role passes to the next player.

## Judging & scoring

The judge decides purely on taste: funniest, most fitting, most surprising. There is no right answer, and the judge does not explain unless they want to.

- The winner of a round gets 1 point (the green card).
- The judge never scores in a round they judge and never submits a card.
- Submissions stay anonymous until the judge picks, so the judge can't favor friends.
- Anonymity is the promise, not concealment: once judging starts every played card is face-up and readable by everyone at the table and by spectators. What the game protects is that nobody knows who wrote which card before the reveal (#149, decision #175(a)).
- A judge can't pick a card they didn't see: all submitted cards must be shown before choosing.

## Winning the game

The first player to reach the target number of green cards wins. Default targets match the physical game:

| Players | Green cards to win |
|---|---|
| 3 | 8 |
| 4 | 8 |
| 5 | 7 |
| 6 | 6 |
| 7 | 5 |
| 8+ | 4 |

The host can override the target in setup. If a round could somehow produce a tie (it can't in standard play, since only one winner is picked per round), the game continues until one player leads.

## Web-specific rules

- **No timers:** Rounds wait for players; nothing expires on its own.
- **Notifications:** A player gets a push notification whenever they become the one the game is waiting on (no email notification to start). Copy is generic: no card text, no names. Pushes go out:
  - when writing starts, to every player ("write your cards");
  - when a new round opens, to every non-judge player;
  - when all cards are in or submissions are closed, to the judge;
  - when judging passes to a new judge, to that new judge;
  - when a paused game resumes, to the players the game is waiting on;
  - when the judge picks a winner, to everyone in the game, including late joiners still writing their cards;
  - when the game ends, whether someone reached the target or the host ended it, to everyone in the game (late joiners still writing included).

  A player who joins late is already in the app, so they get no push to write, but they are included in reminders until they finish writing, even while rounds are being played. A daily reminder goes to anyone the game is still waiting on, in any phase: players who haven't finished writing, players who haven't submitted, or the judge. **Status:** not built (M7): no push or reminder is sent yet.
- **Closing a round early:** Only the host can close submissions and reveal what's in early, with no minimum wait (the judge waits for the table, and judging can still be passed). Players who missed it keep their hand and sit out that round.
- **Stalled judge:** If the judge hasn't picked, the host can pass judging to the next player at any time, who picks from the same cards. If that player submitted a card, it goes back to their hand. If that leaves nothing to judge, the round is voided and a new round opens with the passed-to player as judge.
- **Coming and going:** There's no live connection to lose. Players open their game link whenever they like and pick up with the same hand.
- **Catching up:** A round-by-round feed shows each green card, every card played and who played it, so anyone returning after a day can see what they missed.
- **Late joins:** New players can join at any point. They write 10 red cards (no green), which are shuffled into the red deck, then join the next round with 7 cards and 0 points. The pack's green deck already covers the larger table and the red reserve (150 family / 210 adult) covers the larger red need, so the expected count stays 10 red per player. The score target is fixed when the game starts and does not change as players join.
- **Away players:** The host can remove a player at any time, and rounds stop waiting for them. There is no automatic away status.
- **Leaving:** A player who leaves has their hand returned to the red deck and their score pile returned to the green deck; their points leave with them. A card they already played this round is withdrawn: it leaves the round (and the judge's choices, if the cards are already revealed) and goes back to the red deck. If they were the last player the round was waiting on, the round goes straight to judging with the cards that are in; if nothing is left to judge, the round is voided and a new one is dealt, as when a judge passes. If they were the judge, the next player takes over (see "Stalled judge"). When a player leaves mid-round, everyone still at the table, spectators included, is told once who left and whether their card was withdrawn, by name only. The same applies when the host removes a player ("was removed" instead of "left"). **Status:** built in #126 (owner decision on the issue: withdraw rather than keep the card).
- **Rejoining:** Each player has a personal link that keeps working until they're removed, so they can pick up their seat on a new device. The host can reissue a player's link, which stops the old one working.
- **Host plays too:** The host is also a player, with a seat and a hand.
- **Deleting a game:** Games are kept until the host explicitly deletes them. Until then, finished games stay viewable (history and awards) through the same links, by players and spectators alike.
- **Host leaves:** The host needs to be signed in to run the game, so if they leave it stalls until they return. Host transfer can be added later if this becomes a problem.
- **Fewer than 3 players:** The game pauses when a player leaves or is removed and the table drops below three: during writing, fewer than three players still seated; during play, fewer than three players dealt in (someone who joined late and is still writing does not count yet). It never starts paused, because starting needs three players. Writing carries on while paused; play stops. It resumes when enough players are back: during writing, as soon as someone joins; during play, once a late joiner finishes writing and is dealt in, sitting out the round in flight. The host can always end it instead, and a finished game is never paused. Nobody pauses a game by hand, and these are not pauses: the host being signed out (the game stalls, see "Host leaves"), and a slow judge or slow writers (the game waits on them and reminds them). Everyone at the table, spectators included, is told the game is paused, how many more players it needs, and how it will resume, by count only. **Status:** the reason shown to the table is built in #129.
- **Content:** One built-in pack supplies the green deck and the red reserve; the host picks `family` or `adult` when creating the game, and `adult` is offered only when the profanity filter is off. The pick is frozen when play starts. The profanity filter gates which packs are offered and still checks display names and any text players write; it does not rewrite pack cards. System cards are indistinguishable from written ones: they are ordinary deck cards with no marker, and the host can remove any of them once shown to the table. Players write red cards only; there is no player-written green at launch. The host can also remove any player. A card removal that would leave the decks below the minimums for the current player count is refused; the host's way out is to end the game. **Status:** the pack content and interface (5.10), the engine mechanics — materialising the pack at start, the red reserve before the discard, red-only writing and the no-repeat envelope (5.11) — and the API field plus `view.settings.pack` (5.12) are built. The web create-only picker with its profanity offer gating, and the red-only writing screen, are built in 5.13 (#137); the lobby and console show the pack read-only.

## Optional variants

Off by default, except Pitch it, which is on by default (owner decision, #151). The host can enable the others in setup; the host switch for Pitch is in the host console and the lobby settings (M6 step 6.5a, #162; #151 owner ruling), so the host can turn pitches off before the first round. **Status:** of the host-set variants, only Pitch it is built. Write-in, Redraw, People's Choice voting and joining as a spectator are not built (M8).

- **Pitch it:** On by default. Players can add a short written justification (up to 140 characters) with their card; it is optional, and the field asks players not to say whose card it is. It is shown with the card during judging, to the judge and to the other players; nobody sees it before the reveal. It is free text, so it can hint at who wrote the card; that risk is accepted.
- **Write-in:** Once per game, a player can write a new red card on the spot instead of playing one from their hand. Write-in cards are red nouns, like every other red card in the deck, and they join the deck afterwards; nothing marks them as write-ins.
- **Redraw:** Once per game, a player can discard their hand and draw 7 new cards.
- **People's choice:** Players (and spectators, if enabled) can vote on the best card each round, independent of the judge's pick; players can't vote for the card they played, and votes never count toward winning. At game end, a People's Choice award goes to the player with the most votes across all rounds, and the three most-voted plays of the game are shown as gold, silver and bronze.
- **Spectators:** People can watch a game via the link without playing, and can vote on the People's Choice. With spectator voting on, a seated player could open the link anonymously and vote for their own card or vote twice; this is accepted, since People's Choice never affects scoring. With spectators off, resolved rounds remain readable to anyone who holds the game id or link; turning spectators off does not make a game's history private.
- **Saved decks** (M10; the server side and the bookmark controls are built, the claim and deck screens are not; [LLD 8](./lld/08-deck-library.md)): Any player can save a red card they wrote, hold or saw played, and keep it in private decks, for example one per group of friends. Saving in a game needs no account; keeping the cards needs an email sign-in. In a later game each player can share up to 10 cards from their decks. Those are shuffled with the newly written cards, ahead of the pack's reserve. Green cards are not saved.

## Decisions

- [x] Start with anonymous rooms and no persistent stats for now.
- [x] No in-game chat to start; players use their own group chat.
- [x] No variant lets a player play multiple cards per round.
- [x] Timeouts deferred: no wait before a round can be closed early or a judge passed over. Players nudge each other in their own text group chat; we add it if it becomes a problem.
- [x] No solo or bot mode to fill empty seats for now.
- [x] No room lock for now: late joins stay open to anyone with the invite.
- [x] Players without push notifications are fine for v1; we'll revisit email if needed.
