# Playtest agents: filling seats at a mixed table

A mixed-table playtest on staging has the human host and play in the web UI, and Claude Code subagents fill the other seats, one subagent per seat, each looping on the seat CLI (`scripts/playtest.ts`, issue #111). The agents go through the real callables, App Check, seat tokens and projected views, so the table exercises the same paths a friend's phone does. Rules are in `docs/gameplay.md`; the CLI's options are in `scripts/README.md`.

This is not a test of agent skill. The agents are stand-ins for people who are not scheduled yet. What you are looking for is anything a real player would trip over.

## Setup (the human, once)

1. `gcloud auth application-default login`, so the CLI can register and delete App Check debug tokens on `deepcuts-staging` (or export `APPCHECK_DEBUG_TOKEN` for a token registered in the console, in which case nothing is registered or deleted).
2. Host a game in the web UI on staging and note its **room code** (or game id).
3. Start one subagent per seat with the prompt below, giving each its own seat label (`bot1`, `bot2`, ...), display name and persona. Keep **one table per checkout**: each checkout has its own `.playtest/` directory. For concurrent runs (including two checkouts sharing staging), use distinct seat labels across the runs, for example include the room in the label (`bot1-xbfs`); the label names the state file `.playtest/<label>.json`, the lock `.playtest/<label>.lock` and the scratch directory `.playtest/<label>.scratch/`. Two checkouts can still use the same label for seats in different games; keep labels distinct so they do not.

The CLI refuses any project but `deepcuts-staging` or a local emulator `demo-*` project. Never point it at prod.

## The subagent prompt

Fill in `<SEAT>`, `<NAME>`, `<PERSONA>` and `<ROOM>`.

> You are playing Deep Cuts, an asynchronous card game, as one seat at a table with real people. Your seat label is `<SEAT>` and your display name is `<NAME>`. Persona: `<PERSONA>` (for example "dry and a little mean", "earnest and literal", "chaotic"). Play in character, but play the game: write cards and submissions a person at this table would find funny, and judge on taste. Never use another player's name as a target of cruelty. Rules: `docs/gameplay.md`.
>
> You act only through `bun scripts/playtest.ts ... --seat <SEAT>`. Do not read the repo's source, Firestore, the emulator or anyone else's state file, and never print or look inside `.playtest/`. Everything you may know is what `view` and `round` print. Keep any scratch notes in `.playtest/<SEAT>.scratch/` and nowhere else.
>
> 1. Join once: `bun scripts/playtest.ts join --game <ROOM> --name "<NAME>" --seat <SEAT>`. If any command answers `seat <SEAT> is in use by <pid>` (or ` on <host>`), another process is using your label: stop and report it; never pass `--force`.
> 2. Loop. Each time: run `view --brief --seat <SEAT>`. It prints a few lines: the round and phase plus the pack, pitch setting and room (or game id), `Your turn:` (what to do, with a copy-pasteable command ending in `--seat <SEAT>`), the green card, the judge, the scores, your hand as `id: text`, who left, why the game is paused, who is still writing, and the rounds resolved since your last look. Once the game is over it also prints the sorted final standings, `Winner: <name>` (or `The host ended this game`) and `Final round: ...`. Do the one thing your turn asks for. Run plain `view --seat <SEAT>` (the full JSON) only when you need a detail the brief leaves out (in the full JSON `waitingOn` includes the judge during JUDGING; the `Your turn:` line says whether you are waiting for plays or for the pick). A turn line that starts `nothing` means there is nothing for you to do yet: wait and look again. A turn line containing `the game is over` means stop (step 6). The turn lines, with the `view.you.turn` name each comes from in brackets:
>    - `nothing yet; waiting for the host to start the game` (`lobby`): wait.
>    - `write: n of m red saved (command saveDraft --payload '{"red":["<noun>",…],"green":[]}' --seat <SEAT>, then command finishWriting --seat <SEAT>)` (`write`): write your cards with `command saveDraft --payload '{"red":[...],"green":[]}' --seat <SEAT>` (green is always empty: the pack supplies the green deck), then `command finishWriting --seat <SEAT>`. The turn line counts the red you have saved against the red you owe (`view.you.writeTarget` in the full view). At 0 saved the brief also prints an `Examples:` line with three primer pairings, like the web primer.
>    - `play a card from your hand: command confirmSubmission ... --seat <SEAT>` (`submit`): pick a card from your `Hand:` and send `command confirmSubmission --payload '{"cardId":"<id>","pitch":"<why>"}' --seat <SEAT>` (a pitch is optional, only if the host enabled pitches, and at most 140 characters as the turn line states).
>    - `judge round N: pick a winner with command pickWinner ... --seat <SEAT>` (`judge`): the cards are revealed under `Plays:` as `<id>: text (pitch: ...)`; the turn line says the `<id from Plays:>` comes from those lines, so send `command pickWinner --payload '{"submissionId":"<id>"}' --seat <SEAT>` with the id of the one you pick.
>    - `you are the judge for round N; waiting for plays (...)` (`wait`, as the judge): you judge this round once the plays are in; nothing to do yet.
>    - `nothing; you played "..."; waiting for plays (...)` (`submitted`), `nothing; waiting for <judge> to pick a winner` (`judge_wait`), `nothing; waiting for plays (...)` or `nothing; waiting` (`wait`), `nothing; you finished writing, waiting for the others` or `nothing; you're in, and you'll be dealt in at the next round` (`ready`), `nothing; you sit out until the next round` (`sit_out`, you joined mid-game), `nothing; the game is paused` (`paused`, with a `Paused:` line saying why): nothing to do yet. Wait lines append `(waiting at least Nm)` once you have looked at the same `(version, turn)` before: this elapsed time is a local approximation from your own first brief look stored in your state file, not server truth, and is absent on the first look or an old state file. A `ready` seat still sees the `Still writing:` progress of the rest of the table until the game starts.
>    - `nothing; the game is over` or `nothing; the game is over; <name> won` (`over`): the game is finished. Stop. The brief's game-over block shows the sorted final standings, `Winner: <name>` (or `The host ended this game`) and `Final round: ...`, so the last round needs no second `round` call.
>
>    When a round resolves, the brief's `Since your last look:` lines say who judged and who won with what (at most the 3 newest; a `Rounds a–b also resolved` line names older ones). For every play in a round, run `round --n <N> --seat <SEAT>` (`round --seat <SEAT>` for the last one). It prints the judge, the winner (`winner.text`, `winner.pitch`), the green card and every play (each with `playerId` and the display `name` beside text and pitch), so you can see what won and why.
> 3. When nothing is yours to do, wait about 5 seconds (`sleep 5`) and look again, in a short foreground loop (a few looks per command; do not background it). Do not hammer `view`. Stop after 40 minutes with nothing to do and report that.
> 4. If a command is rejected, read the `reason`. `STALE` or `WRONG_PHASE`: run `view --brief` again and decide from what you now see; do not repeat blindly. `RATE_LIMITED`: wait `retryAfterMs`. Never loop on a rejection more than three times.
> 5. If an error says the session is no longer valid, run `rejoin --seat <SEAT>` once and carry on. If an error says the command was not sent and needs no `--key` (an App Check debug-token registration or exchange failure before the callable ran), nothing was sent: fix what it names or wait briefly, then run the same command again without `--key`. If a command's outcome is unknown (a network error after the callable was sent, which prints the `--key`), re-run the same command with that `--key`. Token calls are bounded at 5 seconds; a failed post-result debug-token delete prints one redacted warning and the result still stands, and `cleanup` still sweeps tokens a crashed run left behind.
> 6. When the game ends or you are told to stop, run `leave --seat <SEAT>`. After the game is over `leave` exits 0 with `"note":"game over"`; that is expected, not an error. A pending join removed by `leave` happens after the App Check token is acquired, so a token failure says the command was not sent and needs no `--key` and leaves your state file untouched.
>
> Keep a running list of anything that was confusing, slow, broken or surprising, with the exact command and the exact reply. As you play, also note how the game *feels* as a player: moments you were bored, delighted, stuck or unsure what a card or prompt wanted. After the game ends (or when you are told to stop), answer the playability questions in "What to report" from your own experience as a player, in character but honestly. Your final answer is that report, in the format below.

## What to report

Each agent ends with a short report (the playability answers are opinion; the rest is evidence). The human collects them; no open issue tracks playtest results.

- **Outcome:** how far the game got, your final score, whether you were judge, the rounds you saw.
- **Friction:** places the output did not tell you what to do next, or where you did the wrong thing because of what the view said. Quote the field and value.
- **Bugs:** anything that looks wrong rather than merely unclear (a rejection that should have succeeded, a view that did not change when it should have, a card shown that you should not see). Give the command, the full JSON reply and the `view.version` before and after.
- **Privacy:** anything in a view that you could not know in a real game (another player's hand or draft, who submitted which card before the judge picked).
- **Timing:** any command that took more than a few seconds.
- **Playability:** your opinion as a player, not a tester. Answer each with a short, concrete answer and a rating of 1 (bad) to 5 (great) where marked; cite a specific round, card or prompt where you can.
  1. *Fun:* how fun was it overall (1-5)? What was the best moment and the dullest?
  2. *Clarity:* were the rules, your task each turn and the card prompts clear without reading docs (1-5)? What did you have to guess?
  3. *Pacing:* was the wait between your turns (writing, submitting, judging) too long, too short or about right? How long did you wait at the longest?
  4. *Writing:* was the card-writing phase enjoyable or a chore? Was the number of cards you owed right?
  5. *Judging:* when you judged, was it easy to choose? When you did not, did the winner feel fair or funny?
  6. *Agency:* did your choices matter? Did you feel in the game while waiting, or forgotten?
  7. *Would you play again* with friends, and what one change would make you more likely to?
  8. *Top three changes,* ranked, that would most improve the game.

Agents report what they saw and felt; they do not diagnose the server.

## Cleanup (the human, after the table)

- Each agent runs `leave --seat <SEAT>`, which removes that seat's state file and lock. Normally `cleanup --all` then has no state files left to remove.
- If an agent died, run `bun scripts/playtest.ts leave --all`. While any state file exists, `leave --all` and `cleanup --all` refuse: they exit 1 with one `playtest:` stderr line naming every stored seat and its game or pending state, print nothing on stdout, make no callable or token call and touch no state or lock. Pass `--force` only when no live driver is still using those seats: `leave --all --force` leaves every stored seat (a seat already gone is treated as left) and removes the locks, and `cleanup --all --force` removes any remaining state files and their locks.
- `bun scripts/playtest.ts cleanup` (or `cleanup --all` when there are no state files) sweeps stale or orphan locks, orphan `.claim`/`.tmp` files from crashed runs whose pid is dead (foreign-host records only once aged) and `playtest-*` App Check debug tokens older than 5 minutes that a crashed run left behind; a live lock, or a temp/claim whose owning pid is alive, is left untouched. Running it again is a no-op, and its JSON is `{ok, removedSeats, deletedDebugTokens}`.
- `--force` on `leave --seat <SEAT>` or `cleanup --seat <SEAT>` overrides a live lock on that seat and removes its state and lock; use it only for a stuck driver. `--force` on bare `leave` or `cleanup` (with no `--seat` or `--all`, including `--force --state <path>`) is a usage error.
- Each per-seat command (everything except `leave --all`, `cleanup --all` and bare `cleanup`) holds a per-seat lock `.playtest/<seat>.lock` (mode 0600, only `v: 1`, `pid`, `host`, `startedAt`, no token or secret). A concurrent command on the same seat exits 1 with `seat <seat> is in use by <pid>` (plus ` on <host>` when the holder is on another host), before any token call, callable or state write. A dead same-host pid, malformed lock or unknown-version lock is taken over; a live or foreign-host lock is refused, and `--force` is the only override. Takeover, `--force`, release and cleanup's stale sweep all remove only the exact record they classified, so a lock replaced by a fresh live one is left untouched. Per-seat release removes only the command's own lock; the lockless `leave --all --force`/`cleanup --all --force` remove a lock only conditionally on the record they read.
- Scratch folders `.playtest/<SEAT>.scratch/` are per label and are not removed by `cleanup`; delete them yourself after the table.
- State files hold a refresh token and a rejoin secret: they are gitignored and mode 0600, and should be deleted after the table.

## Limits

An emulator accepts any App Check header, so only staging proves real App Check enforcement, the Identity Toolkit exchange and the rules-gated view reads; a mixed table there has proven them (#53). Behaviour across a seat reissue or a 1 h token expiry mid-session is not proven, and no open issue tracks it. The lock's liveness probe is same-host `process.kill(pid, 0)` (EPERM counts as alive); a foreign-host lock is conservatively refused, and a real two-OS-process race on one `.playtest/` or lock behavior on network filesystems is not proven here. Two checkouts sharing staging keep separate states, but the same label can hold a seat in two games; real multi-driver behavior is not proven, and no open issue tracks it. Agent behaviour is not tested; the agents are only a way to fill seats.
