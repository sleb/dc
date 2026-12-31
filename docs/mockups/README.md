# Game UI mockups

`m6-table-ui.html` is a static, self-contained gallery of the live game UI in
[LLD 7](../lld/07-web-client.md) §7.2–§7.3, drawn with the tokens from LLD 7 §9.1. It covers the start
screens (home, past games, host games) and the polished table screens. It is a design aid:
hand-written HTML/CSS, not production code, not wired to the app and not a test. Where a mockup and
the LLD disagree, the LLD wins.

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

## Where the gallery differs from the app

The frames are proposals, and the pixel style is not taken from the screenshot in issue #53. The
`preview/m6-table-ui-*.png` renders are stale: they predate later frames and changes to the app. Where a frame and the app
differ, [LLD 7](../lld/07-web-client.md) wins.

| Frame or part | The app, where it differs |
|---|---|
| `lobby`, `spectator-10`, `landscape`, `layouts` | These draw the current round felt and seat positions; every other table frame shows an earlier ellipse and seats. |
| Seats | The full seat (1 to 5) is a transparent 80 by 120 px stack with a 40 px avatar tile; 6 to 10 use compact 56 by 64 px plates. |
| Avatars | Expressions, one-shots, idle and waiting pose loops are not drawn. There is no seat face-down chip: the card back sits in the pool. Where the judge-only `bob` differs, LLD 7 wins. |
| Lobby | No standings band or header slot. The host has editable settings, one static pack chip and a sticky Start bar, not a read-only chip row. |
| `writing` | The primer is a bordered panel with 14 px `GREEN`/`RED` chip labels and newer wording. Rows are numbered, the save chip and count are in the header bar, and the confirm region is sticky. |
| Standings HUD | A tinted band with 6 by 4 px padding; the mockup's 14 px `.hud` padding is mockup-only. |
| `deal` | 24 by 36 px solid-red backs fly from the measured box of a three-card face-down deck beside the green card. |
| Felt green card | A 3 px inset pixel edge, not a cut-corner `clip-path`. |
| Pool cards | Face-up cards on the felt carry no text, only a small mark; the reveal list carries the text. |
| Felt centre | Lobby and writing show a 68 by 96 px label: room code and "Waiting for the host to start.", or "Writing" and the done count. |
| Scene width | Fluid, 360 to 480 px with side gutters; the mockup uses a fixed width. |
| `host-pitch` | The frame has a "Spectators may vote" toggle, which the console does not, and omits the player rows. |
| `result` | The winning card is wider and shorter (116 by 64 px full, 104 by 72 px compact), so the 80-code-point worst case fits; sparkles sit slightly inboard, seat bubbles sit inside the seat, and the standalone green card hides. |
| `over` | The mockup's "See every round" and "Back to home" actions are not built; History and My seat links stay. |
| `home`, `past-games`, `host-games` | Mockup-only: the gold square before section headings, the 24 px centred room-code input, the panel rows and toggle in the create form, 46 to 52 px controls and 10 to 12 px micro-type. The app uses a 44 px target floor, a 14 px type floor and no row avatars. |

## M10 deck library mockups

`m10-decks.html` draws the proposed screens for personal decks (M10) in the same pixel style: saving a red card
while writing, from the hand and from a round result; sharing up to 10 cards into a game; keeping saved cards
with an email sign-in; and the deck list and deck screens. It takes the same `?theme=dark` and `?screen=<id>`
parameters; the ids are `save-writing`, `save-hand`, `save-result`, `share-signin`, `share-picker`, `share-done`,
`claim-signin`, `claim-email`, `claim-sort`, `home-decks`, `decks`, `deck-detail`, and the groups `save`, `share`,
`claim`, `library`. Previews: `preview/m10-decks-{light,dark}.png`. The design is [LLD 8](../lld/08-deck-library.md); the bookmark controls are built, and the share, claim and library screens are not (M10).
