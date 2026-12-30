# Game UI mockups

`m6-table-ui.html` is a static, self-contained gallery of the live game UI as of M6 in
[LLD 7](../lld/07-web-client.md) §7.2–§7.3, drawn with the tokens from LLD 7 §9.1. It covers the start
screens (home, past games, host games) and the polished table screens. It is a design aid:
hand-written HTML/CSS, not production code, not wired to the app and not a test. Where a mockup and
the LLD disagree, the LLD wins. The older M5 `game-ui.html` gallery was removed once the live table
UI replaced those screens.

## Open it

```sh
open docs/mockups/m6-table-ui.html
```

The page has a light/dark toggle (the design supports both from LLD 7 §9.1) and each phone has a caption
naming the `you.turn` or `audience` value it represents. `preview/` holds full-page light and dark
renders for review without a browser tab.

## Looking at one screen

The page accepts query parameters, so a single frame can be screenshotted or linked directly:

| URL | Shows |
|---|---|
| `?screen=hand` | only the Hand screen (any figure id below) |
| `?screen=round` | a whole group (`start`, `round`, `edge`, `talk`, `ref`) |
| `?theme=dark` | the gallery in dark mode |

Figure ids, in order: `home`, `past-games`, `host-games`, `lobby`, `writing`, `deal`, `hand`,
`hand-10`, `hand-landscape`, `hand-landscape-10`, `hand-wide`, `hand-wide-10`, `submitted`,
`judging`, `judge-pick`, `result`, `pause`, `over`, `spectator-10`, `talk`, `host-pitch`,
`landscape`, `layouts`, `motion`.

## The screens

| Group | Screens |
|---|---|
| Start screens | Home, Past games, Host games |
| The round | Lobby, Writing, Deal and green-card flip, Hand (7/10 cards at 390×844, 844×390 and 1280×720), Submitted, Judging as a player, Judging as the judge, Winner and score tick |
| Edges | Pause and departure, Game over, Spectator (ten seats) |
| Table talk and host | Table talk, Host console pitch switch |
| Layout and motion reference | Landscape / desktop, Seat layouts, Motion map |

**Mock data.** Room `KQBD`, six players (Maya, Ana, Sam, Lee, Kit, Jo), first to 6, round 4 with the
green card “Sticky”. Maya judges, so five cards are in play; Ana is the viewer everywhere. The
hosting flow is Maya's, signed in as `maya@example.com` (a reserved example address).

## What is deliberately not drawn

Loading skeletons, toasts, inline form errors, the confirm and dialog sheets, the iOS install
flow, the save-your-link sheet, `Gone` and the error boundaries. Those are specified in
LLD 7 sections 7.2, 8 and 9.4 and are state, not layout; they belong in the component work rather than a
visual mock.

## Regenerating the previews

Chrome headless, at 1× scale. Read the page height first, then render at that size so there is no
dead space at the bottom. Where Chrome is not installed, the Playwright Chromium that the e2e suite
already pins does the same render with `page.screenshot({ fullPage: true })` at viewport width 1500.
The light and dark pages are the same height, so one render per theme is enough.

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
HEIGHT=$("$CHROME" --headless=new --disable-gpu --window-size=1500,1300 \
  --dump-dom "file://$PWD/docs/mockups/m6-table-ui.html?measure=1" 2>/dev/null \
  | grep -o 'height:[0-9]*' | cut -d: -f2)
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --window-size=1500,"$HEIGHT" \
  --screenshot=docs/mockups/preview/m6-table-ui-light.png "file://$PWD/docs/mockups/m6-table-ui.html"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --window-size=1500,"$HEIGHT" \
  --screenshot=docs/mockups/preview/m6-table-ui-dark.png "file://$PWD/docs/mockups/m6-table-ui.html?theme=dark"
```

## Ground rules for changing these

- Keep the LLD tokens: red `#B3261E`, green `#1B6B3A`, the light/dark surface and focus values,
  the 390 px phone width and the bottom-bar layout (LLD 7 §9.1).
- Red and green cards must differ by shape and label chip as well as colour; colour is never the
  only signal.
- Never put an owner on an unrevealed card. The judge's “Yours” tag and the result panel's names
  are the only places ownership appears.
- Keep card text wrapping and never truncate it; the narrowest card here is about 160 px.

## M6 table mockups

`m6-table-ui.html` is the single gallery for the live client: the start screens (home, past games,
host games) and M6, Polished table UI — pixel-art seats around a felt table for the
lobby, writing (with the #150 primer), deal and green-card flip, hand with the #151 pitch field,
submitted, judging as a player and as the judge, winner and score tick, pause and departure, game over,
a ten-seat spectator, table talk (#147), the host pitch switch (6.5a), a landscape frame, the 3/4/10
seat layouts (#145) and the view-diff motion map (#144). It uses the tokens, mock data and
`?theme=dark` / `?screen=<id>` parameters described above; the ids are listed above. Previews:
`preview/m6-table-ui-{light,dark}.png` (they predate the later frames and notes below). These are
proposals; the pixel style is not taken from the #53 playtest screenshot, and LLD 7 wins on any
disagreement.

**Table shape and seats (#179, #182).** LLD 7 wins on the seat, the markers and the felt shape: a round felt in a
square box (at most 480 px); the full seat as it was in #179 (badges and a caption as text) for 1 to 5 seats, a compact
plate (56 by 64 px) from 6 to 10; the judge's crown and the played or finished check are glyphs backed by
screen-reader text and a `title`. Only the `lobby`, `spectator-10`, `landscape` and `layouts` frames are redrawn to
that; the other frames still show the earlier ellipse and seats and stay proposals, and the
`preview/m6-table-ui-*.png` renders predate this change.

**Animated pixel avatars (#180).** The 8x8 multi-tone pixel sprites and framed cream/ink tile are now implemented:
six hand-authored shapes in code x eight palettes x four hair/accessory variants (192 id-only combinations) in
`table/sprite.ts`, rendered in `table/Avatar.tsx` at the compact 32 px tile; #196 later moves the full tile to 40 px (see below).
Expressions, one-shots and the generic idle (blink + 1.6 s two-step bob, phase-offset by id, every present seat
including the judge) are not drawn in the mockup; where the mockup's judge-only `bob` rule differs, LLD 7 wins. The
`preview/m6-table-ui-*.png` renders predate #180.


**Avatar pose loops, waiting timing and toss (#181).** The writing, thinking, bored (foot-tap / watch-check / yawn by id), impatient fidget and toss poses are implemented in LLD 7 section 7.1a: `avatar-writing`, `avatar-think`, `avatar-bored-*`, `avatar-impatient` and `avatar-toss` CSS loops with static pencil/chin/arms accents and a pool card-back `data-pose="card"`; local grace 3 s, impatient 20 s, still 60 s; talk replaces a waiting loop until cleared. The seat face-down chip is removed: the card-back now lives in the seat-less pool, and the avatar toss class rides the single `poolArrive` flight with the same delay and duration (no second flight; skipped when the flight is skipped, including reduced motion, where every pose is a still frame and the card simply appears in the pool). The mockup frames predate #181 and still show the earlier ellipse/seat proposals; LLD 7 wins on any disagreement.

**In-scene final result (#192).** The `#result` and `#over` frames' result presentation is now built inside the table
scene as a single-layer `ResultScene` on the over base: winner line or ended note, decorative aria-hidden top-3 podium,
accessible ranked "Final standings" `<ol>` for every player with rank/name/`(you)`/score, "{n} rounds played", and on
FINISHED only the green + winning red card with owner from `rounds/{resolved}` (the same `[data-result-card]` hook the
winner lift and pixel burst decorate). The old felt fold, hidden table layer, Over open list in the header and inline
`ResultPanel` are gone; Over itself keeps its heading, links, People's Choice and podium awards. The mockup frames and
`preview/m6-table-ui-*.png` renders predate #192 and still show the earlier proposals; LLD 7 wins on any disagreement.

**Green felt (#194).** The app's felt now renders green (`bg-felt` / `--color-felt`) with the `--color-felt-edge` border
as the mockup draws. The earlier bug joined the class name to a template interpolation so Tailwind emitted no `.bg-felt`
rule; a class-name join guard and computed-colour e2e now pin it. The mockup frames and `preview/m6-table-ui-*.png` renders
stay proposals and still show the earlier proposals; LLD 7 wins on any disagreement.

**Scene gutters (#195).** The app uses the fluid 360 to 480 px box (`min(100%, clamp(22.5rem, 100% - 2rem, 30rem))`,
the `.tbl` cell) with 15 px side gutters at 390 px, 16 px header padding (`px-4`) matching the screens' gutter, and
`landscape:pr-4` on the landscape scene; `ResultScene` shares the same width cell. The mockup frames remain proposals and
still show the earlier fixed width; LLD 7 wins on any disagreement.

**Full-seat redesign (#196).** The live full seat (N 1 to 5) is now a transparent 80 by 120 px stack: a 40 px framed avatar
tile (`SEAT_TILE_PX.full`; the viewer/spotlight ring sits on the tile), a 16 px name/score plate, a 2-line 10/12 px
`bg-seat` caption bubble with the 6 px meter under a 2 px gap (36 px slot), and visible `bg-seat` Judge/Leader/Host chips
wrapped in at most two 12 px rows plus a 1 px gap (25 px), with three 1 px gaps (`SEAT_LINES_PX` sums to 120). Slot
coordinates, green/pool constants, the 360 px box contract and the compact 56 by 64 plate are unchanged; the full seat
keeps `bg-seat` on each text surface because the outer box is transparent over the felt. The mockup frames and
`preview/m6-table-ui-*.png` renders predate #196 and still show the earlier seats/proposals; LLD 7 wins on any disagreement.

**Text-free face-up pool cards (#197).** The felt's face-up pool cards are now text-free red shapes with a small empty
CSS-only mark (distinct from the face-down card); the screen's reveal list carries the reveal text. Reveal order, keys,
anonymity, screen text, geometry/green/pool/box constants and the #198 result-card seam were unchanged at #197. The mockup frames
and `preview/m6-table-ui-*.png` renders remain proposals and still show the earlier pool; LLD 7 wins on any disagreement.

**Centred wrapped winning card (#198).** The between-rounds winning card on the felt (`Pool.tsx`) is now centred on the
pool in the same centred flex row as the other pool rows, clear of every seat at N 3 to 10 for every viewer slot and box
width (full 164 by 38 px, compact 112 by 64 px, both 6 px/6 px text with `leading-none`, 1 px border and `p-px`), and wraps
the calibrated 80-codepoint worst case (emoji/wide, long single-word and ordinary multi-word text) with
`[overflow-wrap:anywhere]` alone and no `break-all`, clamp, truncate or overflow-hidden; ordinary words stay whole and
redacted winning plays show `[card removed]`. It keeps `[data-result-card]` on the animated card and the unchanged 500 ms
`winnerLift`, including when the round doc arrives after the raised view (the deferred full result step — lift and tick, plus owner/burst on FINISHED — plays once; a skip before the doc clears it);
screen reveal text, the result toast accessible copy, reveal order, keys, anonymity, result-layer hooks,
green/pool/box constants and full-density G6 are unchanged, while compact green-area overlap remains the documented 6.12
limitation. Slice-gate #198: an 80-codepoint single-word card now wraps in `Card` (the legacy `break-`+`words` class that
overrode `[overflow-wrap:anywhere]` is removed) and in the confirm-bar Play/Pick labels, so the mobile layout viewport
stays 390 px and the sticky bar stays tappable; the equal-pair view echo keeps the deferred full result step. The mockup
frames and `preview/m6-table-ui-*.png` renders remain proposals and still show the earlier result card; LLD 7 wins on any
disagreement.

**Card-sized deal flights (#199).** Deal flights now draw each card as a small 24 by 36 px borderless solid-red
(`bg-card-red`) face-down back at the green area (or above the card when the green area has no box) that grows
transform-only to the viewer's hand card; the scaled node carries no border/rounded classes (Q2 amended in review) so the
non-uniform end scale cannot distort a border or corner radius. The mockup's deal frame draws small card backs flying from
the deck to the viewer's seat; that frame remains a proposal and LLD 7 wins. The 24×36 backs sitting over the green area
through the ~650 ms from plan start (250 ms scene fade plus 400 ms green flip; visible from plan start, 250 ms before the
flip starts; flights are created at plan start with `fill: "backwards"`) is accepted, and the existing
80 ms stagger, 240 ms duration and skip/reduced-motion rules are unchanged. The mockup frames and
`preview/m6-table-ui-*.png` renders remain proposals and still show the earlier deal frame; LLD 7 wins on any disagreement.

**Stacked host-console player rows (#200).** The host console's player rows now stack the name and You/Host badges on a
top line with a side-by-side action row beneath; buttons show the short visible labels "Reissue link" and "Remove" with
the full "Reissue link for {name}" and "Remove {name}" accessible names via `aria-label`, names wrap with
`[overflow-wrap:anywhere]` and no `break-all`, and the back link is a 44 px target. The mockup frames remain proposals and
still show the earlier rows; LLD 7 wins on any disagreement.
**Standings HUD band (#207).** The live header standings band is implemented from the mockup's HUD: a tinted band
(`--color-tile`, 6 by 4 px padding; the mockup's `.hud` 14 px padding is mockup-only) with monospaced 11 px labels and 13 px emphasized values, three visible slots
("Round {n}" only when a round exists, "First to {target}", and "You {score} of {target}" or "Watching") and a
scheme-aware own-score accent (`#1B6B3A` light / `#8FD3A7` dark); the exact accessible one-line copy stays in the
`sr-only` `<p data-standings-strip>`, and the visible HUD is `aria-hidden`. The existing mockup frames and
`preview/m6-table-ui-*.png` renders predate the band; LLD 7 wins on any disagreement.

**Lobby settings chips (#209).** The host and seated-player Lobby and a lobby spectator Board now show the shared static
settings chips (`Target {n}` from the resolved target, `Filter on`/`Filter off`, `Pitch on`/`Pitch off`,
`Family pack`/`Adult pack`/neutral `Unknown pack`) as read-only text with no picker or tab stop; the `Players` roster
is host-only (compact, with Remove) and seated players read the names from the `Seats at the table` list, which is also
the e2e `expectPlayers` contract. The mockup explainer and Copy link bar are deferred. The `Players` roster is host-only, so a seated player no longer sees it in Lobby; at 6–10 seats the compact plates show Host only as sr-only text and `title`, so a seated player also sees no visible Host marker there (full seats 1–5 keep the visible Host chip) — an intended loss under the #182 option C compact-plate trade, owner-overturnable, with no #209 seat redesign. The existing mockup frames and
`preview/m6-table-ui-*.png` renders predate this change; LLD 7 wins on any disagreement.

**Writing primer (#234).** Production draws the primer as a bordered panel above the red list, with the heading, a numbered ordered list of three steps, three green-to-red example chip rows (visible `GREEN`/`RED` labels at 14 px plus the green arched / red rounded shapes on the existing card tokens) and the reworded "Examples only. Your round's green cards come from the game." note. The `m6-table-ui.html` writing frame and `preview/m6-table-ui-*.png` renders predate this build: they still show 11 px chips with no visible `GREEN`/`RED` labels and the "from the pack" wording; LLD 7 wins on any disagreement.

**Compact writing screen (#235).** Production now draws the writing screen with numbered rows (visible `aria-hidden` 1..N), the Saved/Saving.../Not saved chip in the table header bar beside the title and the "Still to go: N red" subtitle (#228), no red-count heading or Others writing list, a per-row counter only on focus or from 70 of 80 code points, and a sticky confirm region holding the form error, full-draft prompt and Finish writing. The header bar also carries the My seat icon and, for the host, the Host console icon on every table screen. The `m6-table-ui.html` writing frame and `preview/m6-table-ui-*.png` renders predate this build and still show the earlier header/count/list layout; LLD 7 wins on any disagreement.

**Lobby layout (#233).** Production now hides the standings band and header slot in the lobby and lobby spectator Board, gives the host the editable Score target, Profanity filter and Pitch controls once plus one static content-sized pack chip after the Pitch switch with the controls and a sticky bottom confirm bar holding Start game and the need-more line, keeps the full static chip row for a seated player and the lobby spectator Board, and reads lobby seat captions as "here" (compact sr-only text and `title` too). The `m6-table-ui.html` lobby frame still shows the read-only chip row for the host and no sticky Start bar, and the preview PNGs predate this build; LLD 7 wins on any disagreement.

**Wrapped hand (#221).** `m6-table-ui.html` draws the hand as 144 px compact cards in wrapping rows (2 across at 390 px, 3 across in short landscape and in the 1280 px screen column), never a sideways-scrolling strip: the `hand`, `hand-10`, `hand-landscape`, `hand-landscape-10`, `hand-wide` and `hand-wide-10` frames show 7 and 10 cards at 390×844, 844×390 and 1280×720 with the pitch dock after the hand and Play after the dock, and the selected card's raise and focus outline unclipped in every row and column. The chosen layout grows vertically and the page scrolls vertically: with 7 or 10 cards the whole hand can sit past the fold at scroll 0, so reaching the lower rows takes vertical page scroll, never a sideways scroll. The preview PNGs predate this change; LLD 7 wins on any disagreement.

**Round result frame (#226).** Production now draws the live round result like `m6-table-ui.html#result`: a gold-framed, tilted (-3 deg) and lifted winning red card with a hard pixel shadow wrapping the full 80-code-point text, a paired green mini card beside it (its font shrinks from 10 px to a 4 px floor so the full green text fits), the `<owner> played this` caption from the round doc's winning play, seven coloured 6 px sparkles (gold, red, green, blue), the winner seat's gold-highlighted lifted avatar tile with one decorative green `+1` bubble and the judge seat's `judged` bubble, on every round result (not only FINISHED). Reduced motion shows the final frame with seven static sparkles and zero animate calls; the static sparkles and animated burst share one card-box offset table. The shipped card is a wider, shorter framed card (full 116 by 64 px, compact 104 by 72 px, 6 px/7 px text) rather than the mock's portrait 84 by 104 px card, because the mock's proportions cannot fit the 80-code-point worst case or the five-seat corridor; the sparkle top row sits slightly inboard on the card face instead of above it to keep the 2 px seat/box clearances, the result bubbles sit inside the top of each seat rather than above the tile, and the standalone felt green card is hidden while the result frame is drawn so there is no duplicate green. `m6-table-ui.html#result` remains the visual reference; the `preview/m6-table-ui-*.png` renders predate this build and are not regenerated; LLD 7 wins on any disagreement.

**Styled game-over result and over layout (#227).** Production `ResultScene` now draws the `m6-table-ui.html#over` game-over frame's presentation inside one centred `max-w-xl` column shared with Over's main: a tile-backed decorative 2-1-3 pixel podium on scheme-aware gold/silver/bronze tokens (gold 90, silver 66, bronze 48 px steps, 40/34/34 avatars, mono names, numeric score slots), a compact `Winning card · round {n}` panel with inline mini green → red cards (no full-size confirmation `Card`) and owner line, and a styled ranked Final standings panel with decorative proportional score bars (`score / topScore`, 0 when all scores are 0) and rounds played, followed by Over's History/My seat links (44 px), People's Choice and podium awards. The over layout and result CSS rides the lazy Sheets chunk (`styles/over.css`), and the winner line keeps the existing `over.winner` copy ("Winner: {name}"). The mockup's bottom actions ("See every round" / "Back to home") are not built; the existing History and My seat links stay. `m6-table-ui.html#over` remains the visual reference; the `preview/m6-table-ui-*.png` renders predate this build and are not regenerated; LLD 7 wins on any disagreement.

**Felt green card edge and deck (#231).** Production draws the felt green card with a 3 px inset dark pixel edge (`--color-card-edge` `#1A1A1A` light / `#050505` dark) rather than the mockup's cut-corner clip-path, and a decorative face-down deck of three stacked 24 by 36 px red backs beside it, shown whenever the standalone green is drawn (submitting or judging, the hand included), hidden with the result frame and absent in lobby and writing; deal flights start from the deck's measured box. The mockup frames and `preview/m6-table-ui-*.png` renders predate this build; `m6-table-ui.html#deal` remains the visual reference and LLD 7 wins on any disagreement.

**Felt centre labels (#232).** Production draws the decorative `aria-hidden` centre label in the lobby and writing phases: a 68 by 96 px box at the centre of the felt carrying the room code and the existing `lobby.waiting` line for non-host viewers (the host sees the room code alone; a broadcast spectator sees the waiting line only), and in writing the two lines `Writing` and `{n} of {m} done` (uppercase via the existing text class) counted from present seats with `status === "ready"` as done, never from `progress`. The label uses the existing white `card-green-text` token on the felt (contrast-pinned in both schemes), the mockup's shadow is dropped, and the label is absent in submitting, judging and over, with no deck in lobby or writing. The lobby spectator Board carries the same `lobby.waiting` line as plain text (a spectator has no room code), so the `aria-hidden` label has an accessible equivalent. The mockup's shorter "Waiting for the host" line and its 90 px label width are proposals: the shipped label reuses `lobby.waiting` and is narrower to stay 2 px clear of the #231 deck box; `m6-table-ui.html` and `preview/m6-table-ui-*.png` predate this build and LLD 7 wins on any disagreement.

**Pixel start screens and Past games page (#255, #259).** `m6-table-ui.html` draws the Start screens group as
`home`, `past-games` and `host-games`: `home` keeps only unfinished games and shows the shared Live / Past games switch
(`nav` named "Games", route links styled as tabs, 44 px targets, `aria-current="page"`) once a finished game is known;
`past-games` is `/games` with Past games current, remembered and hosted rows once each with short dates, "Show more" and
"Back to home"; `host-games` puts "Create a game" first with the full form (host name, score target, profanity filter and
content pack), lists only unfinished hosted games, keeps "Show more" while `next` exists, and shows a 44 px "Past games"
link only when a loaded hosted page includes a finished or ended game. Those three frames follow the shipped #259 start screens' structure, copy, switch states and pixel tokens (built in production through the lazy-only `ui/pixel.tsx` primitives), and drop the unshipped notification bell, avatar/turn chip and "Signed in as" line, but they remain proposals with mockup-only details: the gold square before every `h2.px-sec` (`.px-sec::before`), the special 24 px centred room-code input (`.px-field.code`; production uses the same `Field` for both), the host create form's Score target / Profanity filter / Content pack inside `.px-panel` rows with a fake `.px-toggle` (production uses plain `PIXEL_ROW` labels with a native select, checkbox and radios), and 46–52 px control heights (production uses a 44 px target floor, with fields rendering at 46 px). Shipped labels also stay at the 14 px type floor (LLD 7 §9.1), not the mockup's 10–12 px micro-type, and the start screens render no row avatars. The preview PNGs predate this build and are not regenerated; LLD 7 wins on any disagreement.

## M10 deck library mockups

`m10-decks.html` draws the proposed screens for personal decks (M10) in the same pixel style: saving a red card
while writing, from the hand and from a round result; sharing up to 10 cards into a game; keeping saved cards
with an email sign-in; and the deck list and deck screens. It takes the same `?theme=dark` and `?screen=<id>`
parameters; the ids are `save-writing`, `save-hand`, `save-result`, `share-signin`, `share-picker`, `share-done`,
`claim-signin`, `claim-email`, `claim-sort`, `home-decks`, `decks`, `deck-detail`, and the groups `save`, `share`,
`claim`, `library`. Previews: `preview/m10-decks-{light,dark}.png`. The design is [LLD 8](../lld/08-deck-library.md); nothing
here is built.
