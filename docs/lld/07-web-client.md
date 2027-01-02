# Deep Cuts: LLD 7, Web Client (PWA)

Status: Built: the app shell, sessions, data and command layers, drafts, screens, table scene, offline shell, update flow, bookmarks and tests (sections 1–12). Designed only: push, install and permission flows and the banner, title and badge turn cues (sections 8, 11, 12) (M7); spectator entry, voting, write-in and redraw (sections 3, 7) (M8); the claim, sort, share and deck screens, designed in LLD 8 (M10); the production env file (section 2) (M9); host sign-out and nightly browser runs (sections 7, 11) (no milestone).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1), [02-view-projector.md](./02-view-projector.md) (LLD 2), [03-game-store.md](./03-game-store.md) (LLD 3), [04-identity-sessions.md](./04-identity-sessions.md), [05-command-api-contracts.md](./05-command-api-contracts.md) (LLD 5), [06-notifications-scheduler.md](./06-notifications-scheduler.md) (LLD 6). Issues → "Open questions / conflicts". HLD C1-C4 mapped (12); new **WC1 onward**.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Framework and build | React 19, Vite, TypeScript strict, Tailwind CSS 4 (`@tailwindcss/vite`), `vite-plugin-pwa` | tech-stack 2 |
| Router | `wouter` (~2 KB) | 6 routes, no loaders |
| State management | **No state library.** Three `useSyncExternalStore` stores (`session`, `game`, `ui`) + component state | One doc/viewer; C1 boundary |
| Firebase SDK | Modular: `app`, `auth`, `firestore`, `functions`, `app-check`, `messaging` (lazy) | Bundle budget (10). `messaging` not built (M7). |
| Firebase app layout | Default app: host session; named `game-{gameId}` per game: seat/anonymous sessions (LLD 4 1) | Joining B must not sign out A/host |
| Optimistic UI | **None for game state.** Only selection, draft + in-flight indicators | C1 |
| Firestore persistence | **Enabled**, multi-tab, every Firebase app; cleared on sign-out/leave/removal; cache snapshots stale; commands wait for server-confirmed snapshot | Round-doc cache (LLD 2) |
| Service worker | `vite-plugin-pwa` `injectManifest`, **one** worker `/sw.js`: precache, raw `push`, `notificationclick`, receipts; no Firebase SDK | Custom push. `push`, `notificationclick` and receipts: not built (M7). |
| Update flow | `registerType: "prompt"`; "Update available" banner; hard block `CLIENT_OUTDATED` | LLD 5 2.6; no reload while typing without consent |
| i18n | English only; no library; typed `src/i18n/en.ts` + `t()`; lint bans literal UI strings | No ICU runtime |
| Analytics | None; no third-party scripts except reCAPTCHA Enterprise (App Check) | Privacy, R1 |
| Component tests | `bun test` + happy-dom + Testing Library (not Vitest) | LLD 0 6 runner |
| Fixtures | Golden `ViewDoc` JSON from Projector tests into `packages/contracts/fixtures/` | only `@dc/contracts` (LLD 0 P5) |
| Theme | System default; manual light/dark override stored locally | 9.1 |

## 2. Architecture

### 2.1 Folder structure (`apps/web`)

```
apps/web/
  index.html  vite.config.ts  tsconfig.json  tsconfig.test.json  tsconfig.node.json  .env.staging  .env.emulator  .env.production   # Vite .env.<mode> names, LLD 0; .env.production not built (M9, no prod project); tsconfig.node.json covers vite.config.ts
  public/  icon.svg (any and maskable)
  src/
    main.tsx                 # boot: capture #k, stored theme, default app (App Check first), render, register the worker (section 2.4)
    vite-env.d.ts            # /// <reference types="vite/client" />, so tsconfig.json keeps `types: []`
    app/                     # App.tsx, routes.tsx (the one route table), ErrorBoundary.tsx, BlockedScreen.tsx, NotFound.tsx, blocked.ts (checkEnvelope, probeAppCheck), services.ts (what the screens do outside React; `hostUser.ts` carries the lazy host auth hook) and live.ts (its real binding), safeNext.ts, version.ts (the soft `sv` and worker-update store), UpdateBanner.tsx, outdatedRecovery.ts
    firebase/                # config.ts, appcheck.ts, apps.ts (defaultApp, gameApp, deleteGameApp), auth.ts (authOf), serverRead.ts (serverGet), callable.ts (callCallable, the only callable transport; the command client wraps it), persistence.ts (the one initializeFirestore call), emulator.ts (the emulator build's wiring)
    session/                 # boot.ts (captureBoot, pending #k, pasted links), resolve.ts, redeem.ts, registry.ts (seats and remembered games over lib/kv), seatProbe.ts (probeSeat, watchSeat, onNotAuthorized), sessionStore.ts (startSession, restartSession, markSeated, askSwitch, useSession, blockApp, markNeedsLink), live.ts (the real IndexedDB/Auth/callable wiring), join.ts, seatName.ts, emailLink.ts (send limits, sign-in error copy), cleanup.ts (WC15)
    game/                    # GameSession.ts (listeners, poll, backoff, probes, holds, useGame, the all-rounds query), viewReducer.ts (GameState and the pure version rule), rounds.ts, live.ts (the real Firestore/Auth/timer wiring), screenFor.ts (and SCREEN_MAP), announce.ts (the one live region's copy), departures.ts, focus.ts (own-change focus), leaders.ts
    commands/                # client.ts (one command client per GameSession), intent.ts (slots, payload equality), retry.ts (the retry loop), errorCopy.ts, host.ts (deleteGame, reissueRejoinLink; not command-client commands)
    drafts/                  # merge.ts (mergeKey, merge3), draftStore.ts (debounce, mirror, own echo, flags, finish), live.ts (the real clock/storage binding)
    notify/                  # status.ts, register.ts, install.ts, badge.ts (M7; not built)
    sw/                      # sw.ts (injectManifest source: shell precache, navigation fallback, SKIP_WAITING) and register.ts (hand-rolled registration and update flow); receipts.ts is M7
    screens/                 # Home, PastGames, HostHome, HostFinish, Join, JoinForm, PasteLink, NeedsLink, SwitchSeat, Game, Lobby, Me, Write, Ready, Hand, Submitted, JudgeWait, JudgeReveal, JudgingWait, SitOut, Paused, Board, Over, ResultPanel, DepartureNotice, TalkPicker, Departed, Gone, History, HostConsole; helpers commandUi, roundUi, selection, standings, writingPrimer (WritingPrimer and WriteIntro). HostHome, HostFinish, PastGames, Me, History and HostConsole are lazy chunks; Me also carries ResultPanel, and Sheets (ui/) also carries writingPrimer/WriteIntro, TalkPicker, TalkBubbles, DepartureNotice, NeedsLink and PasteLink
    ui/                      # ConnectionChip, kit (Button, Field, Loading, Link), dialog.tsx (Dialog, Confirm; lazy-only in the Sheets chunk), SceneHeader (the table header bar: slot, Host console and My seat icon links) and SceneHeading (a screen's title and subtitle, portalled into that slot), Sheets (share, save-your-link, writingPrimer/WriteIntro, TalkPicker, Confirm, Dialog, Bookmark, useSavedCards; lazy), Card, Toast, CopyButton, PitchSwitch, roving.ts, LiveRegion (mounted once per route shell), announce, TableContext
    bookmarks/               # model.ts (saves path and cardsOf-aligned saves-doc parse), state.tsx (one shared lazy saves listener with error retry/backoff, pending/rejection state, useSavedCards), Bookmark.tsx (the 44 px aria-pressed control; lazy via Sheets); no entry import
    i18n/                    # en.ts, t.ts, lazyCopy.ts (copy read only by lazy routes, including the table-talk picker, bookmarks and the leave warning), prompts.ts (writing examples, a lazy chunk)
    lib/                     # store.ts (createStore, useStore), kv.ts (KeyValueStore, idbKv), storage.ts (guarded storage, key builders), uiStore.ts (the open sheet), theme.ts (`dc.theme`, `data-theme`, the two metas), reduceMotion.ts (`dc.reduceMotion`), retryPolicy.ts
    table/                   # the table scene (section 7.1a): slots.ts, selectTable.ts (the one view reader), sprite.ts, avatarState.ts, useAvatarClock.ts, Avatar, Seat, seatCaption, Pool, TableScene, useReducedMotion
    motion/                  # scripted table motion (section 7.1a): plan.ts (pure planMotion, capPlan), queue.ts, stage.ts (WAAPI; lazy, carries plan and queue), useMotion.ts (the driver and skip handlers)
    styles/index.css         # Tailwind @theme tokens (section 9.1); System / Light / Dark overrides and color-scheme; avatar keyframes
```

Screens act only via `Services` (`app/services.ts`), faked in tests; tests beside code (`*.test.ts(x)`). Effectful modules take injected deps last; only real deps touch `window`, `indexedDB`, Firebase. `apps/web/test/`: happy-dom preload, fixtures, fakes. Imports `@dc/contracts` only (LLD 0 P5); `console.*` banned in `src` (`no-console`; tests exempt; WC5).

### 2.2 Routes and deep links

**Not built (M7).** The push deep link, and notification settings on `/g/:gameId/me`.

| Route | Screen | Notes |
|---|---|---|
| `/` | Home | join form (code + name), "Paste a link", "Your games" (unfinished: host list + remembered seats), shared Live/Past switch (`<nav aria-label="Games">`) once a finished game known (Live → `/`, Past → `/games`), "Host a game" |
| `/games` | Past games | Past current, finished games known to device, newest first. Lazy like History; no `WithGame`; any state |
| `/host` | Host home | Pixel (9.1): email-link sign-in, or "Your games" with "Create a game" first, unfinished hosted only (`phase` ≠ FINISHED/ENDED), "Show more" while `next`, "No games yet." only when no loaded page has unfinished rows and `next` null, 44 px "Past games" to `/games` once a page includes FINISHED/ENDED |
| `/host/finish` | Email-link completion | `isSignInWithEmailLink`, `replaceState` to `next` (LLD 4 3.1); `next` starts `/` not `//` |
| `/g/:gameId` | Game (phase-dependent screens) | Invite, push deep, rejoin (`#k=`) links land here |
| `/g/:gameId/history` | History | All round docs (session all-rounds query); host may remove resolved card. Any live session; `followAllRounds()` idempotent |
| `/g/:gameId/host` | Host console | Host session, or seated host with `you.isHost`; others redirect `/g/:gameId` |
| `/g/:gameId/me` | My seat: copy link, notifications, leave | |
| `*` | Not found | Link to `/` |

- **Push deep link** `/g/{gameId}`: worker focuses open window + posts `{type: "navigate", url}` or opens one; no notification state (WC10). **Invite** `/g/{gameId}` no session → join form; 4-letter code via Home. **Rejoin** `/g/{gameId}#k={secret}` (2.4). Manifest `scope: "/"`, `start_url: "/"`, `launch_handler: { client_mode: "navigate-existing" }`.

### 2.3 State management

**Not built (M7).** `installPrompt` and `notifStatus`.

```ts
// Each store: getSnapshot(), subscribe(), plus a few actions. ~30 lines each; no library.
sessionStore  : { state: SessionState }                       // per open game: who am I, which Firebase app
gameStore     : GameState      // game/viewReducer.ts; the instance is GameSession.store, there is no gameStore file
uiStore       : { toast, theme, installPrompt, notifStatus, updateReady }
```

- `GameSession` (one per open game) owns listeners, poll timer, command client; sole writer of `gameStore`. Read via `useGame(selector)`, call `session.send(...)`.
- **`GameState`/`GameSession`.** `GameState = {view, viewsRev, draftRegion: {seq, draft}, rounds, allRounds, confirmed, conn, cause, updateNeeded, spectatorUnavailable}`. Held session re-opens on target change while `live` (seat switch changes `playerId`), disposing old listener.
  - `confirmed` never reverts; `conn` (`connecting`, `live`, `saved`, `offline`, `reconnecting`) display-only; `updateNeeded` until reload; hard blocks outside (`blockApp`).
  - Exposes `gameId`, `kind`, `appName`, read-only `store`, `signal` (aborted on dispose), `applyCommandResult`, `followAllRounds()`, `resync()`, `dispose()`, the own-doc seam `ownerUid()` (seat uid on the game app, host uid on the default app), `listen(path, next, error)` (one listener on this session's app, closed by the returned detach or dispose), `saveCard(request)`, `refreshTokens()`/`appCheckToken()`/`probeSeat()` (the §3.3 auth recovery primitives used by lazy own-doc callers) and `after(ms, cb)` (the session clock timer, cancelled by detach or dispose and released when it fires);
  - self-disposes when session leaves `live`.
  - `createGameHolds(deps)` keeps one per held game via `GameHoldsContext` (`App`); `/g/:id*` screens read `GameContext` (`useGame`, `useGameSession`).
- **Session commands.** `send(type, payload): Promise<Outcome>`, `retry(slot)`, `commands` (read-only `{slots}`; `useCommand(slot)`). Read `useGameSession()` each render (instance may replace; in-flight commands go with it). `GameDeps`: `command`, `saveCard`, `refreshTokens`, `uuid`, `random`, `now`, `session` (guarded `sessionStorage`) + Firestore/Auth/timer deps.

### 2.4 Boot sequence and the `#k=` fragment (LLD 4 sections 4.5, 5, 10)

```ts
// main.tsx, runs synchronously before React mounts and before any third-party script loads
const m = /^#k=([A-Za-z0-9_-]{22})$/.exec(location.hash);
const g = /^\/g\/([A-Za-z0-9]{20})\/?$/.exec(location.pathname);
export const pendingRejoin = m && g ? { gameId: g[1]!, secret: m[1]! } : null;   // module memory only, never stored before redeem
if (location.hash && !pendingRejoin) history.replaceState(null, "", location.pathname + location.search);   // stray fragment: drop it
```

Redeem (`session/redeem.ts`), run by Game route when `pendingRejoin` is set:

1. `rejoin({v, gameId, secret})` via game's named app (guest allowed).
2. `ok:true`: if game app seat session has **different** `playerId`, ask "This device is signed in as {name} in this game. Switch to this link?" before sign-in; then `signInWithCustomToken(token)`, store `{secret, playerId}` in IndexedDB `seats[gameId]`, **then** `history.replaceState(null, "", "/g/{gameId}")`, clear variable. Name: one read of current seat view (`session/seatName.ts`, 3 s max); failure → generic copy. "Keep this seat": keep session/secret, strip fragment, discard link.

   Switch re-opens held `GameSession` (3.1), updates registry `name`. Same question guards `joinGame` (Home room-code, invite form) when response names a held seat/host game; "Keep this seat" drops pending join key; server-created player stays for host removal.

   Pasted rejoin on Home/recovery: parsed from any origin, memory only, redeemed. Storage failure after sign-in: redeem stays done, fragment/variable kept, registry `role: "seat"`.
3. `NOT_FOUND` (LLD 4 ID10): strip fragment, delete variable, show `LinkInvalid` ("This link doesn't work any more. Ask the host for a new one."). `RATE_LIMITED`: strip, show wait time. Silent-recover `NOT_FOUND` deletes stored secret if still the one tried.
4. Transient (`unavailable`, `deadline-exceeded`, `aborted`, offline, `internal` while offline): **keep** fragment/variable; backoff retry + `online`; reload also works. Strip fragment only after definitive answer. `internal` online or `unauthenticated` with passing App Check probe retries once. `CLIENT_OUTDATED`/failed probe → hard block; else "couldn't confirm your link" (`needsLink`, `failed`). Captured fragment kept; pasted link has none (reload drops module secret). Shared failed copy: "Paste it again, or reload if it came from the address bar".

`hashchange` for pasted link on same game reloads + reruns. Boot applies `dc.theme` before `createRoot` (no flash), registers `/sw.js` after default app; no-SW browsers skip. Hosting `Referrer-Policy: no-referrer`; `<meta name="referrer" content="no-referrer">`; secret never in path/query/log/route state/notification URL/SW message (WC6).

## 3. Sessions and connection

### 3.1 Firebase apps and App Check

```ts
// firebase/apps.ts
export const defaultApp = () => getApp();                                    // host session; also pre-membership callables. App Check, then initPersistence
export function gameApp(gameId: GameId): FirebaseApp {
  try { return getApp(`game-${gameId}`); } catch {}
  const app = initializeApp(CONFIG, `game-${gameId}`);
  initAppCheck(app);                                                        // BEFORE any callable or listener (LLD 0 section 2)
  initPersistence(app);                                                     // firebase/persistence.ts: persistent multi-tab cache
  return app;
}
```

- **App Check** (`firebase/appcheck.ts`): `initAppCheck(app, { appEnv, recaptchaSiteKey, debugToken }, deps?)` → `initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(SITE_KEY), isTokenAutoRefreshEnabled: true })` on default + named apps. Staging + non-empty `debugToken` (`VITE_APPCHECK_DEBUG_TOKEN`) sets `globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN` first (LLD 0 7).
  - `VITE_APP_ENV=emulator` → `undefined`; emulator build uses unsigned-token `CustomProvider` + emulator hosts (`firebase/emulator.ts`).
  - `apps.ts` gates on literal `import.meta.env.VITE_APP_ENV === "emulator"`. Hosts: Auth `127.0.0.1:9099`, Firestore `8181`, Functions `5001`. Production never sets debug token; `vite.config.ts` fails non-`staging` build while token present.
- **Auth** (`firebase/auth.ts`, 5.2): `authOf(app)` → `initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] })` once per app (cached): `getAuth` persistence order minus popup/redirect resolver; lint bans `getAuth`.
- **Failure handling.** App Check failure → `permission-denied` listeners, `unauthenticated` callables. Probe `getToken(appCheck)` once: throws → `BlockedScreen("appcheck")` ("We couldn't verify this browser. Turn off content blockers for this site and retry."); succeeds → denial real. Seat view listener runs seat probe (3.3): revoked → `NeedsLink`; spectator unavailable; others backoff. Denied poll/round read ignored.
- **Order** (`firebase/apps.ts`, deps injectable): `gameApp` creates `game-{id}`, App Check, cache; `defaultApp` same (host session cached; WC15 never clears it). `persistence.ts` holds only `initializeFirestore`. `callable.ts` `callCallable(name, req, deps)` adds `v`, parses `CALLABLES[name].res`, throws `CallError`; `session/live.ts` `callOn(app, name, req)`.
- Named app lives routes + 30 s: `/g/:id*` holds game; 30 s after last release `GameSession` disposes, `deleteGameApp` removes `game-{id}` (never default); new hold within 30 s keeps both. Auth in IndexedDB; re-entry recreates app; no attach/probe until `authStateReady()`. `deleteGameApp` removes `fire_app_check_game-{id}` div.

### 3.2 Session resolution at `/g/:gameId`

**Not built (M8).** The two "Watch" transitions: nothing signs a browser in anonymously, so step 4 is never reached from the app.

```mermaid
stateDiagram-v2
    [*] --> Boot
    Boot --> Redeeming: #k present
    Boot --> Resolving: no fragment
    Redeeming --> Live_Seat: rejoin ok, custom token signed in
    Redeeming --> NeedsLink: NOT_FOUND / RATE_LIMITED
    Resolving --> Live_Seat: game app has seat user (uid seat:...)
    Resolving --> Live_Host: default app host user and own view doc exists
    Resolving --> Resolving_Recover: remembered game, no Auth user
    Resolving_Recover --> Live_Seat: stored secret rejoin ok
    Resolving_Recover --> NeedsLink: no secret / NOT_FOUND
    Resolving --> Invite: nothing known for this game
    Invite --> Live_Seat: joinGame ok
    Invite --> Live_Spectator: "Watch" (anonymous sign-in + spectate)
    Live_Seat --> Departed: DepartedView
    Live_Seat --> NeedsLink: token refresh fails / NOT_AUTHORIZED probe (reissued)
    Departed --> Live_Spectator: "Watch" (signOut, anonymous, spectate)
    Live_* --> Gone: own view doc missing from server
    Live_* --> Blocked: CLIENT_OUTDATED / ViewDoc.schema > VIEW_SCHEMA / App Check probe fails
```

Resolution order (first match wins), `session/resolve.ts`:

1. Game app signed-in user uid `^seat:{gameId}:` → seat session.
2. Default app non-anonymous host user + (registry `role: "host"` or one-shot `getDocFromServer(views/{hostUid})` exists) → host session (doc key `hostId`, LLD 2 3.4).
3. Registry game, stored secret, no user → silent `rejoin`.
4. Game app anonymous user → spectator.
5. Else `Invite`.

In an open session a server-confirmed missing view doc is `Gone` (`GameSession.read`; a missing cached one waits). `Invite` comes only from the resolution above, when nothing is known for the game. A seat's cold reopen of a deleted game lands on `NeedsLink` (revoked): its `seats` doc is gone too, so the read is denied rather than answered as missing.

`NeedsLink` = R4 recovery: "We can't find your seat on this device. Open your personal link, or paste it here. Lost it? Ask the host to reissue it." with paste field (`{origin}/g/{id}#k=...` or bare secret) and player name if remembered. **Host** re-signs in (`/host`): `listGamesByHost` repopulates; open `needsLink`/`invite` games re-resolve (not `gone`/`departed`, live, in-flight).

### 3.3 Auth handling details

- **Host.** `sendSignInLinkToEmail(auth, email, { url: origin + "/host/finish?next=%2Fhost", handleCodeInApp: true })`; email in `localStorage["dc.hostEmail"]` for same-device finish, else asked (LLD 4 3.1). On sign-in: `hostProfile({v})` once, `listGamesByHost`. Cooldown 60 s/send, 5/hour. Errors: `auth/invalid-email`, `auth/expired-action-code`, `auth/invalid-action-code` ("This link has expired or was already used. Send a new one."), `auth/too-many-requests`, `auth/network-request-failed`.
- **Installed iOS PWA** (LLD 4 oq 10): email link opens in Safari (separate storage). `/host/finish` + Home offer **"Paste your sign-in link"** → `signInWithEmailLink(auth, email, pastedUrl)` (code consumed there).
- **Seat.** `signInWithCustomToken`; ID tokens refresh hourly (LLD 4 4.5). Detection explicit (not `onIdTokenChanged`):
  - (a) forced `getIdToken(true)` at start, `visibilitychange` visible, `online`, listener `permission-denied`; rejection `auth/user-token-expired`/`user-disabled`/`user-not-found`/`invalid-user-token` → reissued/removed;
  - (b) command `NOT_AUTHORIZED` + `detail: "seat_revoked"`.
  - Either → `NeedsLink`: `probeSeat`, `watchSeat`, `onNotAuthorized` (`session/seatProbe.ts`), attached by `GameSession`/command client unless tombstone/deleted game explains removal (`gone`/`departed`; `markNeedsLink` ignored once set).
  - Failed/transient refresh on denied listener is not revocation: backoff re-attach, "Reconnecting"; `seat_revoked` catches stale `ep` (LLD 4 K-B).
- **Revoked-seat classification.** `assertSeatLive` failure → `NOT_AUTHORIZED` + `detail: "seat_revoked"` (`DETAIL_BY_CODE`) → `NeedsLink`, no probe. Without `detail`: `NOT_AUTHORIZED` forces `getIdToken(true)`; above-code rejection = revoked; success = role rejection (generic copy).
  - The lazy bookmark `saveCard` caller follows the same policy: a thrown `unauthenticated` refreshes both tokens once and retries the same request, then on persistent auth probes App Check (failure blocks the app) and the seat (revoked → `NeedsLink`), while a `NOT_AUTHORIZED` reply routes `seat_revoked` straight to `NeedsLink` and probes only without detail; a host is never seat-probed.
- **Removal race on cold reopen** (accepted v1). The seat probe can precede the tombstone view, showing "link replaced" instead of "removed".
- **Spectator.** `signInAnonymously(gameAuth)`, `spectate({v, gameId})`, `onSnapshot(views/spectator)`. `available:false`, or `permission-denied`/`view: null` → "Spectating isn't available for this game" (LLD 3 3.2). Votes local per game (`dc.votes.{gameId}`, LLD 2 oq 5). Sign-in, the `spectate` call and votes are not built (M8).
- **Leave this device** (`/g/:id/me`): `unregisterPush` (LLD 6 2.3), `signOut(gameAuth)`, delete IDB seat secret + registry entry, remove `dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*`, `dc.intent.{gameId}.*` (`sessionStorage`; `clearGameLocal`), then `terminate` + `clearIndexedDbPersistence` (10.2). Seat stays. `unregisterPush` is not built (M7).

## 4. Data flow: views, rounds, staleness

### 4.1 Listeners

```ts
// game/GameSession.ts
const viewRef = doc(db, "games", gameId, "views", docId);         // docId: seat uid | hostId | "spectator"
this.unsub = onSnapshot(viewRef, { includeMetadataChanges: true }, (snap) => {
  if (!snap.exists()) return snap.metadata.fromCache ? this.waitForServer() : this.setGone();   // missing from SERVER = deleted (LLD 3)
  const raw = snap.data();
  if (typeof raw.schema !== "number" || raw.schema > VIEW_SCHEMA) return this.block("schema");   // WC11: envelope version FIRST, before any parse
  const parsed = ViewDocLooseSchema.safeParse(raw);
  if (!parsed.success) return this.updateNeeded();                 // never crash on a doc we cannot read: "Update needed" banner, keep last view
  this.apply(parsed.data, snap.metadata.fromCache ? "cache" : "server");
}, (err) => this.onListenError(err));                              // permission-denied: probe (3.1), spectator doc: "unavailable"
```

- **Schema check before parsing.** Strict/loose schemas pin `schema` to literal (LLD 5 2.5). Listener + server reads check raw `schema` first: `> VIEW_SCHEMA` → hard-block (8.5); only equal parsed.
- **Unknown enum values.** New server may add enum member (`YouTurn`, `phase`, `status`, `audience`) without bumping `schema` (LLD 5 2.5); loose schemas accept any string (`z.union([z.enum(TUPLE), z.string()])`); typed value hits default `switch` branch (`screenFor` → `unknown`) → "Update needed" banner (WC11).
- One listener per open game, one document; same snapshot carries `draft` region (6.3).
- **Rounds.** Single-doc listener on `rounds/{view.resolved}` (`game/rounds.ts`) feeds result toast; error → re-attach on next view snapshot. `Over`/`History` call `GameSession.followAllRounds()`: `onSnapshot(query(collection(.., "rounds"), orderBy("round")))` once; merges into `GameState.allRounds` by `round`, keeps last good map on loose-parse failure, tolerates query error, detaches on dispose. Session-scoped: stays, re-entry no second, direct History works; no `readRound(n)`.
- **`resolved` handshake (F6').** `view.resolved = n` with `rounds/n` absent → toast skeleton, server read (4.3) after 3 s and 10 s (dropped if the listener delivered the doc before it answered), no names/card text until doc arrives. Names from `view.players[]` (round docs hold ids only).
- **Cached boots.** `metadata.fromCache` paints fast, leaves `confirmed = false` (WC14): chip "Saved copy", commands disabled; first server snapshot/read flips `confirmed = true`. No server snapshot within 8 s → client server read; failure → `offline`. `permission-denied` read is not offline. Chip order: offline, reconnecting, saved copy, live. Listener attaches after Auth; doc id = uid/`spectator`.

### 4.2 Version rule (V6, PJ10, LLD 2 section 8.4)

```ts
// game/viewReducer.ts  (pure; unit tested)
const older = (v: number, r: number, sv: number, sr: number) => v < sv || (v === sv && r < sr);   // lexicographic (version, viewsRev)
export function applyViewDoc(s: GameState, d: ViewDocLoose, src: "cache" | "server" | "poll"): GameState {
  // The envelope schema is checked on the raw doc before any parse (4.1); a parsed doc cannot carry a newer one.
  if (d.view === null) return { ...s, spectatorUnavailable: true };         // disabled spectator doc: keep the last view
  const draftRegion = applyDraftRegion(s.draftRegion, d);                    // ordered by draftSeq, so it applies even to a stale view region
  if (s.view && older(d.view.version, d.viewsRev, s.view.version, s.viewsRev)) return { ...s, draftRegion };   // WC1: stale view, discard (equal pair is accepted)
  const confirmed = s.confirmed || src !== "cache";
  const spectatorUnavailable = src === "cache" && s.spectatorUnavailable;    // a cached view does not lift a denial
  return { ...s, view: d.view, viewsRev: d.viewsRev, draftRegion, confirmed, spectatorUnavailable };
}
export function applyDraftRegion(r: DraftRegion, d: ViewDocLoose): DraftRegion {
  return d.draftSeq !== undefined && d.draftSeq >= r.seq ? { seq: d.draftSeq, draft: d.draft ?? null } : r;   // ordered by draftSeq, not version
}
// Command responses carry a bare GameView (LLD 5 section 3.3), no envelope and no draft region.
export function applyCommandResult(s: GameState, r: { view: GameViewLoose; version: number }): GameState {
  if (s.view && r.view.version < s.view.version) return s;                  // WC1 on view.version only; r.version is NOT an ordering key
  return { ...s, view: r.view, confirmed: true };                           // viewsRev and draftRegion untouched
}
```

- View region lexicographic `(view.version, viewsRev)` (K-F, LLD 2 8.2): projector deploy rebuilds at same `version` with higher `viewsRev`, so rebuilt wins; older same-version snapshot discarded. Draft region by `draftSeq`. Never infer stale from `view.version` < response `version`.
- **Command responses** skip `applyViewDoc`: `applyCommandResult` takes `response.view` (`GameView`) + `response.version`, WC1 on `view.version` (equal accepted), keeps `viewsRev`, leaves draft region (`saveDraft` `draftSeq` → draft store, 6.3). Later listener same `version`, same/higher `viewsRev` accepted.
- Every enum `switch` over `phase`, `status`, `turn`, `audience` default sets `unknownValue` → "Update needed" banner (LLD 5 2.5, WC11).

### 4.3 Missing or late snapshots (C2, F3)

| Trigger | Action |
|---|---|
| Mount, `visibilitychange` to visible, `pageshow` (bfcache), `online` | Server read of `viewRef` through `applyViewDoc(..., "poll")` |
| Visible and no server snapshot for 120 s | Same poll |
| Listener error | Backoff re-attach (1, 2, 4, 8, 16, max 30 s), reset by listener server snapshot; polling continues at 30 s |
| Command response | Apply `response.view` immediately via `applyCommandResult` (4.2) |
| Hidden tab | Listener stays (SDK manages); no polling |

**Server read is a transaction `get`, aborted after the read** (`firebase/serverRead.ts`): the callback throws once `tx.get` returns, so nothing is committed. A resolved read-only transaction commits a `verify`, which fails with a logged 400 if the document changed since the read.

- The value is the one as of the read; the version rule (4.2) and listeners cover newer ones. Rules allow it for own/spectator views and rounds; missing → missing; deny what `get` denies; unreachable rejects `unavailable` (~7.5 s); hung connection pends. Probes only; E4 stalled-stream half **not proven** (no open issue tracks it).


## 5. Command layer

### 5.1 Types and call path

`commands/client.ts`: one client per `GameSession`, at `session.send`. Calls `command` callable via `callCallable` (LLD 5 3.3): adds `v = CONTRACT_V`, lenient parse (`CommandResponseLooseSchema`, LLD 5 2.6; `reason`, `detail`, view enums any string).

- Also lenient (`LOOSE_RESPONSES`, outside `CALLABLES`): `rejoin`, `joinGame`, `lobbyInfo`, `spectate`, `createGame`, `hostProfile`, `listGamesByHost`, `signOutEverywhere`, `deleteGame`, `reissueRejoinLink`, `saveCard`, `editDeck`, `startClaim`, `previewClaim`, `claimCards`.
- `saveCard` has a web caller (the lazy bookmark controls and leave-warning listener); `editDeck` waits for the deck screens (10.8), and the three claim callables wait for the claim flow (10.7).

`sv > CONTRACT_V` → reload banner.

```ts
type Slot = "submit" | "pick" | "host" | "draft" | "lifecycle" | "talk" | `vote:${number}`;
type SlotState = { type: ClientCommandType; phase: "pending" | "backoff" | "still_trying" | "limited"; until?: number };
type Message = { key: MessageKey; params?: Record<string, string | number> };
type Outcome =
  | { kind: "applied"; replay: boolean; draftSeq?: number }
  | { kind: "rejected"; reason: string; detail?: string; message: Message; retryAfterMs?: number }  // a definitive body
  | { kind: "failed"; message: Message }   // definitive, no body: bug, limit, sign-in, outdated
  | { kind: "unconfirmed" }                // superseded, disposed or blocked: unknown, never success
  | { kind: "busy" }                       // another command holds the slot
  | { kind: "unavailable" };               // nothing sent: not confirmed (WC14), no view, disposed or blocked

send<T extends ClientCommandType>(type: T, payload: PayloadOf<T>): Promise<Outcome>;  // never rejects
retry(slot: Slot): void;                                                              // same request, same key
readonly commands: Pick<Store<{ slots: Partial<Record<Slot, SlotState>> }>, "get" | "subscribe">;
```

| Slot | Commands |
|---|---|
| `submit` | `confirmSubmission`, `writeIn`, `redraw`. `writeIn`, `redraw` not built (M8). |
| `pick` | `pickWinner` |
| `draft` | `saveDraft` |
| `lifecycle` | `startGame`, `finishWriting`, `leave`, `endGame` |
| `talk` | `setTableTalk` |
| `host` | `updateSettings`, `removePlayer`, `removeCard`, `closeSubmissions`, `passJudging` |
| `vote:{round}` | `castVote`. Not built (M8). |

Map is a `Record` over command types: new type = compile error.

- **Minted once** (WC3): key (lowercase UUIDv4), JSON payload copy (drops `undefined`), `expectedVersion = view.version` at tap for `REQUIRES_EXPECTED = {confirmSubmission, writeIn, closeSubmissions, pickWinner, passJudging}` (LLD 5 2.4). Retries reuse request (LLD 5 6.2).
- **Second send on held slot.** `pending`/`backoff`: same type+payload → same promise, no send; else `busy`. `still_trying`: same type+payload retries with key only while `view.version` = mint-time; else new tap supersedes (old → `unconfirmed`; new key + current `expectedVersion`). Empty payloads (`redraw`, `closeSubmissions`, `passJudging`) would otherwise resend earlier. `retry(slot)`/`online` resend with key.

### 5.2 Lifecycle and retries

```mermaid
stateDiagram-v2
    [*] --> Pending: tap (key minted, slot locked, UI shows "Sending")
    Pending --> Applied: ok:true (view applied via applyCommandResult)
    Pending --> Definitive: ok:false (any reason), invalid-argument, resource-exhausted
    Pending --> Backoff: aborted, unavailable, deadline-exceeded, network (same key)
    Backoff --> Pending: delay 0.5,1,2,4,8 s full jitter, max 5 retries; online or Retry skips the wait
    Backoff --> StillTrying: retries exhausted ("Couldn't confirm. Tap to retry.")
    StillTrying --> Pending: tap Retry / online event (full schedule again)
    Pending --> Blocked: CLIENT_OUTDATED (hard block screen)
    Pending --> Pending: unauthenticated -> refresh App Check + ID token once, same key
    Applied --> [*]
    Definitive --> [*]: render copy (section 9.4), key discarded
```

Rules (LLD 5 6.5 binding table, specialized):

| Outcome | Client action |
|---|---|
| `ok:true` | Discard key, apply `view` via `applyCommandResult` (4.2): `leave` tombstone disposes inside apply. `replay: true` same |
| `ok:false` | Definitive: copy for `reason`/`detail`; never auto-retry; discard key; side effects 9.4 |
| `RATE_LIMITED` | Slot `limited` until `retryAfterMs` (default 1000 ms); send meanwhile same rejection (remaining time), no call |
| `aborted`, `unavailable`, `deadline-exceeded` | Backoff same key (35 s client timeout per callable, LLD 5 6.4) |
| `internal`, unparseable response, unrecognised code | Failed `fetch` also reports `internal`: offline → full backoff; else retry once after 1 s, then `still_trying`, keeping key |
| `unauthenticated` | Refresh App Check + ID token once, retry same key. Again: probe App Check (failure blocks); else `failed` ("Please sign in again."); seat probed (`onNotAuthorized`; revoked → `NeedsLink`); host never probed |
| `failed-precondition` + `CLIENT_OUTDATED` | Hard-block (8.5); no further calls; other pending sends resolve `unconfirmed` |
| `invalid-argument` | Definitive client bug; no retry |
| `resource-exhausted` (`LIMIT_REACHED`) | Definitive: "This game has reached its limit." |
| `deleteGame` `NOT_FOUND` | Success (LLD 3 6.4, LLD 5 table). Not a `command`: `commands/host.ts` sends it |

Exhausted retries stay pending until definitive answer, supersede, dispose, hard block: spinner from slot state. Dispose/hard block cancel timers, resolve pending sends `unconfirmed`, ignore late responses. Session disposes 30 s after last `/g/:id*` release (3.1); next tap new key.

Exception: pending `leave` when session becomes `departed`: tombstone written in command transaction; listener may deliver first. Player out either way: intent key removed; outcome follows tombstone reason. `left` only from own leave; `gone` = lobby leave: `applied` (`replay: false`); `removed` = removed before leave committed: `unconfirmed`.

5.4 e2e specs send `startGame`, `removePlayer`, `leave` via real callables, see views change. Rest fake-deps only: real error codes, 35 s timeout, App Check/ID token refresh, listener-before-response ordering unproven. Unknown outcome **never** success (WC4): UI "Couldn't confirm" until view shows effect or response.

### 5.3 STALE and optimistic policy

- **No optimistic UI for game state (WC2).** "Submitted", winner highlight, round change only after view applied. Local-only: card selection, draft typing, confirm spinner, disabled slot.
- **`STALE`**: never resend. Keep selection if card id still in (re-delivered) hand/reveal, else clear; toast "The round changed while you were choosing"; listener re-renders. Withdrawn card (player left/host passed judging, LLD 2 oq 8) while round/phase same → clear, neutral "A card was withdrawn".

## 6. Local-only state, drafts, offline, multi-tab

### 6.1 What is stored where (HLD 3.1)

| Item | Where | Key | Lifetime / on storage cleared |
|---|---|---|---|
| Firebase sessions | SDK IndexedDB, per named app | `game-{gameId}`, default | Gone: `NeedsLink` (seat), re-sign-in (host), new anonymous uid (spectator, local votes lost) |
| Rejoin secret + playerId | IndexedDB `dc/seats` | gameId | "Copy my link", silent `rejoin`. Gone: ask host to reissue (R4) |
| Remembered games registry | IndexedDB `dc/games` | gameId: `{role, name?, lastOpenedAt, lastSeenResolved, lastWaitingOnMe, lastSeenAt, seenDepartures?, finalPhase?}` | Cosmetic; host list from `listGamesByHost`; seat entries via link; switch replaces `name` |
| Unconfirmed red-card/winner selection | memory + `sessionStorage` | `dc.sel.{gameId}.{round.number}` = `{phase, id}` | Same round/phase only while `id` exists; discarded on change (WC8); never sent |
| In-flight idempotency key | memory + `sessionStorage` | `dc.intent.{gameId}.{slot}` | Cleared on definitive answer |
| Pending join key | `sessionStorage` only | `dc.join.pending` = `{key, target, displayName}` | Credential: replay may return token + secret until first sign-in (LLD 4 K-C). |
| Draft mirror | `localStorage` | `dc.draft.{gameId}` = `{red, green, baseSeq, base, dirty}` | Survives reloads; cleared on `finishWriting` ok, `clearGameLocal` on leave/removal/revoked/Gone |
| Spectator votes | `localStorage` | `dc.votes.{gameId}` | Lost with storage; new uid = new vote; cleared on leave/removal/Gone. Writer not built (M8). |
| Notification state | IndexedDB `dc/meta`, `dc-sw/receipts` | `deviceId` (128-bit/install), last token hash, `notif.off.{gameId}`, prompt dismissals, `missedNotices` | Gone: re-register on next opt-in. Not built (M7). |
| Host email | `localStorage` | `dc.hostEmail` | Removed after completion |
| Sign-in sends | `localStorage` | `dc.hostSends` = send times last hour (60 s and 5/hour courtesy limits, 3.3) | Cosmetic; server own limit |
| Theme | `localStorage` | `dc.theme` | Falls back to system |
| Reduce motion | `localStorage` | `dc.reduceMotion` = `on` or `off` | Absent/malformed reads off; `useReducedMotion` ORs system `prefers-reduced-motion` |

**Pending join key**

- Minted per attempt, reused on retries (incl. reload/expiry); deleted after persistence (token + `{secret, playerId}` in `seats`), definitive rejection, or "Keep this seat".
- `RATE_LIMITED` keeps it.
- Never in storage/route state/logs

All access via `lib/storage.ts`, read/write in `try/catch`; every screen renders with empty storage. After join: `navigator.storage.persist()` + one-time **"Save your personal link"** sheet (Copy, Share, Continue) (non-installed Safari evicts storage after 7 days, LLD 4 4.5).

**Idempotency keys across relaunch.** `sessionStorage` plus memory (LLD 5 section 6.3) does not survive an app relaunch, so an intent left unresolved by a kill is redone with a new key, which the ledger, `expectedVersion` and WC4 make safe. A stored key is written and removed but never read back or reused: a slot is not a request, so `closeSubmissions` could replay it and report a false success.

**Local cleanup (WC15).** `clearGameLocal(gameId, local, session)` removes exactly `dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*`, `dc.intent.{gameId}.*`. `session/cleanup.ts` deletes seat secret + remembered-game entry, signs game out, clears Firestore cache. `GameSession` runs it once after `departed`/`gone`, missing server view, or revoked seat (`needsLink`/`revoked`) disposes session. Revoked seat: stored secret absent/this tab's → full cleanup; different secret → another tab has reissue: `forgetSecret` only, skip remembered-game delete, shared sign-out, cache clear.

### 6.2 Selection and confirm (C1 interaction, "pick then confirm")

Selecting a card is local; **Confirm** is the only command moment. Bottom bar states the action ("Play 'Pizza'", "Pick 'The DMV' as the winner"); changing pick is free. Disappearing card clears with neutral "A card was withdrawn"; changed round/phase shows STALE copy (5.3). Refresh restores selection from `sessionStorage` only if round and id match.

`screens/selection.ts` sole writer of `dc.sel.*`: `{phase, id}` under round key; restore checks phase + live id; malformed = none; round/phase change makes old key unreadable; deleted next reconcile; `clearGameLocal` removes all. On `STALE` keep selection if id in hand/reveal, else clear, toast "The round changed while you were choosing", never resend. Leaving hand/reveal same round/phase → clear, neutral "A card was withdrawn". Spinner/disabled from `useCommand`/`useLocked`, never `send`. Seen marker = registry `lastSeenResolved`.

### 6.3 Draft sync (`saveDraft`, `draftSeq`)

Per game: `local` (editor), `base` (`baseSeq = draftSeq`), `dirty`.

- **Boot.** Mirror `local` paints first. Server `draftSeq >` mirror `baseSeq` applies: clean adopts; dirty merges `merge3(mirrorBase, mirrorLocal, server)`. Older/equal ignored. After server confirm (WC14), dirty mirror schedules save (reload in debounce / killed flush still reaches server + Finish).
- **Edits** update `local` + mirror (300 ms throttle); save **1.5 s after last keystroke** (LLD 5 6.5); flush on blur, hidden `visibilitychange`, `pagehide`, before `finishWriting`.
- **One in flight.** Slot `draft` serialized; `saveDraft` sends trimmed `{red, green}`, no empty rows. In-flight = `sent` (`sentFrom = base`). `ok:true`, `draftSeq = s`: if `s > baseSeq`: `base := sent`, `baseSeq := s`; always `dirty := local !== base`, `sent := null`. **Count-changing save omits `draftSeq`**: hold `sent` until echo (higher `draftSeq`, normalized draft = `sent`), advance `base`/`baseSeq`, clear `sent`. Finish counts `sent` in flight.
- **Own echo.** `draftSeq > baseSeq`, draft = `sent` (normalized per color), `sent !== null` → echo, not remote edit: `base := sent`, `baseSeq := draftSeq`, `local` unchanged, `dirty := local !== base`; same-`draftSeq` response later no-op.
- **Remote snapshot in flight.** Other `draftSeq > baseSeq` while `sent !== null`: buffer latest; on resolve: `> s` merge vs `base = sent`; `< s` recover `local := merge3(sentFrom, local, remote)` (`base` stays `sent`, `baseSeq` = `s`); save if `local !== base`.
- **Remote draft.** `draftSeq > baseSeq` → three-way merge per color, normalized text sets. Key: NFC, trim, collapse whitespace, lowercase after Engine `clean()` (`packages/engine/src/moderation/index.ts`); web cannot import `@dc/engine` (LLD 0 P5), so `drafts/merge.ts` duplicates it.`

```ts
// drafts/merge.ts  (pure)
export function merge3(base: string[], local: string[], remote: string[]): string[] {
  const key = (s: string) => s.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
  const b = new Set(base.map(key)), r = new Set(remote.map(key));
  const removedRemote = new Set([...b].filter((k) => !r.has(k)));
  const addedRemote = remote.filter((t) => !b.has(key(t)));
  const kept = local.filter((t) => !removedRemote.has(key(t)));          // keep my edits, honor remote deletions
  const have = new Set(kept.map(key));
  return [...kept, ...addedRemote.filter((t) => !have.has(key(t)))];     // append remote additions, no duplicates
}
```

  Clean: adopt remote. Dirty: `local := merge3(base, local, remote)`, `base := remote`, `baseSeq := remote seq`, save again. Editor caps rows at `you.writeTarget`; server authority. **Dirty** = sendable form (trimmed, empty dropped) by same key.
- **Stale regions never win:** `applyDraftRegion` ignores `draftSeq` below applied (WC9).
- **`CONTENT_REJECTED`.** Names no card; flags changed cards (`local` vs `base`, "This word isn't allowed in this game" for `PROFANITY`); server draft untouched, `dirty` kept. Hints (empty, 80 code points) from `TEXT_LIMITS`. Naming the card (`rejection.index`) needs an LLD 5 and Engine change and is not in v1.
- **"Cards still to write".** `you.cardsLeft` authoritative (LLD 1 9.5). Others from `players[].progress` (LLD 2 4.2), red-only "Name: 4 of 10 red". Write omits Others list (7.2). Red-only UI: numbered red inputs (`aria-hidden`, "Red card n"); Saved/Saving.../Not saved chip (`role="status"`, `data-save`) in header; "Still to go: 4 red" under Finish in sticky confirm bar.
  - No green field/count/tab (`writeTarget.green` 0). Primer + 2 muted lines (`docs/gameplay.md`): "Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV"." and "Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".".
  - The primer, both explainer lines and the empty note ("No cards yet. Add one below." only while no card is written) ride the lazy `Sheets` chunk as `WriteIntro` with copy in `i18n/lazyCopy.ts`. Counter (`TEXT_LIMITS.card`, no `maxLength`) only while focused or ≥70/80 (`-10`), `aria-describedby` while shown.
  - **Full draft is not finished.** While Finish available (`you.cardsLeft` `{0, 0}`, clean, idle), plain paragraph (not live region): "All your cards are written. Saving doesn't finish writing: tap Finish writing when you're ready."; hidden while reds remain/dirty/saving; above Finish in sticky confirm region. **Finish** enabled only then; tap flushes then `finishWriting`. View `ready`; own cards hidden (LLD 2 5.3).
- **After a tombstone.** If `gone`/`departed` at unmount: no persist, dispose `persist: false` (WC15 mirror not rewritten).

### 6.4 Offline, reconnect, multi-tab, multi-device

| Situation | Behavior |
|---|---|
| Offline open | Precached shell loads; Firestore cache paints last view, chip "Saved copy", commands disabled until server snapshot; History from cache; "Copy my link" works; drafts editable/mirrored |
| Offline command | Not queued across reloads. Offline tap starts retry loop; UI "Waiting for a connection. Not played yet." Loop lasts while session held (`/g/:id*` + 30 s, 3.1), restarts on `online`; same key + frozen `expectedVersion` safe; next tap new key (5.2) |
| Reconnect | `online` triggers: poll, draft flush, intent resume, token refresh |
| Two tabs, same seat | One Firestore cache/listener fan-out via multi-tab manager; each tab own selection (sessionStorage) + command client. Races end `ALREADY_SUBMITTED` or `STALE`. Push registration and `receipts` serialized with `navigator.locks` |
| Two devices, same seat (rejoin link) | Independent sessions on one uid/view doc; both receive every snapshot; each registers own `deviceId` for push; host reissue kills both (`NeedsLink`); drafts converge via `draftSeq` + `merge3` |
| Host on several devices | Same as seat, default app |

`e2e/offline.spec.ts` covers offline open, reconnect, two-tab rows (11.2); `navigator.locks` push registration is not built (M7).

## 7. Screens, flows and the table scene

### 7.1 Screen resolution

```ts
// game/screenFor.ts  (pure, exhaustive over contracts enums; the only place that reads view enums to choose a screen)
export function screenFor(v: GameView): ScreenKey {
  if (v.audience === "departed") return "departed";
  if (v.audience === "host" && v.phase === "LOBBY") return "lobby";  // a host who left the seat keeps the controls
  if (v.audience !== "player") return "board";                       // spectator, or an unseated host after the lobby
  switch (v.you.turn) {
    case "lobby": return "lobby";        case "write": return "write";       case "ready": return "ready";
    case "submit": return "hand";        case "submitted": return "submitted";
    case "judge": return "judgeReveal";  case "judge_wait": return "judgingWait";
    case "wait": return v.you.isJudge ? "judgeWait" : "judgingWait";
    case "sit_out": return "sitOut";     case "paused": return "paused";     case "over": return "over";
    default: return "unknown";                                          // WC11: "Update needed" banner
  }
}
```

When `view.resolved > registry.lastSeenResolved` and the round doc is loaded, a `ResultPanel` shows as a non-modal fixed bottom toast over the next round screen, dismissible; `lastSeenResolved` updates on dismissal (button or auto-dismiss).

- `over` has no toast: its result is the non-dismissible `ResultScene` (7.1a). `GameBody` mounts the toast over `hand`, `submitted`, `judgeWait`, `judgeReveal`, `judgingWait`, `sitOut`, `paused`, `board` (`PANEL_KEYS`) only; `Over` mounts none.
- `ResultPanel` rides the lazy `Me` chunk through a null `Suspense` fallback (10.1). It stays hidden until the registry read settles, shows a skeleton until `rounds/{resolved}` arrives, and writes `Services.registry.markSeenResolved` on Dismiss. A spectator with no registry record still sees it; Dismiss updates and creates no record.

**Paused banner.** `PauseReason` renders from `pause` alone (LLD 2 4.2): "Waiting for 1 more player"/"Waiting for {n} more players" (`pause.needOne`/`needMany`), then resume line.

`too_few_active`: "The game picks up again once enough players have joined and finished writing. The host can also end it." `too_few_seated`: on Write only "You can keep writing. Play starts once enough players have joined and everyone has finished. The host can also end it."; on Ready, Paused and the Board "Play starts once enough players have joined and everyone has finished writing. The host can also end it." (`pause.resumeSeatedWatch`). `writer` is true on Write only; unknown causes get count only.

In PLAYING, `writing` late joiners covering `needed` change the count to "Waiting for Sam to finish writing" ("Sam and Kim", "Sam, Kim and Lee"; `pause.waitingWriters`, `pause.namesTwo`/`namesMany`); else count stays and each is named ("Sam is still writing"). Viewer's own seat is never named; a sole late writer covering `needed` reads "Waiting for you to finish writing" (`pause.waitingYou`; seat CLI `--brief` same).

Banner `[data-pause-banner]` has decorative `svg[data-pause-glyph]` (`aria-hidden="true"`, `focusable="false"`, `text-danger`) beside bold first line, late-writer lines and resume line; not a live region; empty when `pause` null; Paused/Board/Write/Ready render it. Paused only: `<p>Game paused</p>` above, and when count line renders (`!onlyYou && !covered`), "Share invite" after resume opens lazy `GameSheets`; no header Share; others pass no action.

Paused adds host console link. `round.paused` is "Game paused". No push on pause start (LLD 1 8.1).

**Writing progress.** `stillWriting(view, exclude?)` returns seats with non-null `players[].cardsLeft` in join order (on rev 6 exactly seats with `progress`). `WritingList` shows one row per writer from `progress.line` "{name}: {saved} of {target} red", or `progress.left` "{name}: {red} red to go" from `cardsLeft` when `progress` is null.

- Ready lists `stillWriting(view)` under "Still to write", not `waitingOn` (which also holds submitters/judge), so a late joiner never shows "0 red to go". Write renders no Others writing list (seats carry counts, 7.2 Writing). Red only; green counts remain for games created without a card pack but are not shown. Pre-rev-6 docs lack `progress` (null), so Ready lists writers from `cardsLeft` as "Name: 6 red to go" until a rewrite; Ready never says "Everyone else is ready." while a writer remains. Board and host console ignore `progress`.

**Leave notice.** When a player leaves/removed mid-round, `GameBody` shows `DepartureNotice` under the command notice: one `Toast` per player whose `players[].departure.round` equals `view.round.number` (LLD 2 4.2), in `players[]` order, on every screen with an open round, for players, host and spectators. Viewer's own seat is skipped (unseated host who left/removed own seat gets no self-notice).

- Keys: `round.departed.left` "<name> left", `round.departed.leftWithdrawn` "<name> left; their card was withdrawn", `round.departed.removed` "<name> was removed", `round.departed.removedWithdrawn` "<name> was removed; their card was withdrawn"; name from `players[]`, never card text/ids (7.4).
- `game/departures.ts` is pure selection, shared with `announce.ts`. A void keeps round number (notice survives); new round hides it. Dismiss adds id to registry `seenDepartures` (`markSeenDeparture`, never creates record) so reload does not replay; spectator with no record dismisses for session only. Hidden until that read settles.
- `cleanupGame` deletes record and seen ids. Not a live region: one `LiveRegion` says line once (9.2). Judge change shows through `round.judgeId`; void has no line. Seat CLI `view --brief` prints same line/words, skipping own seat (`scripts/playtest-brief.ts`, B4).

**`judge_wait`.** JUDGING non-judge is `judge_wait` -> `judgingWait`; `wait` stays for the SUBMITTING judge (`judgeWait`) and no-round fallback (`judgingWait`), so `screenFor` reads `isJudge` only for `wait`.

**Result toast layout.** Fixed viewport-bottom toast (`fixed inset-x-0 bottom-0 z-40`, `max-h-[min(45dvh,22rem)]`, panel scrolls) after `<main>`. Wrapper `pointer-events-none`, panel `pointer-events-auto`, skeleton `pointer-events-none`. Bottom inset is measured from viewport bottom to active sticky confirm bar top (`innerHeight - top`, including bottom padding): `GameBody` watches it with `ResizeObserver` and on scroll, re-queries on screen key, 0 when none.

- Bar is `[data-confirm-region]` (Hand pitch dock+Play; Write error/prompt/Finish; host Lobby need-more/status/error/Start game) or lone `[data-confirm-bar]` (JudgeReveal); wrapped labels, slot statuses and in-flow bars are not covered.
- On plays-first judging screens the bar is in flow and moves on scroll, so toast follows; once bar bottom reaches viewport top half, inset is 0 and toast sits at bottom edge. Layer padding `max(env(safe-area-inset-bottom), 12px, inset)`.
- With table, `GameBody` div is flex column >=`100dvh`; scene fills it (screen row `1fr` except plays-first), screen `main` fills row, bar `mt-auto`. Once toast shows, minimum grows by cap `min(45dvh, 22rem)` so covered content scrolls clear. When toast goes, reserved room goes if viewport would end within page height without it; else stays until screen key/round changes.
- `max-h` keeps toast clear of green line on wide screens (390x844: 7.1a Implementation, Layout). Winner line always shows; "Also played"/"Sat out" share one native `<details>` with scroll-capped body, closed by default and on newer `resolved` via controlled state (no remount, focus kept).
- Dismiss is sticky footer of scrolling panel. Loaded toast auto-dismisses after 3 s. No inline variant.
- Toast `role="region"` labelled "Round result" (no card text/ids in `aria-label`, 7.4), **not** `aria-live`: one `LiveRegion` announces (9.2). Dismiss is 44 px ghost native `<button>`; no global Escape handler.

**Auto-dismiss.** Loaded toast auto-dismisses after `RESULT_TOAST_MS` = 3 s through Dismiss path (local `dismissed`, `markSeenResolved`, no tab/session flag; spectator creates no record), so remount/reload does not replay. Hover (`pointerenter`/`pointerleave`), focus within (`focusin`/`focusout`) and open disclosure pause countdown; resumes with remaining time, not fresh 3 s.

- Chromium `<summary>` click focuses it, so closing while focus stays inside keeps paused. Dismiss hides early and cancels timer.
- Newer `resolved` cancels old timer synchronously at commit and starts full 3 s once doc loads; timer captures target `resolved`, dismissal guarded per game/result, so old due timer cannot dismiss newer result or write `markSeenResolved` twice. Skeleton/unsettled registry read starts no countdown. Auto-dismiss never moves focus; focus inside prevents it. Known limit: hidden background tab's timer expires and marks result seen.

### 7.1a Table scene contract

The table is the live view of the game: seats around a shared table, the green card and a central pool of played cards. This section is the contract for every scene, motion and skip rule. The visual reference is the screenshot in issue #53; where it and this section disagree, the LLD wins.

Everything derives from public fields of LLD 2 4.2 (the #144 whitelist):

`phase`, `round.number`, `round.green`, `round.submittedBy`, `round.reveal`, `round.judgeId`, `players[].score`, `players[].progress`, `players[].cardsLeft`, `players[].departure`, `players[].status`, `players[].joinOrder`, `players[].name`, `players[].id`, `resolved`, `target`, `waitingOn`, `pause`, `paused`, the viewer's own `you.hand` and `you.turn`, and (outside `table/` only: Submitted callout and judging reveal list) `you.yourSubmission`.

Scene-contract additions (all LLD 2 4.2): `audience`, `round.phase`, `winnerId`, `version`, `players[].isHost`, `awards`, `players[].talk` (public table-talk bubble, cleared at next round/terminal boundary) and room code (`you.roomCode` for player, `host.roomCode` for host panel; broadcast spectator has neither); plus one outside read, `rounds/{resolved}` (`RoundDoc`, exists only after `pickWinner`, so no anonymity risk).

Over result reads `winnerId`, `players[]` (name, score, joinOrder, id), `phase`, `resolved` through `selectTable.ts` only, which projects into `ResultScene.tsx`; `awards` is Over's only, never read under `table/`. `TableScene.tsx`/`ResultScene.tsx` read the store for `rounds/{resolved}`; `ResultScene.tsx`/`ResultFrame.tsx` ride lazy `Sheets`; `Pool.tsx` is a pure prop view.

Only `selectTable.ts` imports the view contract under `table/`. A motion plan never reads another seat's hand, a draft, a pending card's owner or any field outside this list.

Scenes map onto 7.2 screens and `screenFor` (7.1); no new screen or command.

#### Scenes

Scenes are layers over one base scene, not exclusive states. The base is exactly one of lobby (`phase` LOBBY), writing (`phase` WRITING), submitting or judging (`phase` PLAYING, by `round.phase`), or over (`phase` FINISHED or ENDED). Pause (`paused`), departure (a seat with `players[].departure`), spectator (`audience`) and result (`resolved` rose) are layers over whichever base applies. When one view carries both, the layer's motion plays first and the base motion after it, in Timing's step order.

#### Scene: lobby

Base scene, `phase` LOBBY. Seats appear in `joinOrder` as players join, each showing avatar, `players[].name`, host marker where density draws one, and status text: full seat (N 1 to 5) shows visible Host chip; compact plate (N 6 to 10) a visible house chip in its bottom marker row, each with Host sr-only text and `title` (Two densities).

- Present lobby seat caption reads `table.here` ("here") in full visible bubble and compact sr-only caption/`title`; `players[].talk`, Left, Removed keep precedence.
- `Players` roster is host-only (7.2); with 6 to 10 seats the host's plate chip is the only visible Host marker. Nameplates in join order are the e2e `expectPlayers` contract.
- Felt carries decorative `aria-hidden` centre label (`[data-area="label"]`, `data-label-room`/`data-label-waiting` spans) in 68x96 px box centred 50% (`LABEL_BOX_PX`, `LABEL_TOP`): room code 24 px monospace uppercase and, for non-host, `lobby.waiting` ("Waiting for the host to start.") 10 px uppercase; host sees code only; broadcast spectator sees waiting line only.
- Decoration only: header subtitle and Lobby waiting note carry accessible copy for seated player; lobby Board waiting note for broadcast spectator. No focusable descendant/tab stop; only lobby and writing. Green card/deck/pool empty.

New seat arrives with 250 ms fade (no flight). Header standings band, header slot and talk trigger absent in `phase` LOBBY (including lobby spectator Board/desktop); non-lobby live screens keep them.

- Start/settings/chips stay in 7.2 lobby screen: host sees editable Target, Profanity filter, Pitch once, one static pack chip (`[data-pack-chip]`) after Pitch switch, and sticky `[data-confirm-region]`/`[data-confirm-bar]` with Start game, `lobby.needMore` below three players, host/lifecycle `SlotStatus` lines and command error; seated player sees read-only static chip row (`[data-chips]`) and waiting note; lobby spectator Board shows same static chips.

#### Scene: writing

Base scene, `phase` WRITING. Each writing seat shows "writing N of 10" from `players[].progress` (saved over target, red only) and a meter.

- No cards/deck; felt carries decorative `aria-hidden` centre label (`[data-area="label"]`) in 68x96 px centred box: `table.writing` ("Writing") and `table.writingDone` ("{done} of {total} done"), uppercase, from present seats only (`players[].status` not `left`/`removed`) with `ready` counted done; `progress` feeds only captions/meters, never count. Label updates as seats finish; no focusable descendant/tab stop; absent in submitting/judging/over.
- A late joiner in PLAYING with status `writing` stays on submitting/judging base (`round.phase`): green card and face-down deck render, no writing label, caption "Dealt in next round" with no meter, compact plate carries late glyph, only Write screen draft region/primer show (fixture `submitting__player-late-joiner-writing`).

Viewer's draft region is 7.2 Writing. Writing seat avatar plays `avatar-writing` (pencil accent, head bob); `ready` waiting seat shows arms-crossed pose, then local 3 s grace -> bored rotation (foot-tap/watch-check/yawn by `players[].id`), 20 s impatient, 60 s still. Clock is local (`avatarTiming`, no server waiting-since); caption/meter remain state signal.

#### Scene: submitting

Base scene, `round.phase` SUBMITTING. Green card is face up in centre with 3 px dark frame (`--color-card-edge`) and decorative face-down deck (`[data-area="deck"]`, `aria-hidden`, three stacked 24x36 px red backs) beside it; deck draws whenever standalone green draws (submitting/judging, viewer hand included), hides with green while result frame draws, absent lobby/writing/over.

- Judge seat wears judge badge and shows "Judging"; each id in `round.submittedBy`, including viewer's play, is an identical text-free seat-less face-down red back (`CARD`, `data-pool-card=""`, `data-pool-facedown`, `data-pose="card"`) in `submittedBy` order. Every audience sees same backs; no own shape/mark/tag/seat attribute; pool count `submittedBy.length` via `selectTable.ts`; no `you.yourSubmission` read under `table/`.
- Hand shows only viewer's own `you.hand`; other seats show avatar/name/status only. Non-judge choosing plays `avatar-think` (chin pose); judge keeps thinking while round open; seat in `round.submittedBy` shows arms-crossed waiting, then bored (rotated by id) at local 3 s grace, impatient 20 s, still 60 s. Set talk emote overrides expression and replaces waiting loop with generic idle until server clears; prior timed pose resumes (sighting kept while talk set).
- Writing/thinking loops keep running while talk changes only expression. Captions/badges/compact `title` stay state carriers; avatars `aria-hidden`.

#### Scene: judging

Base scene, `round.phase` JUDGING. Judge caption "Judging" while round open; green card and deck stay centre as submitting. Pool rebuilt; cards flip face up in `round.reveal` order (Transitions). Face-up felt cards are text-free red `CARD` shapes with centred empty CSS-only mark, distinct from face-down.

Screen reveal list (`JudgeReveal`/`JudgingWait`) carries all reveal text. On those two screens plays come first: screen with reveal rows draws above table, table stays on page under plays (scrolled to, never hidden). Only visual order changes; reading/keyboard order unchanged (felt `aria-hidden`, seat list follows screen in DOM, table has no focusable element).

Other judging screens (Board, Paused) keep table above screen. No seat link between card and seat: pool has no seat slots; cards sit in reveal order only. Judge picks; non-judges read. Pending cards carry no owner for anyone, including judge/host (WC5).

#### Scene: result

A layer, drawn when `resolved` has risen. Every round result (mid-game and FINISHED) plays the full 750 ms result step once `rounds/{resolved}` and the previous view's `round.reveal` have the winning card:

- `winnerLift` (0–500 ms, ease-out, 500 ms tween on `[data-result-card]` composing its inline `RESULT_LAYOUT` lift/tilt: starts 28 px lower at scale 0.92, ends at its own inline `translateY(-liftPx) rotate(tiltDeg)` scale 1, no end snap; over mini card composes 0°/0 px),
- `winnerOwner` (delay 250 ms, 250 ms, fades/rises `[data-result-owner]` on felt or `[data-winner-owner]` on FINISHED `ResultScene`),
- `winnerBurst` (0–300 ms, seven 6 px pixels — gold, red, green, blue — around measured `[data-result-card]` box on `aria-hidden` motion layer, removed on finish/skip/end) and `scoreTick` (delay 500 ms, 250 ms, scaling `[data-seat-id="id"] [data-score]` or `[data-result-row="id"] [data-score]`; scale only, no stage `+1`/highlight node).

The card is the one whose `submissionId` equals `winnerCardId` of `rounds/{resolved}`, from the previous view's `round.reveal`; a winner not in that reveal lifts nothing (tick still plays); no previous view shows end state with no lift.

Before the doc loads, lift/owner/burst wait while tick/announcement play; a doc arriving after the raised view on the same rise finishes any running pre-doc plan and emits the deferred full result step once on the doc's equal-pair offer; skip, reduced-motion finish or unmount before the doc clears it.

ENDED, first/cached over view, later/re-delivered over view and FINISHED to ENDED plan nothing.

The motion score tick's winning seat is the one seat present in both views whose `players[].score` rose when `resolved` rose; scores can fall when a player leaves (points leave with them, gameplay.md), so a fall is never read as a win.

The live felt result frame (`table/ResultFrame.tsx`, mounted by `Pool.tsx` from the resolved round doc `TableScene.tsx` reads) uses public post-pick data only: winning play `playerId`/`text`, `winnerCardId`, `judgeId`, green card, `players[].name`.

- Pure layout `RESULT_LAYOUT` in `resultLayout.ts` (with `RESULT_TOP` in `slots.ts`):
  - gold-framed red winning card (`[data-result-card]`, full 116x64 px, compact 104x72 px; 3 px gold frame, 1 px inner padding, 6/7 px text; tilt/lift/frame padding/3 px hard ink shadow inline from `RESULT_LAYOUT`; `bg-result-gold`, `[overflow-wrap:anywhere]` only, never clamp/truncate/overflow-hidden),
  - paired green mini card (`[data-result-green]`, full 44x80 px, compact 40x80 px, 3 px padding, green text or `[card removed]`; font shrinks 10 to 4 px floor by `resultGreenFontPx` so 80-code-point worst case fits whole),
  - owner caption (`[data-result-owner]`, `<name> played this` from winning `playerId` via `players[].name`; omitted until doc arrives or no winning play matches; 24-code-point name worst case, 36 code points, wraps to two lines at 1 em advance),
  - seven 6 px sparkles from `RESULT_SPARKLES` (`[data-result-sparkle]` in DOM only under reduced motion; normal motion draws motion-layer nodes at same percentages).
  - Sparkle top row at 4/8/6% inside card box (gold 6%) rather than mock's -12/-6/-4% above and 2% left, which keeps the top row in result/group model and 2 px clearances at 360 px N=3-10.
- Standalone felt green (`data-area="green"`) and deck (`data-area="deck"`) hide during frame and return after. Redacted/missing winning play renders `[card removed]` (`result.cardRemoved`) on card/green; result toast stays accessible copy (felt `aria-hidden`; no new live region).
- Frame draws only on view pair (`version`, `viewsRev`) where that `resolved` result first becomes eligible (doc at same pair still draws; reconnect gets own window), clearing on next newer pair, first play or `RESULT_TOAST_MS` (3 s) after first drawn, reduced motion too.
- `winnerLift` targets the card; layout centred on box x axis at 53% (full)/50% (compact) of table box height.
- For N 3-10, every viewer slot and `TABLE_BOX_PX` width plus 390 px square: rotated card/3 px shadow, paired green, worst-case caption and sparkles stay inside box >=2 px from seats; 80-code-point worst case fits unclipped on both cards (red full capacity 96 code points, compact 99, at 1.4 em max advance; paired green 84 at 4 px floor + 1 leading).
- FINISHED `ResultScene` has its own styled winning-card panel and `[data-winner-owner]` on same tokens/hooks; separate from this felt frame.

While the result frame draws (round doc on empty pool for that view pair, until newer view or 3 s expiry),

- winning seat (`winningPlay.playerId`, falling back to `roundDoc.winnerId` for tile) shows gold-highlighted lifted avatar tile (`bg-result-gold`, `-translate-y-1`, 4 px hard ink shadow on wrapper; avatars matte stays `bg-tile`) and one decorative `aria-hidden` green `+1` bubble (`[data-seat-bubble="plus"]`, `bg-card-green`/`text-card-green-text`) inside top of its own seat box (`top-1`, 48x14 px model on the seat `li`, not lifted tile);
- seat named by `roundDoc.judgeId` shows decorative `aria-hidden` `judged` bubble (`[data-seat-bubble="judged"]`, `bg-seat`/`text-fg`) at both densities (`data-seat-result="winner" | "judged"`).

Bubbles stay inside seat/table boxes >=2 px clear of result pieces and other seats for N 3-10, every viewer slot and box width. One `+1`; score scale tick stays. Accessible captions/names/scores/compact titles/live region unchanged; reduced motion shows same end state (tilted card, caption, static sparkles, seat states) with zero `animate` calls; newer view pair, first play or expiry clears frame/seat states/bubbles and restores green/deck. FINISHED also carries `winnerId`.

#### Scene: pause

A layer, `paused` true. The table dims by an opacity change only (decorative felt surface and edge, each present avatar and each played outline, 250 ms), the queue finishes instantly, and the reason banner comes from `pause` (7.1 and 7.2). No text dims anywhere: a paused name, score and caption stay at 4.5:1, and the felt's green card and face-up pool cards keep full opacity. A departing avatar keeps its own committed grey and is skipped by the dim. Seats keep slots and positions. Resuming plays the plan for the new view as usual.

#### Scene: departure

A layer. A seat whose `players[].departure` becomes non-null greys out in place and says "Left" or "Removed" (from `players[].status`) and, when `departure.withdrawn`, "card withdrawn"; announcement copy is the `round.departed.*` keys of `game/departures.ts`. The seat keeps its slot (Slots) until a late joiner displaces it. A withdrawn card leaves pool or reveal in the same view: the pool dissolves in place once (the diff cannot single out the card without pairing it to a seat) and never travels toward any seat. A departed viewer sees the Departed screen of 7.2 instead of the table.

#### Scene: over

Base scene, `phase` FINISHED or ENDED, one layer: over replaces felt/seat list with `table/ResultScene.tsx` in one centred `max-w-xl` column shared with Over's main (no `.tbl` cell), so no hidden table/fold/felt hold. Over layout rules in `styles/over.css`, imported by lazy `ResultScene` so they ride `Sheets` and stay out of entry CSS budget (10.1); `[data-table-scene][data-base="over"]` makes header, result scene and Over main one flex column at 390 px and centred at desktop, resetting short-landscape header-slot override.

- `ResultScene` renders `[data-result-scene]` with `data-phase="finished" | "ended"`:
  - FINISHED shows prominent styled winner line (`[data-result-winner]`, `over.winner` from `winnerId`); ENDED shows `over.endedBody` with no winner line;
  - decorative `aria-hidden` `[data-result-podium]` on tile panel in 2-1-3 order (silver, gold, bronze; <3 players show available steps) with token-based gold/silver/bronze steps 90/66/48 px tall (`border: 3px solid` ink, 40 px winner and 34 px second/third avatars, monospace names, numeric score slots, text `--color-bg`);
  - styled `[data-result-standings]` panel holding single accessible ranked `<ol aria-label="Final standings">` listing every player (departed included) sorted `players[].score` desc then `joinOrder` asc, with rank `#n`, name, `(you)` marker, decorative `aria-hidden` proportional bar (`[data-result-bar]`, width `score / topScore`, 0 when top score 0, full top row) and monospace `[data-score]` ("Score n"), then `{n} rounds played` from `resolved`.
  - FINISHED only:
    - styled `[data-result-winning]` after podium before standings shows `Winning card · round {n}` from `resolved` (neutral `over.winningCard` label when no round resolved, and only that label with no names/card text until `rounds/{resolved}` arrives) with compact inline mini green/red cards on `bg-card-green`/`bg-card-red` and `text-card-green-text`/`text-card-red-text`, `[hyphens:auto] [overflow-wrap:anywhere]`, no full-size `Card`, decorative `aria-hidden` arrow, full text in DOM with `[card removed]` for redacted text,
    - `[data-result-card]` on winning red mini card, owner line (`[data-winner-owner]`, `over.winningOwner`) once doc arrives; owner from winning play `playerId` row, falling back to projected winner name.
  - ENDED has no winning panel/winner line/owner.
- No headings inside `ResultScene` (Over's `<h1>` stays first), section label neutral `over.title`, never card text/ids, no live region added.
- Over keeps h1 (`Final results`), `<p data-scene-subtitle>` (`Finished`/`Ended`), `endedBody`, 44 px Home icon link to `/` beside History (labelled "Home" by `aria-label` from lazy `over.home`, decorative `aria-hidden` svg, in Over's main on FINISHED/ENDED), History/My seat links (>=44 px), People's Choice and `[data-podium]` podium-awards list from `awards`/all-rounds docs; no Winner line, inline result or Dismiss.

Entering FINISHED view: final `resolved` plan is only motion (750 ms result step, no scene fade/fold); ENDED has no result step even if `resolved` rose; first/cached, re-delivered/equal or later over view plans nothing; FINISHED to ENDED plans nothing.

- Reduced motion draws final frame (winner/ended note, podium, standings bars, winning card/owner text) with no animate calls/burst nodes.
- Reading order: header, result scene, screen, banner (no seats); route's one `LiveRegion` unchanged; result scene adds no live region/copy.

#### Scene: spectator

A layer, `audience` spectator, or host outside LOBBY. The same table with a "Spectating" banner, no hand, and the privacy mask: public status only. A spectator or unseated host uses viewer slot 0 for layout. Spectating disabled shows the 7.2 copy, not a table.

#### Seat model

- **Avatar.** Deterministic 8x8 multi-tone pixel-art character from `players[].id` alone (never name or private values): six hand-authored shapes in code (no image asset/licence) x eight palettes x four hair/accessory variants = 192 combinations. Each grid paints hair (top rows and sides), skin (rows 2 to 5), shirt (rows 6-7 joined to face), eyes and mouth; six outlines differ.
  - Palette background/skin/hair/shirt colours are picked by id alone.
  - Framed tile: cream matte `--color-tile`, ink frame `--color-tile-frame`, 1 px hard shadow; `SEAT_TILE_PX`: 40 px tile with 32 px sprite on full seat, 32 px tile with 24 px sprite on compact plate (each 2 px ink border + 2 px matte padding). Sprite uses only palette background/skin/hair/shirt/ink: skin, hair and shirt each 3:1 on palette background and >=1.3:1 (different hex) from one another; ink 4.5:1 on skin, 3:1 on background; each background 3:1 on tile/seat in light and dark (`sprite.test.ts`, axe).
  - Pose accents use skin/hair/ink on cells never holding eyes/mouth and never sharing the colour under them. All expressions, one-shots, loops and static accents (pencil writing, chin thinking, arms waiting; pool card carries card-back accent `data-pose="card"`) are decoration inside `aria-hidden` tile.
- **Seat contents.** Avatar, `players[].name`, `players[].score`, status text from `players[].status`. Colour and motion never the only signal.
- **Privacy mask.** Writing seat shows "writing N of 10" from `players[].progress`, never other counts; played seat has no card marker of its own (seat-less pool draws one identical face-down back per `round.submittedBy` id including viewer's play; caption "Played" with visible ✓ and outline marker; finished writer has same ✓ and outline); judge shows "Judging"; departed seat fades.
  - Seats show public status only: never a hand, draft text, pending card owner or push state.
  - Present seats run generic decorative idle (blink + 1.6 s two-step bob, phase-offset by id; judge idles too) plus brief one-shots on join/submit/score/judge/emote (mapping derives `leave`, but departed suppresses all one-shots and is still). Idle is not state; text badges/caption remain signal.
- **Avatar mapping and timing.** `table/avatarState.ts` pure maps public fields (`base`/`phase`, `players[].status`, `round.submittedBy` via `played`, `round.judgeId`, `players[].id`, projected `emote`) to `{ expression, oneShot, loop, pose }`: `Expression = neutral | thinking | happy | sad | surprised`, `OneShot = join | submit | score | judge | emote | leave | null`, `Pose = idle | writing | thinking | bored | impatient | still | toss`, `Accent = idle | writing | thinking | waiting | still`.
  - `restPoseFor`: departed/pause/reduced motion -> `still`; `writing` -> `writing`; judge while round open -> `thinking`; `ready` in writing or `played` in submitting -> `waiting`; other submitting non-judge -> `thinking`; else `idle`.
  - `avatarTiming(table, still, now, sightings)` pure injected clock: first sighting at view `now`; equal pose key (base/status/resting pose) keeps sighting; any change resets it (coalesced writing-ready to submitting-played starts fresh grace); late opener starts own local sighting (no server waiting-since). 3 s grace (`GRACE_MS`) -> `bored`; 20 s (`IMPATIENT_MS`) -> `impatient`; 60 s (`SLEEP_MS`) -> `still` + stop timer; returns next absolute boundary.
  - Set talk emote overrides expression (`surprised` + `emote`) and replaces only waiting loop with `idle` (sighting kept), resuming prior pose when server clears; no client timer clears it.
  - Departed `sad`; public `players[].score` rise `happy` + `score` (never Over's `winnerId`); default `neutral`; first/equal views play no one-shot. `oneShotsFor` derives join/submit/judge/score/emote/leave; `avatarStatesFor` keys by seat id and suppresses one-shots for `still`/departed.
- **Loops and one-shots.** Present seat runs one CSS loop class phase-offset by `--avatar-delay` from `phaseFor(id)`: `avatar-idle` (1.6 s bob + 3.2 s blink), `avatar-writing` (1.4 s), `avatar-think` (1.8 s), `avatar-bored-foot-tap` / `avatar-bored-watch-check` / `avatar-bored-yawn` (by `boredFor(id)`), `avatar-impatient` (0.5 s).
  - `avatar-toss` is the arrival one-shot the scripted `poolArrive` flight adds to the origin avatar for its delay (`--avatar-toss-delay`) and duration (`--avatar-toss-duration`); the stage also sets `data-loop="toss"` while that flight runs and, only while `data-loop` is still `toss`, restores the avatar's prior `data-loop` value (or removes the attribute when absent) on finish/skip/cancel; a newer React-owned loop value is left untouched. It removes `avatar-toss` and its vars with the flight.
  - Judge thinks only while round open, else idles. Transition adds 450 ms `avatar-shot` (`data-one-shot`); equal view clears it.
  - `data-pose` records pose; static `<g data-pose-accent>` draws pencil/chin/arms inside `aria-hidden` sprite. Departed/paused seats are still.
  - `useAvatarClock.ts` schedules one timeout at next boundary (injectable clock/scheduler); no timer when still/non-waiting/null/unmounted and clears pending.
  - Reduced motion emits no animation class, one still frame with static accent/`data-pose`, suppresses one-shots, and runs no timer, `requestAnimationFrame`, WAAPI animation or `getAnimations()`. Me setting acts via hook classes; `@media (prefers-reduced-motion: reduce)` is a defensive backstop.
- **Talk bubble.** Shows public status text, or `players[].talk` (live emote id) when set; departed always falls back to Left/Removed. Judge caption "Judging" while submitting/judging (talk still replaces it). Server clears talk at next round open and terminal/leave boundaries. Full seat: visible 2-line 10/12 px caption bubble (`[data-caption]`); compact plate: visible one-line bubble beside plate plus sr-only caption/`title`. Text always signal: no glyph/colour/motion alone. Talk also shows emote expression, no client timer, bubble text unchanged.
- **Judge.** `round.judgeId` seat shows "Judge": visible `bg-seat` chip on full seat; compact plate crown glyph (`aria-hidden`) with sr-only "Judge" and `title`. Status caption "Judging" while submitting/judging (talk still replaces it).
  - While round open, judge spotlight/viewer ring draw on animated avatar tile's own 2 px border (`[data-avatar]`, `.avatar-tile` carrying loop/one-shot transforms): `border-ring-j` on judge, `border-ring-v` on viewer (viewer wins if also judge), else `border-tile-frame`. No `::after` ring; `[data-seat-tile]` only layout/rounding; outer seat has no ring/outline; compact plate keeps neutral `border-muted` frame.
  - Ring stays inside 40 px (full)/32 px (compact) avatar box, so sizes/slots/clearance unchanged. Tokens `--color-ring-v` (`#000000` light / `#FFFFFF` dark) and `--color-ring-j` (`#110033` / `#FFCC66`) meet 3:1 against `--color-felt`, `--color-felt-stripe`, `--color-tile`, `--color-seat` in both schemes.
  - Judge is not a different seat shape. During result frame, judge seat named by doc `judgeId` also shows decorative `aria-hidden` `judged` bubble; caption/name/title unchanged; clears on newer view/expiry.
- **Played marker.** Under `compactMarks.check` (non-judge in `round.submittedBy` while submitting, or `ready` while writing), both densities draw a separate `[data-outline]` layer inside `[data-seat-tile]`, never on avatar border: absolutely positioned `inset-0 rounded-md ring-2` in contrast-pinned `ring-v`, plus visible ✓ (full seat prefixes caption with `aria-hidden` "✓ "; compact keeps corner check glyph). No green/played-only token. Coexists with viewer/judge rings; compact plate keeps neutral `border-muted` frame; pause dims outline with avatar; text never dimmed.
- **Two densities.** Chosen by `N` (`densityFor` in `slots.ts`, `COMPACT_FROM = 6`).
  - **Full seat, N 1 to 5:** transparent 80x120 px outer box (`min(5rem, 22%)`, height 7.5 rem; no background/border/ring) with centred stack:
    - 40x40 px tile (`SEAT_TILE_PX.full`; animated `[data-avatar]` own 2 px border carries ring);
    - 16 px name/score plate (`[data-seat-name]`, `[data-score]` "Score {n}") `bg-seat-you`/`text-fg` for viewer else `bg-seat`/`text-muted`; caption slot 28 px alone (2-line 10/12 px bubble `[data-caption]`, 4 px vertical padding, no horizontal, content width 79.2 px at 360 px, clamped two lines; wrap calibrated against headless Chromium 10 px widths), 36 px while writing with meter (2 px gap + 6 px `role="meter"`), meterless seat 8 px shorter;
    - 25 px badge area of visible `bg-seat` "Judge"/"Leader"/"Host" chips (<=two 12 px rows + 1 px gap, wrap/clip, not `sr-only`).
    - Three 1 px gaps: `SEAT_LINES_PX = {chrome:0, caption:36, tile:40, plate:16, badges:25, gaps:3}` = 120 max with meter (112 without, 8 px below badges).
  - **Compact plate, N 6 to 10:** 56x64 px (`SEAT_COMPACT_PX`): 32 px tile (24 px sprite), name, score, 4 px `role="meter"` while writing; tile frame/1 px shadow stay inside box; avatar tile carries ring; plate keeps neutral `border-muted` frame. Caption and Judge/Leader/Host badges are sr-only/title; visible caption is the talk bubble.
    - Visible markers: crown and check on tile top-right; bottom row of up to three 12x10 px `aria-hidden` chips for leader (star), host (house), late joiner (plus), centred on bottom edge straddling 4 px inside `MARKER_ZONE.bottom` (`[data-marks]`, no clipping, border/padding stay).
    - Chips `bg-fg text-bg`; writing meter (last in DOM) draws over tile bottom 4 px (absolute `bg-seat` wrapper).
    - Viewer ring, name/score tinted `bg-seat-you`/`text-fg`, "(you)" as text; played seat carries `[data-outline]` in `ring-v` plus corner ✓; departed fades avatar, cross glyph beside sr-only Left/Removed and `title`. `compactMarks` in `seatCaption.ts` maps crown/check/cross/leader/host/late (`late` = `sittingOut` or `writing` in submitting/judging = "Dealt in next round", independent of talk; departed only cross); `seatCaption` one text source.
    - Above N 5 status not full on screen (chips stay).
  - Text signal never colour/motion alone.
  - **Compact talk bubble.** While `players[].talk` set, visible one-line bubble (raw emote, no timer) in lazy `TalkBubbles` (`Sheets`, null `Suspense` fallback; `[data-talk-layer]`, `aria-hidden`, `pointer-events-none`) sharing seat-list box cell, following `ol`; not inside plate `li`.
    - Each `[data-talk-bubble]` (`bg-seat`, `BUBBLE_PX` 64x16 px, 10 px type, one-line truncate) placed by pure `bubblePlacement(n, viewerSlot)` in `bubbles.ts` as if every seat talked.
    - Slot order first clear spot: radially outward, inward flip, nearest clear (`nudged`).
    - Clear: inside box, touching no plate/bubble/`MARKER_ZONE` rect (tile top-right corner/plate bottom edge reach 4 px past plate; `markers.test.tsx`, one browser assertion in `e2e/table-talk-layout.spec.ts`; offsets assume 16 px root), and no felt obstacle: green (`GREEN_AREA_PX` at `GREEN_TOP.compact`), pool (`POOL_CARD_PX`, `POOL_WIDTH.compact`, `POOL_TOP.compact`), deck (`DECK_BOX_PX`, `GREEN_TOP.compact` of 360 px box + `DECK_SHIFT_PX.compact`, 8 px right via `DECK_GAP_PX`). Offsets px from plate centre on tightest 360 px box, verified 360/390/480 and all `TABLE_BOX_PX`.
    - Placement depends only on list position. Nudged slots: N 6 pos 1,2,4,5 (0,-45); N 7 pos 1,6 (0,45), pos 5 (0,-45); N 8 pos 6 (0,-45); N 9 pos 3,6,7 (0,-45); N 10 pos 7 (10,-45), pos 8 (-21,-41).
    - Paused bubble frame fades, text full contrast; sr-only unchanged; no live region; `announce.talk` only announcement.
  - Cutover at 5: 360 px box fits five full seats (rx 40, ry 33) but six not (side seats 120 px apart = seat height).
- **Host.** Marker from `players[].isHost`.
- **Spectator banner.** "Spectating" under header; short landscape takes own row between header and screen in column 1, clear of table column.
- **Order.** Reading order is `players[]` order = `joinOrder`.

#### Slots

Slot identity is a pure function of the current view's `players[]`, so live and reloaded clients agree.

- **Assignment.** Take `players[]` in `joinOrder`. The first 10 take slots 0 to 9 in that order. Each later entry takes the slot of the departed holder with the lowest `departure.round` (null counts as 0; tie: lowest `joinOrder`) among holders not already displaced, displacing that holder. The join cap (seated at 10 or more is ROOM_FULL, LLD 1 `join` guard) guarantees such a holder exists. A displaced record stays in `players[]` but is excluded from the table; its score left with it (a leaver's points leave with them, gameplay.md), so nothing about it is drawn.
- **Limits.** The rule uses current data only. If a seat departs after a joiner took another departed seat's slot, a current-data tie-break can differ from what a live client first drew, and the displaced holder could change; this is rare (two departures in the same round with all 10 slots used) and the table redraws from the current view. Lobby leavers are removed from `players[]`, so lobby slots follow the current list and later seats move up. Accepted limits; alternative is a stable server-exposed `slot` field (an LLD 2 and LLD 1 change; not made).
- **N.** Number of occupied slots: seated players plus departed seats not yet displaced. Occupied slots are exactly 0 to N-1. Displacement keeps N, a departure keeps N, a join raises N.
- **Late joiner.** A new late seat shows "dealt in next round" and receives no cards until the next round.
- **Layout.** Coordinates are percent of the table box, x right, y down. Every list runs clockwise from the viewer: viewer first, then left, top, right. The seat in slot s sits at list position (s - viewerSlot) mod N, so the viewer is always list position 0, and list position 0 has maximum y of its list (ties allowed). A spectator or unseated host uses viewerSlot 0. `slots.test.ts` asserts maximum-y, distinct positions and in-bounds for every N 3 to 10 and every viewerSlot. The table box is square (Implementation, Layout), so lists are the same at every box width.
- **N changes.** Slot identity never changes. Existing seats glide once, 250 ms, only when a join raises N (and, in lobby only, when a leaver lowers it); a departure or displacement never glides (departed seat fades out, joiner fades in at its slot). Reduced motion jumps.
- **1 and 2 seats (a lobby):** (50,83), then (50,83) (50,17).
- **3 seats:** (50,83) (15,30) (85,30)
- **4 seats:** (50,83) (13,50) (50,17) (87,50)
- **5 seats** (full seats) sit on an ellipse of radius 40 by 33: position k of 5 is x = round(50 - 40 sin(2 pi k / 5)), y = round(50 + 33 cos(2 pi k / 5)), that is (50,83) (12,60) (26,23) (74,23) (88,60). A full seat is 120 px tall and at most 80 px wide (22% of box, 79.2 px at 360 px), so viewer's centre is at 83% at most (60 px is 16.7% of 360 px) and 12%/88% side seats leave 3.6 px side margins at N=5.
- **6 to 10 seats** (compact plates) sit on a circle of radius 40%: position k of N is x = round(50 - 40 sin(2 pi k / N)), y = round(50 + 40 cos(2 pi k / N)), so viewer is at (50,90).

#### Implementation

- **Code.**
  - `table/`:
    - `slots.ts` (`assignSlots`, `seatPositions`, `layoutFor`, `viewerSlotOf`, `densityFor`, `centreLabelOf`, geometry constants), `box.ts` (`TABLE_BOX_PX`, `POOL_CARD_PX`), `bubbles.ts` (`bubblePlacement`, `BUBBLE_PX`, `MARKER_ZONE`), `selectTable.ts` (only view reader under `table/`; `TableModel`),
    - `sprite.ts` (`spriteFor`, `phaseFor`, `boredFor`, grids/palettes), `avatarState.ts`, `useAvatarClock.ts`, `Avatar.tsx`, `Seat.tsx`, `TalkBubbles.tsx`, `seatCaption.ts`, `resultLayout.ts` (`RESULT_LAYOUT`, `SEAT_BUBBLE_PX`, `resultGreenFontPx`, `feltGreenRadius`, `RESULT_SPARKLES`), `ResultFrame.tsx`, `Pool.tsx`, `ResultScene.tsx`, `TableScene.tsx` (live `rounds/{resolved}` reader), `useReducedMotion.ts`;
    - lazy `Sheets` carries bubbles/talk/result.
  - `motion/`: `plan.ts` (`planMotion`, `lateResultMotion`, `capPlan`, `STEP_ORDER`), `queue.ts` (`createMotionQueue`, `isBaseline`), `stage.ts` (`playPlan`), `useMotion.ts` (`rounds.get(resolved)` keyed `${version}:${viewsRev}`, `MotionDepsContext`).
  - `game/screenFor.ts` exports `SCREEN_MAP`.

- **Mount.** `GameBody` always mounts `TableScene` (`table` false for skeleton, `departed`, `unknown`, disabled spectator doc); `display: contents` wrappers keep one scene wrapper and screen state/focus.
  - `div` grid root (not landmark); `TableContext` makes `Screen` drop `min-h-dvh`.
  - DOM/reading order: top chrome (status row/notices), header bar (title/subtitle, Host console/My seat icon links, one `<header>` landmark), header slot (standings band/talk trigger; absent in `phase` LOBBY), felt, screen, "Spectating" banner, seats `<ol aria-label="Seats at the table">` (over base: `ResultScene` replaces felt/seats). `data-seat-name` nameplates in join order are the `expectPlayers` contract (strip sr-only `(you)`); host-only `Players` roster is not.
  - Grid: header cell, banner, table box, screen; `playsFirst` on `judgeReveal`/`judgingWait` puts screen above table box (portrait only). Short-landscape `(orientation: landscape) and (max-height: 500px)`: header row 1 col 1, banner row 2, screen row 3, table col 2 spanning rows anchored top.
  - Non-table screens keep chrome/notices standalone. Felt `aria-hidden`: `[data-felt]` > `[data-felt-surface]`; areas `data-area="label"` (lobby/writing label), `"green"`, `"deck"` (three stacked 24x36 px red backs, text-free), `"pool"`. `data-layer="pause|departure|result"` inert with `data-active`.
  - Hooks: `data-seat-id`, `data-meter-fill`, `data-avatar`, `data-spotlight`, `data-avatar-fade`, `data-seat-result`, `data-seat-bubble`, `data-card-id`, `data-scene-header`, `data-screen-wrap`, `data-motion-layer`, `data-result-group`, `data-result-card`, `data-result-green`, `data-result-owner`, `data-result-sparkle`, `data-game-status`, `data-update-banner`, `data-offline-note`, `data-pitch-dock`, `data-pitch-hint`, `data-confirm-region`, `data-confirm-bar`, `data-chips`, `data-pack-chip`.

- **Layout.** Square table box (`aspect-square`) in `.tbl` cell width `min(100%, clamp(22.5rem, 100% - 2rem, 30rem))` (`TABLE_BOX_CELL`; `TABLE_BOX_CELL_BELOW` for plays-first): 360 to 480 px, 16 px gutters preferred; 12 px top margin (`TABLE_CLEARANCE_PX`) clears the 6 px felt rim (`TABLE_RIM_PX`).
  - `TABLE_BOX_PX`: `phone`/`narrow`/`column` 360x360, `tablet` 480x480. Full seat 80x120 px (`SEAT_PX`), <=22% width; compact 56x64 px (`SEAT_COMPACT_PX`); at N=10 on 360 px plates are 50.4 px apart across and 72 px down (8 px clear), none touch.
  - Landscape puts table in a 22.5 rem right column (`landscape:grid-cols-[minmax(0,1fr)_22.5rem]`, `landscape:pr-4`). `[data-standings]` band 27 px in the 44 px header row; header slot row 44 px, header cell 88 px at a live non-host seat, table starts 12 px below; LOBBY has the 44 px bar alone with the same 12 px margin.
  - Short-landscape keeps the 360 px layout box; header slot widened by `margin-right: -23.5rem` (band spans top, bar under it col 1), table col 2 rows 1-3 with `margin-top: 3.5rem`, painted `scale: .911` (328 of 360 px) with `-2rem` bottom margin; geometry stays on 360 px box (9% smaller paint: 10 px labels at 9.1 px). Table screen padding/gap 4 px; update banner vertical padding 2 px.
  - At 390x844 table is 360 px with 15 px gutters (100-460); green line 516-540 must scroll clear of toast 494-708 above 136 px confirm region. Geometry checks cover N 1-10, every viewer slot, widths 360/390/480/column; 390x844 seats >=8 px from edges.
  - At 844x390 the table fits at scroll 0 and one hand card is clear above the Play bar (L1); real phones landscape/iOS safe area unproven.

- **Slots.** Lowest-round tie-break is a stable sort over holders in `joinOrder`.

- **Felt areas.** Full density green area 56x68 px at 44%, pool 46% wide at 59%; compact green 80x112 px at 50%, pool 72% wide at 68% (can overlap a side seat). Constants `GREEN_AREA_PX`, `GREEN_AREA_FULL_PX`, `GREEN_TOP`, `POOL_TOP`, `POOL_WIDTH`, `POOL_CARD_PX`. Compact N=10 back row uses 2 px gap (`gap-0.5`), others 4 px (`gap-1`). Result frame `RESULT_LAYOUT` at `RESULT_TOP` 53%/50%, >=2 px clear for N 3-10 and every viewer slot/box width; centred on box x axis.
  - Mini green card is decorative (`aria-hidden`) on `--color-card-edge` 3 px inset, content width 46/58 px; accessible `<p data-green-line>` "Green: {text}" (`round.greenLine`) wraps anywhere in full contrast.
  - Radii `FELT_GREEN_RADIUS`: full `{top:8,bottom:4}`, compact `{top:11,bottom:6}`; `feltGreenFontPx` shrinks 11 to 8 px for the longest word, counting a compound's hyphen with the segment before it. The phrase hyphenates (`hyphens: auto`) only when that word cannot fit at the fitted size (`feltGreenHyphens`), so a word that fits is never split to fill a line;
  - `hyphens: auto` leaves some long shipped words whole, so at full density `feltGreenText` gives those soft hyphens. All 158 `FAMILY_GREEN`/`ADULT_GREEN` phrases fit 46x58 px (4 lines) / 58x90 px (6 lines) with no split lacking a hyphen; a player-written word the browser does not hyphenate can still split bare.
  - Deck 8 px right of green: three 24x36 px backs, 2 px step, 28x40 px box (`DECK_*`), `DECK_SHIFT_PX` 10 px full/0 compact; clears seats/pool; no text/focusable, absent lobby/writing/over, hides with standalone green during result frame.
  - Centre label box 68x96 px (`LABEL_BOX_PX`, `LABEL_TOP` 0.5) centred 50%, clear of seats/deck/edges, `card-green-text` (6.32:1 light / 8.99:1 dark on felt). Felt `--color-felt` (`#2F6B4A` light / `#235238` dark) inside `--color-felt-edge`. `Card.tsx` keeps its 26/12 px pill; over mini green is inline with 12/6 px radii. `Pool` remount redraws frame for another `RESULT_TOAST_MS`.

- **Full seat.** Departed fades avatar only; pause dims avatar and `[data-outline]`; text keeps full contrast. `seatCaption` while writing reads `progress`: "Writing {saved} of {target}", null progress "Writing", ready "Finished writing" with check glyph; late joiner/sit-out seat "Dealt in next round" with no meter; seats show server `progress` only. `role="meter"` name "{seat}: cards written", 4 px strip on compact plate; caption+meter share one 36 px slot; literals pinned by `SEAT_LINES_PX`/`METER_PX`.

- **Pool.** Text-free backs/shapes; screen reveal list and Submitted callout carry play text; no seat attributes; arrival and reveal order do not correlate (test).
  - With empty pool between rounds, `TableScene.tsx` passes the resolved doc to `Pool.tsx`, which lazy-mounts `ResultFrame.tsx` from `Sheets`; over base renders lazy `ResultScene.tsx`.
  - Frame lifetime: view pair (`version`, `viewsRev`) where that `resolved` result first shows with doc loaded, cleared by newer pair, first play or `RESULT_TOAST_MS` (3 s), reduced motion too; equal-pair re-delivery/doc arrival does not clear; reconnect gets own window.

- **Judge spotlight.** `round.judgeId` seat carries `data-spotlight="judge"` while `submitting`/`judging`; `border-ring-j` on animated `[data-avatar]` own 2 px border, viewer `border-ring-v`, else `border-tile-frame`; no outer ring.

- **Pause dim.** `paused` change emits one 250 ms `dim` in scene step, tweening opacity 1 to 0.5 on `[data-felt-surface]` (one element, so rim/stripe/shadow dim with fill), each present avatar and each `[data-outline]`, nothing else.
  - Felt wrapper (green card/text-free pool shapes), seats list, scene root and text keep full opacity (4.5:1; 0.5 would composite to ~3.3:1). Departing avatar skipped (departure owns committed grey). `TableScene` draws end state; `stage.ts` tweens same targets.
  - Paused view is newer queue pair: running plan finishes at once, resume plays diff; pause with departure plays departure step first.

- **Departure and displacement.** Newly departed seat fades avatar 250 ms into committed `opacity-60 grayscale` (opacity only, no `filter` tween), keeps slot/box; departure layer active. `departure.withdrawn` with shrinking `round.submittedBy`/`round.reveal` plays one in-place pool dissolve. New seat not raising N fades in once at its slot.

- **Over result.** `TableScene` renders `ResultScene` in over's shared centred column (no `.tbl` cell), React draws final state, stage decorates. FINISHED with winning card and previous reveal plays the 750 ms result step once: `winnerLift`, `winnerOwner`, `winnerBurst` (seven coloured 6 px sparkles around `[data-result-card]` on `aria-hidden` layer, removed on finish/skip/end), `scoreTick` on `[data-result-row="id"] [data-score]` (scale only).
  - ENDED, first/cached, re-delivered/equal and FINISHED to ENDED plan nothing. No scene fade; `[data-layer="result"]` inactive.
  - Reduced motion shows final frame with no `animate` calls/nodes.

- **Stage.** React renders end state; stage decorates it. In-place motions are WAAPI tweens (`fill: "backwards"`, absolute delays including step offset) on `transform`/`opacity`: opacity on `[data-screen-wrap]` and seat; writing meter `scaleX` on fill (`from / to` to 1, fill carries `origin-left`); FLIP glide from previous seat box.
  - `rect`s read in one pass before first `animate`. Deal flights, pool arrivals and green flip are text-free shapes on `[data-motion-layer]` (`fixed`, `aria-hidden`, `pointer-events-none`, sibling of hand); missing box gets no flight; no flight names a seat.
  - Deal node: 24x36 px borderless face-down back, solid `bg-card-red` only, no text, centred in measured `[data-area="deck"]` or above-card fallback (centre x, top minus 80 px); transform-only keyframes to measured `[data-card-id]` box. Backs sit over deck through ~650 ms from plan start. `finish()` cancels animations and removes nodes.

- **Baseline.** A view plays nothing when unconfirmed, `conn` `saved`, or first view after `confirmed` turns true; still becomes previous view. Equal pair plays nothing but records `confirmed`/`conn`. Seats measured after finishing any running plan before next starts. Queue key (`view.version`, `state.viewsRev`); command responses keep stored `viewsRev`.

- **Reduced motion.** `table/useReducedMotion.ts` is the only reader of `(prefers-reduced-motion: reduce)` and `dc.reduceMotion` (via `lib/reduceMotion.ts`), returns OR. True makes `playPlan` return at once (no `animate` call/node), finishes mid-plan, emits no avatar animation class. CSS media query is a defensive backstop. `game/announce.ts` does not import `motion/`.

- **Hand.** `ui/roving.ts` (`nextIndex`, `useRovingRadios`) gives roving tabindex (selected/first radio `tabIndex` 0, rest -1; arrows move focus only; Space/Enter native).
  - Each card cell (`data-hand-cell`, grid, 144 px) also holds a separate native bookmark button (`aria-pressed`, 44 px, its own Tab stop) sibling to the radio; it reserves 48 px right padding (`!pr-12`), leaving 84 px text content, so `fitFontPx` uses `HAND_CARD_FIT_K` 140 (84 px at 0.6 em; 18 px shrinks to 11 px floor, then hyphens/anywhere only for a word that still does not fit); keyboard Tab stops after the selected radio walk the card bookmarks in cell order and Space/Enter activate only the bookmark.
  - `NOT_IN_HAND` clears selection and `dc.sel.*` (never resends); `PAUSED` keeps it.

  Hand has no positioning/animation classes (flights draw separately). Wrapping grid (`flex flex-wrap gap-x-2 gap-y-3 px-1.5 pt-3 pb-2`) of 144 px `Card compact` cards (`!w-36 shrink-0 text-lg`; no sideways scroll/contain). Two columns at 390x844, three at 844x390/1280x720; 7 cards = four/three rows. Gaps/padding keep selected card's 4 px raise and outline unclipped.
  - Pitch field/hint/counter sit in `[data-pitch-dock]` before `[data-confirm-bar]` (Play/slot status); whole `[data-confirm-region]` is one sticky bar, inner bar not sticky. Desktop keeps stacked 192 px region.

  Compact media `(max-width: 639px), (orientation: landscape) and (max-height: 500px)`: compact dock, hint visually hidden/placeholder, 390x844 region 136 px (dock 68, Play 44); hand reached by vertical scroll, dock fully visible above Play; at 844x390 first row clear above Play (L1). `GameBody` sets `scroll-padding-bottom` to measured inset. Short landscape dock on one line.

- **Table talk.** `selectTable.ts` sets `SeatModel.talk` (`string | null`) from `players[].talk`, null when departed/removed; `seatCaption.ts` returns emote when set, after departed fallback; `Seat.tsx` marks `[data-talk]` both densities. Full seat talks in `[data-caption]`; compact plate sr-only caption/`title` plus `TalkBubbles` layer. `plan.ts` emits `talkPop` in scene step, reading only players talk/id; `stage.ts` tweens transform/opacity 200 ms. Server owns clear boundary.

- **Avatars.** `avatarTableOf` passes talk as `emote`, so `avatarState.ts` names no `talk` identifier. `stage.ts` `poolArrive` adds/removes `avatar-toss` and sets/restores `data-loop="toss"` with flight delay/duration only while it is still `toss` (a newer React loop value is untouched), never WAAPI on `[data-avatar]`.
  - `styles/index.css` holds tile/frame tokens, loop/one-shot classes and reduced-motion backstop.
  - Rulings: writing scribble, thinking chin, bored foot-tap/watch-check/yawn by id, impatient fidget; grace 3 s, impatient 20 s, still 60 s; waiting loops become still at 60 s with text unchanged; talk overrides expression and replaces waiting loop with idle until cleared, then prior pose resumes; skipped flight plays no toss.

- **Guards.** `table/guard.test.ts`: only `selectTable.ts` may name private fields, `.hand`, `.reveal`, `.winnerId` (`TableScene.tsx` may name `resultDoc?.winnerId` only), `.awards`, or import the view contract; `TableScene.tsx`/`ResultScene.tsx` read store only for `rounds/{resolved}`; `Pool.tsx` pure props; own fields beyond `you.playerId` are `you.turn`/`you.roomCode`; `yourSubmission` forbidden under `table/`; room codes only in `selectTable.ts`/`slots.ts` label model; view `.talk` and `talk` identifier limited to `selectTable.ts`/`seatCaption.ts`/`Seat.tsx`.
  - `motion/guard.test.ts`: no private fields, card `.text`/`.pitch`, `.focus(`, `activeElement`/focus helpers; `.hand`, `round.reveal` ids/order, `round.submittedBy`, `.talk` only in `plan.ts`; only driver imports `GameSession`.
  - `table/skip.guard.test.ts`: no `preventDefault`/`stopPropagation` in `table/*.tsx` (`ResultScene.tsx` included), `motion/`, `Hand.tsx`, `Submitted.tsx`, `Card.tsx`; exception `ui/roving.ts` prevents four arrow keys only. `table/live.guard.test.ts`: no `aria-live`, `role="status"`, `role="alert"`, `role="log"`, `LiveRegion`, `useAnnounce`/`useAnnouncer` in non-test `table/` files; one polite region outside `[data-table-scene]`, none inside.
  - `styles/class-name.test.ts`: no class token into `${`. `screens/talkPrivacy.test.ts`: History source free of `.talk`; `RoundDocSchema` rejects talk key. `scripts/scene-contract.test.ts` pins whitelist and Reads column.

  Each guard has planted controls.

- **Tests.** Unit tests beside modules (`slots.test.ts`, `selectTable.test.ts`, `seatCaption.test.ts`, `Seat.test.tsx`, `TableScene.test.tsx`, `Avatar.test.tsx`, `avatarState.test.ts`, `useAvatarClock.test.tsx`, `sprite.test.ts`, `plan.test.ts`, `queue.test.ts`, `stage.test.ts`, `useMotion.lazy.test.tsx`) plus guard/token/announcement/standings/TalkPicker tests. `sprite.test.ts` covers avatar grids/outlines/palette contrast/compact plate/token parity; `slots.test.ts` pins the V4 wrap model (headless Chromium 10 px widths, <=2 lines in 79.2 px).
  - Chromium proofs: `table-scene`, `motion`, `scenes`, `table-a11y`, `keyboard`, `table-talk`, `table-talk-layout` (11.2).

- **Not proven** (no open issue tracks these; see 11.3):
  - table clearance/iOS safe area on real phone; judge/Spectating clearance, N 7-10 on devices; short-landscape column by eye at 844x390/other heights; ten-seat fit/feel, 360 px floor, compact plate readability; touch hit areas; frame timing/heat/battery with ten animating avatars, impatient loop feel;
  - reveal text legibility at 390 px; compact pool/green overlap and felt edge dark contrast; 360 px host-console rows and wide/emoji 24-code-point names; cold/failed lazy chunks; real screen readers, announcement latency, pause banner wrapping/glyph contrast; HUD type/wrapping/dark contrast/accessible line; settings chips in assistive technology/duplication; avatar shape readability at 32/40 px; felt green card/dark mode by eye, random pack draws beyond pinned phrases, lobby spectator Board chip row in real browser.
  - Also open: wrapped hand on real phones, iOS safe area and viewports other than Chromium 390x844/844x390/1280x720 (320 px, 200% zoom, larger root font, other browsers); hands >7 cards and 80-code-point texts by eye; deal flights beyond first row; short landscape other than 844x390; portrait devices other than 390x844; compact talk bubbles by eye/visible markers; 10 px compact chips readability; N 9/N 10 chip row overlaps pool strip (known); larger root font grows rem plate while px offsets stay; glide across window resize; flights to cards below fold; result card persistence through reconnect.
  - Lazy result frame: card tilt/shadow/sparkle feel/legibility; eye check N 3-10, 24-code-point owner caption and 80-code-point card/green; new token colours/composition; real screen readers while frame is `aria-hidden`; non-Chromium, zoom/font variants, cold/failed lazy chunks.

  Axe cannot check WCAG 2.5.3 or ancestor opacity. Over result: podium at N 3-10 with 24-code-point names/tied players by eye; ENDED by eye; over viewports other than Chromium 390x844/1280x800 (320 px, 200% zoom, larger root font, non-Chromium, short-landscape eye/axe); real screen-reader reading of styled over scene/decorative podium skip (manual 11.3); entry/CSS figures on other build machines.

#### Transitions

Every motion has a row. Reads names only fields `planMotion` or avatar state reads, the same public whitelist; Over's own `awards` read and `selectTable.ts`'s `winnerId` projection are prose in Scene over, not motion. A plan is computed from previous and new view and plays no motion the new view does not show.

| Motion | Trigger | Reads | Duration and easing |
|---|---|---|---|
| Green flip | `round.number` rises and `round.green` changes | `round.number`, `round.green` | 400 ms, ease-in-out |
| Deal | the viewer's hand gains cards | `you.hand` | 80 ms stagger, 240 ms flight, ease-out, capped at 7 cards; each flight is a 24 by 36 px borderless solid-red face-down back centred in measured `[data-area="deck"]` box (above-card fallback when deck missing/no shown box) growing transform-only to measured hand card |
| Seat to pool | `round.submittedBy` grows | `round.submittedBy`, `players[].joinOrder` | 60 ms stagger, 300 ms flight, ease-out; ids arriving in one diff fly in `joinOrder` |
| Pool rebuild | `round.phase` becomes JUDGING | `round.phase`, `round.reveal` | 0 ms: no motion, pool replaced |
| Reveal flip | `round.reveal` appears | `round.reveal` | 120 ms stagger, 300 ms each, ease-in-out, in `reveal` order |
| Winner lift | `resolved` rises and winning card is available (every round) | `resolved`, `round.reveal`, `rounds/{resolved}` | 500 ms, ease-out; composes card inline tilt/lift into both keyframes: `translateY((28 − liftPx)px) rotate(tiltDeg) scale(0.92)` to `translateY(−liftPx px) rotate(tiltDeg) scale(1)` on `[data-result-card]` (0°/0 px on over mini card) |
| Winner owner | `resolved` rises with winning card available (every round) | `resolved`, `round.reveal`, `rounds/{resolved}` | 250 ms delay, 250 ms, ease-out; transform/opacity on `[data-result-owner]` on felt or `[data-winner-owner]` on FINISHED `ResultScene` |
| Winner sparkle burst | `resolved` rises with winning card available (every round) | `resolved`, `round.reveal`, `rounds/{resolved}` | 0–300 ms, ease-out; 7 coloured 6 px pixels (gold, red, green, blue) on `aria-hidden` layer around measured `[data-result-card]` box, removed on finish/skip/end |
| Score tick | `resolved` rises and a `players[].score` rises | `resolved`, `players[].score` | 250 ms from 500 ms mark; scale on score only (decorative +1 is winner seat's result state, no stage node) |
| Result seat states | `resolved` rises with round doc while result frame draws | `resolved`, `rounds/{resolved}` | State only, no tween; decorative `aria-hidden` winner +1 and judge `judged` bubbles plus winner tile lift, cleared on next newer view pair or `RESULT_TOAST_MS` expiry |
| Writing meter | `players[].progress` grows | `players[].progress`, `players[].id` | 200 ms |
| Talk bubble | `players[].talk` becomes non-null | `players[].id`, `players[].talk` | 200 ms, ease-out; transform/opacity; skipped under reduced motion |
| Avatar expression | `phase`/`round.phase`, `players[].status`, `round.judgeId`, `players[].talk`, `players[].score` or `players[].departure` changes | `phase`, `round.phase`, `players[].status`, `round.judgeId`, `players[].talk`, `players[].score`, `players[].departure` | State only, no tween; mapping pure, still under reduced motion |
| Avatar one-shot / idle / pose loop | join, submit, score, judge, emote or leave transition; every present seat runs one loop from public pose | `players[].id`, `players[].status`, `round.submittedBy`, `round.judgeId`, `players[].score`, `players[].talk`, `players[].departure`, `phase`, `round.phase` | 450 ms one-shot once; idle 1.6 s bob + 3.2 s blink; writing 1.4 s; thinking 1.8 s; bored foot-tap 0.8 s / watch-check 2 s / yawn 2.4 s by id; impatient 0.5 s fidget; phase-offset by id; omitted under reduced motion |
| Avatar waiting timing | seat sits in `waiting` (ready in writing or played in submitting): first sighting at view time; 3 s grace -> bored, 20 s -> impatient, 60 s -> still | `phase`, `round.phase`, `players[].status`, `round.submittedBy`, `players[].id`, `players[].talk` | Pure injected clock, one timeout at next boundary; pose-key change resets sighting; talk replaces waiting loop with idle until cleared; no timer under reduced motion/pause/unmount |
| Avatar toss | an arrival (`poolArrive`) actually draws its face-down flight | `round.submittedBy`, `players[].joinOrder` | CSS class `avatar-toss` and transient `data-loop="toss"` hook on origin avatar with flight's exact delay/duration (transform only) |
| Round-phase crossfade | `round.phase` changes | `round.phase`, `phase` | 250 ms crossfade |
| Scene change | `phase` changes | `phase` | 250 ms crossfade |
| Withdrawn card dissolve | departure with `departure.withdrawn` and `round.submittedBy` or `round.reveal` shrinks | `players[].departure`, `round.submittedBy`, `round.reveal` | 250 ms, one in-place pool dissolve per view, never toward a seat |
| Seat departure fade | `players[].departure` becomes non-null | `players[].departure`, `players[].status` | 250 ms fade |
| Lobby seat fade | `players[]` gains a seat in LOBBY | `players[].id`, `phase` | 250 ms fade |
| N glide | a join raises occupied-slot count | `players[].joinOrder`, `players[].status` | 250 ms glide, ease-out |
| Pause dim | `paused` changes | `paused` | 250 ms opacity |

**Avatar toss**

- prior `data-loop` restored or cleared on finish/skip/cancel while still `toss` (newer loop untouched)
- no second flight, no scripted animation on `[data-avatar]`
- removed on finish/skip/cancel
- skipped with flight (coalesced view, reduced motion, no arrival/box/card)

There is no over fold: over base is single-layer and its felt is not rendered. The result step reads `resolved`, `round.reveal` and `rounds/{resolved}` (lift, owner, sparkle burst every round; tick reads `players[].score`), and no motion reads `winnerId` or `awards`; `selectTable.ts` reads `winnerId`/`phase` for result model, Over reads `awards`/`players[].score`, `TableScene` reads `rounds/{resolved}` for live result frame/seat states, lazy `ResultScene` reads `rounds/{resolved}` for over winning card/owner.

- Round-phase crossfade and scene change are a fade-in of new screen's wrapper (opacity only; React replaced old DOM, not kept), one fade when both change in a view; over base has no scene fade. New seat not raising N (displacing late joiner, any lobby join) fades in once at its slot with no glide; join raising N glides seats present in both views with no fade-in.

**Anonymity (the pool).** Plays are anonymous. A face-down card flies from its seat to a seat-less central pool in real submission order as far as observable (`round.submittedBy` sorted by `joinOrder`, not time, PJ6, so order is observable only across successive views; ids in one diff fly in `joinOrder`).

- Only a SUBMITTING next view plays an arrival: coalesced views (own-action response then round-close snapshot) and a flight onto JUDGING pool would draw a seat-to-card pairing, so that pair plays only flips.
- On SUBMITTING to JUDGING, pool is rebuilt: face-down cards are interchangeable, so no node/key/position carries over from arrival. Reveal flips are keyed only by `submissionId`, in `reveal` order, with no seat link, so no seat is ever paired with a card before `pickWinner`.
- Cards fly from seats in real submission order while reveal uses `revealOrder`; a test pins that the two do not correlate via a test-supplied derangement (fixture default identity order). Withdrawn-card dissolve is in place for the same reason: pairing is derivable from diff, so animation must not draw it.
- Avatar toss rides that flight as a CSS class and transient `data-loop="toss"` hook on origin tile (same delay/duration, no second flight/node), carrying no player id/name/slot; pool card and flight node stay seat-less.
- Skipped flight (coalesced view, reduced motion, face-up card, missing box) plays neither flight nor toss. Every submitting back, including viewer's own play, is an ordinary face-down slot that may receive a `poolArrive` flight; a face-up reveal card at an arrival index is still skipped, so no seat is ever paired with a face-up card.

#### Timing

- **Ordering key.** Queue is ordered by pair (`version`, `viewsRev`) lexicographically (4.2). A newer view finishes current motion instantly (jump to end state) and starts plan for new view. Never queue: no backlog, no replay of intermediate views.
  - Equal pair re-applied (command response and snapshot at same `version`) plays no plan; lower pair dropped; exception is a resolved rise whose view arrived before `rounds/{resolved}`: queue keeps that raised pair and, when doc arrives as equal-pair offer for same rise, finishes any running pre-doc plan and emits deferred full result step once (lift, owner, burst, tick), cleared by skip, reduced-motion finish or unmount before doc.
  - Driver keys offered view by (`version`, `viewsRev`), so listener snapshot replacing view object at same pair is that equal-pair offer, not new view. Rebuild at same `version` and higher `viewsRev` is new view whose plan is empty unless a field changed.
- **First view.** First applied view and cached "Saved copy" snapshot have no previous view, so `planMotion(null, view)` is empty: end state shows at once.
- **Parallel and sequence.** Within one step, motions run in parallel each with its stagger. A plan is its steps in fixed sequence:
  - (1) departure (dissolve/fade, 250 ms), (2) scene (crossfades, writing meter, talk bubble pop, lobby seat fade, glide, dim: 250 ms, meter/talk pop 200 ms), (3) result (750 ms every round: winner lift 0–500 ms, winner owner 250–500 ms, 7-sparkle burst 0–300 ms, score tick 500–750 ms; winner seat's decorative +1 is static outside queue), (4) green flip (400 ms), (5) deal (6 x 80 + 240 = 720 ms at most), (6) seat to pool (8 x 60 + 300 = 780 ms at most), (7) reveal (8 x 120 + 300 = 1260 ms at most).
  - `STEP_ORDER` is `departure, scene, result, green, deal, pool, reveal`.
  - Step lasts longest motion (delay plus duration); plan lasts sum of steps.
- **Cap.** If plan lasts more than 1800 ms, every delay/duration multiplies by 1800 / plan length, so plan lasts exactly 1800 ms; otherwise nothing changes. Cap applied by `motion/queue.ts` around `planMotion`.
  - Seven-step sum is 4410 ms, but steps co-occur only when view carries all triggers; a coalesced view can carry result, green flip, deal and pool (reconnect or mixed cache from round into next round's SUBMITTING view has `resolved` risen, new green, new hand, new `submittedBy` ids): 750 + 400 + 720 + 780 = 2650 ms, compressed by 1800/2650 = 0.679, so 500 ms lift and 300 ms reveal flips play at ~340 and 204 ms. Departure and scene fade take it to 0.57.
  - `plan.test.ts` proves `capPlan` on 2650 ms composition and resolution plus green flip plus seven deals (750 + 400 + 720 = 1870 ms, compressed to exactly 1800) through `planMotion`; property test pins 1800 ms bound for any plan.
- **Easing.** Arrivals ease-out, `cubic-bezier(.2,.7,.2,1)`; flips ease-in-out.
- **Avatars.** Avatar states derive from previous/current public snapshots in `TableScene`: pure mapping emits `expression`, `oneShot`, `loop`, `pose` keyed by seat id; `useAvatarClock` schedules one timeout at next boundary from `avatarTiming` (injectable clock/scheduler; no timer when still, paused, reduced, unmounted or no seat waits).
  - Idle/writing/thinking/bored/impatient loops are CSS keyframes outside scripted queue (phase-offset by `--avatar-delay`); one-shots are one CSS class until next view.
  - `avatar-toss` is not a loop and not outside scripted queue: scripted `poolArrive` adds it to origin avatar with flight's absolute delay/duration (`--avatar-toss-delay`, `--avatar-toss-duration`) and sets `data-loop="toss"` for the flight, restoring/clearing the prior `data-loop` only while it is still `toss` and removing the class/vars on finish/skip/cancel (a newer React loop value is untouched); no scripted animation targets `[data-avatar]`.
  - Scripted plan animations and avatar loops are distinct: MO19 allows only avatar loops after plan; MO20 requires zero animations under reduced motion.
- **Reads.** A plan is pure function of two views and round doc, tested without DOM (`planMotion`).
- **Duration.** The 9.1 motion bullet's 120 to 200 ms applies to UI transitions (buttons, sheets, focus); table scale here is deliberately longer.

#### Skip

- **`prefers-reduced-motion`** and per-device "Reduce motion" setting (in Me, stored locally) both finish every plan at once: end state shows with no flight, flip or stagger. New talk bubble draws statically (no pop) and still shows text.
  - Avatars emit no animation class, render as one still frame with static pose accent (pencil, chin or arms) and `data-pose`, suppress one-shots and every pose loop; no timer, animation frame, WAAPI animation or `getAnimations()` call runs.
  - Every played card appears in pool as its still face-down back (including viewer's own play) with no flight or toss; toss class never added and `data-loop` stays the static loop value.
- **Tap or key.** Capture-phase `pointerdown` on scene root (confirm bar and every seat/screen inside it included) finishes queue; bubble-phase `keydown` on root does too unless already `defaultPrevented` (arrow on a hand card is the hand's own, and capture listener cannot see that). Neither calls `preventDefault` or `stopPropagation`.
  - Header cell (`[data-scene-header]`: top chrome status row/notices, then standings band and talk trigger with sheet) is inside scene root, so `pointerdown`/`keydown` targeting inside it is ignored: talking mid-deal by pointer or keyboard never cuts motion. Tap or key skips only scripted queue (finishing flight also removes toss class and restores `data-loop` only if still `toss`); decorative avatar loops keep running because they carry no state.
- **Nothing moves under the finger.** Interactive hand and reveal cards are always in final layout boxes; flights draw on `aria-hidden` visual layer. Finishing queue on `pointerdown` never moves a tap target, so click lands on card touched.
- **Nothing by motion alone.** No transition-table row conveys state by motion alone. Under reduced motion end state shows plus announcement below. Result scene shows winner/ended note, ranks, names, scores, podiums, winning cards and owner text without animation; felt result frame shows tilted framed card, paired green, owner caption, seven static coloured sparkles and winner/judge seat states (same end state, zero `animate` calls); owner caption present whenever winning play matches card, burst creates no nodes, `animate` never called, no flight/motion node exists.

#### Accessibility

No-fallback: the table needs no canvas to be usable.

- **DOM first.** Seats, names, scores, hand, reveal and controls are semantic HTML. Canvas/SVG is decorative and `aria-hidden`: avatar tile/frame/shadow, crown/check glyphs, pose accents/loops/one-shots/toss, card-back/deck decoration, and lobby/writing centre label (`[data-area="label"]`). The label is decoration; header subtitle, Lobby/Board waiting note and screen text carry accessible copy; no focusable descendant/tab stop. Nameplate, caption, status and compact `title` are the only meaning carriers; state never rests on motion alone.
- **Keyboard order.** Status links/notices, header (non-lobby live screens: standings band's accessible line not focusable, then talk trigger; lobby has neither band nor trigger), green line, pool/reveal, hand (one roving radio Tab stop; then each non-empty card's bookmark is its own native Tab stop in cell DOM order), pitch dock, Play bar, seats last. Roving tabindex in hands/reveal lists (9.2). Talk sheet is existing `Dialog` (focus trap, Escape closes, focus returns to trigger).
- **Reading order.** DOM order: top chrome (status row/notices), header bar (title/subtitle, Host console and My seat icon links) and, on non-lobby live screens, header standings band (absent in lobby), screen (judge line, green line, reveal in `reveal` order, hand, pitch dock, Play bar), banner, seat list last. Play bar keeps `SlotStatus`.
  - Over base: header, result scene, screen, banner (no seats). Talk trigger and `Dialog` render inside `[data-scene-header]` after standings band on non-lobby live screens; `phase` LOBBY has no header slot, band or talk trigger. Header row is first in DOM/visual order on every base (judge reveal/judging wait included); nothing of picker precedes scene.
  - Modal `Dialog` sits in top layer and owns active live region while open; header motion exemption (Skip) means tap/key on trigger/sheet does not finish a running plan.
  - Who has played is carried by seat list (Played, Choosing, Waiting, Judging, Judge badge, in `joinOrder`, never aligned with pool cards), reached after the screen, not between green line and reveal. `table/TableScene.test.tsx` checks order in all nine scenes (seats in `joinOrder` against shuffled `players[]`, judging pool in `reveal` order with no seat/player/owner/slot/name attribute).
- **Round result frame.** Felt result frame, paired green, owner caption, static sparkles and seat result bubbles are inside `aria-hidden` felt or decorative bubbles: no live region; result toast remains one accessible copy naming owner/card. Seat captions, names, scores and compact titles unchanged; winner `+1` and judge `judged` are decoration, never sole state signal.
- **Result scene.** Podium and score bars are `aria-hidden="true"`, so ranked `<ol aria-label="Final standings">` is the one accessible copy of ranks, names, scores and "(you)" marker; winning-card panel's inline mini cards, `[card removed]`, owner line, winner/ended note and rounds played are plain text; decorative arrow `aria-hidden`. No heading in result scene (Over h1 stays first), no live region, no full-size `Card`, no private field, card text/ids never in `aria-label`/`title` (section label `over.title`; list label `over.finalStandings`).
- **Standings HUD.** `[data-standings]` band holds one accessible copy as sr-only `<p data-standings-strip>` and sibling visible `[data-standings-hud]` (`aria-hidden="true"`) with three always-present `[data-standings-slot]` spans: visible text differs ("First to 6" vs "First to 6 points", no dot before Round) and never leaks into accessible node; neither is live region; band/header slot absent in `phase` LOBBY (including lobby spectator Board).
- **Talk trigger and sheet.** One compact 44 px native "Say something" ghost button at right of standings band row shows for seated players on every live table screen in WRITING/PLAYING (writing, ready, hand, submitted, judge wait, judge reveal, judging wait, sit out), never spectators, unseated host, departed viewers, LOBBY/over or `unknown`. Paused screen keeps it visible but disabled and closes an open sheet (`setTableTalk` returns `PAUSED`).

  It reads viewer's own `players[].talk` ("You said: {emote}") and disables after use; open sheet closes when talk set remotely or picker becomes ineligible (does not reopen on next round's clear).
  - Opens existing `Dialog` sheet of eight `TALK_EMOTES` literal ids/labels (`data-talk-emote`), each 44 px native button in two-column grid, plus 44 px ghost Cancel, no text field; selecting sends `setTableTalk` `{emote}` on its own `talk` slot (never shares/supersedes `finishWriting` on `lifecycle`) and closes; Escape/Cancel closes; `<SlotStatus slot="talk" />` and error copy sit full-width under band row; errors (`ALREADY_TALKED`, `PAUSED`, etc.) show as `role="alert"`.

  `screens/TalkPicker.tsx` keyed in `GameBody` by screen key/round number/pause state so stale error clears next round/screen/pause. Rides lazy `Sheets` chunk through null `Suspense` fallback (10.1); `talk.trigger`/`talk.said` copy in `i18n/lazyCopy.ts`.
- **Announcements.** Table adds no copy. One polite line (9.2) from `game/announce.ts` over previous/next views, in priority order: each new leaver once (`round.departed.*`); "It's your turn." plus screen line when viewer newly becomes waited on; "Round N is in." for new `resolved`; each seat whose `players[].talk` newly became non-null once in `players[]` order as `<name>: <emote>` (`announce.talk`). Own actions, plain snapshots, clears, equal re-applied view and first view announce nothing. Motion never replaces/repeats line; line never names owner for pending card.
- **Focus.** Motion never moves focus. Own-action screen changes follow 9.2; remote updates only announce.
- **Not proven.** Real screen readers (including standings accessible line against `aria-hidden` HUD), announcement latency and felt's silence in rotor: manual script 11.3; no result is recorded and no open issue tracks it.

### 7.2 Screen and flow inventory

Field names: LLD 2 §4.2; scenes/motions: 7.1a. Every live screen except loading skeleton, Departed, unknown and disabled spectator doc renders in `TableScene`; Me has "Reduce motion" beside theme control (`dc.reduceMotion`, §6.1). Cmds = client command types (LLD 5 §2.4) or callables. Common: loading skeleton; connection chip `Saved copy`/`Offline`/`Reconnecting` (hidden live); errors per §9.4 as toast or inline for forms.

| Screen | Shown when | View fields rendered | Cmds | Empty / loading / error specifics |
|---|---|---|---|---|
| Home | `/` | none | `joinGame`, `lobbyInfo` (optional), `listGamesByHost`, `hostProfile` | Pixel start-screen (9.1): join form, "Paste a link", "Your games", "Host a game" (only these when no games). |
| Past games | `/games` | none | `listGamesByHost` (signed in only) | Pixel start-screen (9.1); `GamesSwitch` shows both entries (Past games `/games`, Live `/`; 44 px, no count), loading included. |
| Join (invite) | `/g/:id`, no session | none (`lobbyInfo` only) | `joinGame`, `lobbyInfo` | Name field + 24-code-point counter; `NAME_TAKEN`, `ROOM_FULL`, `CONTENT_REJECTED`, `WRONG_PHASE` inline; code and name sent together (LLD 5 §7.3). |
| Host sign-in / create | `/host` | none | email link, `hostProfile`, `listGamesByHost`, `createGame` | Sent-state + resend cooldown; paste-link path; create form (`hostName`, target, profanity filter, pack per 7.4). |
| Lobby (`lobby`) | `you.turn = lobby` | `players[]` (`name`, `status`, `isHost`), `target`, `targetFrozen`, `settings`, `you.roomCode` | host: `startGame`, `updateSettings` (target, profanity filter, Pitch switch in LOBBY), `removePlayer` (confirm) | <3 players: "Need {n} more to start" in host confirm bar, Start off; `startGame` `NOT_PLAYABLE` copy. |
| Writing (`write`) | `you.turn = write` (also late joiners in PLAYING) | `you.writeTarget` (red), `you.cardsLeft` (red), `draft` region, `players[].progress`, `waitingOn` | `saveDraft`, `finishWriting`, `leave`; bookmark `saveCard` | Red-only numbered list (name "Red card n"), no green field/count/prompt or red-count heading; pack supplies green deck. |
| Ready (`ready`) | after `finishWriting`, or late joiner waiting | `players[].cardsLeft`, `players[].progress` (red counts only), `phase`, `pause` | `leave` | Header "You're ready", no subtitle. |
| Hand (`hand`) | `you.turn = submit` | `round.green`, `round.number`, `round.judgeId`, `you.hand`, `settings.variants`, `you.powerUsage` | `confirmSubmission` (`pitch?`: pitch field in dock above Play bar, only when `settings.variants.pitch` on, sent only when non-blank); bookmark `saveCard`; `writeIn`/`redraw`: not built (M8) | Hand is 7 cards; skeleton of 7 slots; `NOT_IN_HAND` (clears selection), `STALE`, `PAUSED`, `ALREADY_SUBMITTED` copy. |
| Submitted (`submitted`) | `you.turn = submitted` (non-last submitter; last closes round in same command and sees `judgingWait`) | `you.yourSubmission`, `round.green` | none (read-only) | One note callout: "You played: “{text}” with a pitch. The judge sees plays in a shuffled order, with no names." (pitch clause omitted when no pitch), keeping `You played:` prefix |
| Judge waiting (`judgeWait`) | judge, SUBMITTING | `round.green`, `round.judgeId` | none (host's `closeSubmissions` in console) | Header "Round {n}", subtitle "You are judging"; judge line, green line, band alone in header; no progress (Judge badge and played marks on seats) |
| Judging, judge (`judgeReveal`) | `you.turn = judge` | `round.reveal[]` (`submissionId`, `text`, `pitch`), `round.green`, `round.submittedBy` | `pickWinner`; host `passJudging` | Cards in `reveal` order; selection survives refresh; `STALE`, `NOT_FOUND` copy; header "Round {n}", subtitle "You are judging"; band alone in header |
| Judging, non-judge (`judgingWait`) | `you.turn = judge_wait` | same `reveal[]` read-only, own card tagged "Yours" from `you.yourSubmission.cardId` | none | Reveal and cards-in group name only: no "Waiting on {name} to pick a winner" (judge is seat with Judge badge). Header "Round {n}", subtitle "{judge} is picking"; band alone in header |
| Round result (toast only) | `resolved` advanced | `rounds/{resolved}`: `green`, `winnerId`, `winnerCardId`, `plays[]` (with owners), `absent`; names from `players[]` | `castVote` (not built, M8); bookmark `saveCard` | Fixed bottom slot, screen does not move; skeleton until doc arrives; winner line always, rest behind one native disclosure; redacted text "[card removed]". |
| Sit out (`sitOut`) | `you.turn = sit_out` | `round.green`, `round.judgeId` | none | "You're sitting this round out and will be dealt in next round"; header "Round {n}", subtitle "{judge} is judging"; band alone in header |
| Paused (`paused`) | `you.turn = paused`, `paused` | same as underlying phase, `players[]`, `pause` | `leave`; host `endGame` on host console | Header "Round {n}" (or "Game paused" with no round), subtitle "Game paused", then tinted pause banner from `pause` |
| Over (`over`) | FINISHED / ENDED | `winnerId`, `players[].score`, `resolved`, `phase`, `awards`, `rounds/{resolved}` | `castVote` (not built, M8); host `endGame`/`deleteGame` | ENDED: "The host ended this game" in screen and scene. |
| Board (spectator, unseated host after lobby) | `audience` spectator, or host outside LOBBY | `LiveViewBase` only | spectator `castVote` (if `vote`; not built, M8) | Header "Spectating", subtitle "{judge} is judging" when round exists, or "Game paused" when paused (no My seat for spectator/seatless host; Host console for host); no hand. |
| History | `/g/:id/history` | round docs, `players[]`, `awards`, `you.myVotes` | `castVote` (not built, M8) | Empty: "No rounds yet"; own card has no vote button (server also rejects `own_card`) |
| Host console | `/g/:id/host` | `host` (`roomCode`, `playability`, `writeCountsOverride`), `players[]`, `round`, `settings`, `phase` | `updateSettings`, `removePlayer`, `removeCard`, `closeSubmissions`, `passJudging`, `endGame`; `reissueRejoinLink`, `deleteGame` | See 7.5; "Back to the game" link to `/g/:id` under heading is first tab stop |
| Departed | `DepartedView` | `reason` | none (Watch unowned) | "You left" / "The host removed you" / "This game has ended for you" (unknown reason reads as ended); Home only. Watch and Join remain unowned |
| Gone | own view doc missing from server | none | none | "This game was deleted"; registry entry removed; `clearGameLocal` and cache clear run (WC15); no share or Me link |
| Me | `/g/:id/me` | own `players[]` name, own link from IDB, own saves count (seat only) | `leave`; `registerPush`, `unregisterPush` (not built, M7) | Seat: copy personal link (or "ask the host to reissue" when none stored), Leave (confirm). Copy uses shared control: "Copied" then back, or "Couldn't copy" until next attempt; link never shown. |
| Blocked / Update | `CLIENT_OUTDATED`, unknown schema, App Check probe | none | none | Full-screen with Reload / Retry |

**Home**

- "Your games": unfinished hosted rows (`phase` not `FINISHED`/`ENDED`) + remembered records without `finalPhase` (departed/gone unclassified).
- `GamesSwitch` (`<nav aria-label="Games">`, 44 px, no count) appears once a finished game is known, showing Live (`/`) and Past games (`/games`); pre-`finalPhase` seat stays until opened once.
- List skeleton; `RATE_LIMITED` countdown; uniform not-found copy.

**Past games**

- Rows: remembered `finalPhase` records + hosted `FINISHED`/`ENDED` rows, once each (host wins unless registry holds seat, keeping "Playing as {name}"), newest by `createdAt` (hosted) / `lastOpenedAt` (remembered; not end date).
- Row: label, short date, `/g/:id` link (History one tap further); no winner/standing/count for remembered-only.
- Signed out: remembered only.
- Signed in: first page; "Show more" follows `next`; `CLIENT_OUTDATED` sends to outdated block; other failure: list error with Retry, never empty.
- Unreadable storage = empty.
- Empty: "No finished games." + home link.
- No other player's name/secret/card.

**Join (invite)**

- `lobbyInfo` is optional, only a hint whether the invite is still joinable.
- Response naming a held game asks "Switch to this link?" before replacing seat/host session (§2.4), replacing screen content; Home keeps one `main`/heading.
- Transient failures retry `idempotencyKey` from `dc.join.pending` (§6.1), recovering committed join after code expiry too; replay `NOT_FOUND` (seat signed in elsewhere) drops key, shows not-found copy + personal-link pointer.
- Default `JoinForm` presentation (Home pixel); no "Watch" yet.

**Host sign-in / create**

- Rate limit shows `retryAfterMs`; `invalid-argument` not retryable; host callables raise outdated block (§8.5).
- Show more ignores taps while loading.
- Pixel start-screen both states (9.1).
- Signed in: h1 "Your games", "Create a game" first, then unfinished hosted rows only
- "Show more" follows `next` even if no unfinished rows
- "No games yet." only when no loaded page has unfinished rows and `next` null
- 44 px "Past games" link to `/games` (no count) appears once a loaded page includes FINISHED/ENDED
- finished hosted games live only on `/games`.
- No sign-out yet.

**Lobby (`lobby`)**

- Header "Lobby", subtitle "Room {code} · works 72 h", icons My seat/Host console, Share button; no band/header slot.
- Share sheet: room code (72 h), link (no expiry).
- Host settings once: Score target select ("Automatic ({n})" from `view.target`), Profanity filter checkbox, Pitch switch (native 44 px checkbox, hint, only variant control; no write-in/redraw/vote/spectator toggles), static pack chip (`[data-pack-chip]`: "Family pack"/"Adult pack"/"Unknown pack").
- Host sticky confirm region: Start game, "Need {n} more to start", host/lifecycle `SlotStatus`, alert/error; Start disabled <3 players/cached.
- Host-only `Players` roster: `data-name` rows, You/Host, 44 px Remove, `Remove {name}`; seated player no roster.
- Seated player: no controls/Start/roster; under Share, read-only `[data-chips]` "Target {n}"/"Filter on/off"/"Pitch on/off" + pack chip, no control/tab stop, then waiting note; lobby spectator Board same.
- Share/code/links stay; explainer/Copy link deferred.
- Pack frozen; filter on sends `{profanity: "on", pack: "family"}`.

**Writing (`write`)**

- Each non-empty row has a lazy sibling bookmark (lazy `Sheets`, 44 px, `aria-pressed`, native button, label Save/Saved: {text}); empty/whitespace rows have none, pressing never edits the draft or Finish gating, and edits update the control.
- Header "Write your cards", subtitle "Still to go: N red" (`you.cardsLeft`), Saved/Saving.../Not saved chip (`role="status"`, `data-save`).
- Static primer above list: "How a round works" 3-step `<ol>` (judge flips green adjective; others play fitting red noun; judge picks winner), 3 green→red examples, note "Examples only. Your round's green cards come from the game."; followed by the two muted explainer lines and the "No cards yet. Add one below." empty note only while no card is written.
- All four ride lazy `Sheets` as `WriteIntro` (copy in `i18n/lazyCopy.ts`), read no view field/control, absent in a game created without a card pack.
- Target `you.writeTarget.red`; gameplay.md unchanged.
- Per-row counter only on focus or >=70/80 code points (astral safe, no `maxLength`); not live region.
- Bookmark errors are `role="alert"` lazy copy; state follows the shared lazy `saves/{uid}` listener (no optimistic flip; a pending save makes only that control inert with `aria-disabled`, ignores repeat activation and keeps keyboard focus).
- A game created without a card pack (`writeTarget.green > 0`): title only, "This game predates the card pack and can't be finished here. The host must end it.", no editor.
- Sticky confirm region: error alert, full-draft prompt, Finish; "Still to go" is subtitle.
- Full draft while writing: prompt above Finish (only clean/no save in flight) says saving does not finish, names Finish writing.
- Late joiner banner: "You joined a game in progress. Write your cards, then you'll be dealt in next round" (`lobbyInfo` carries no phase, ID14, so this shows only after joining).
- With `pause`: tinted banner (bold reason, late-writer lines, what happens next) below it, no Share invite.
- Band alone in header: HUD "Round {n}" only when round exists (empty before round 1 in WRITING; live for late joiner in PLAYING), "First to {target}", "You {score} of {target}"; sr-only "You 0 of {target}" + "· Round {n}" exactly when `round !== null`.
- Table: writing seats "Writing n of 10" + meter (`players[].progress` red counts; own seat too, never local draft), finished seat "Finished writing"; primer above red list.

**Ready (`ready`)**

- "Still to write": only seats with non-null `players[].cardsLeft` ("Name: 6 red to go" on rev-5 doc without `progress`), red-only ("Name: 4 of 10 red"); in PLAYING submitters/judge in `waitingOn` excluded; no writer: "Everyone else is ready.".
- WRITING "Waiting for others to finish"; PLAYING "You're in. You'll be dealt in at the next round".
- With `pause`: tinted banner with bold reason and watcher's resume line ("…everyone has finished writing", never "You can keep writing"), no Share invite.
- Band alone in header: round slot empty when `round === null`, "Round {n}" for late joiner's Ready in PLAYING; accessible "You 0 of {target}" + "· Round {n}" exactly when round exists.
- Table: viewer's seat "Finished writing" no meter; other writers keep counts/meters.

**Hand (`hand`)**

- Each card has a non-empty-text bookmark as a sibling outside its radio inside the card cell (`data-hand-cell`), reserving space inside the card footprint (`!pr-12`, leaving 84 px text and `fitFontPx` k=140) and keeping roving radios/selection/confirm unchanged
- the radio group stays one roving Tab stop while each bookmark is a separate native Tab stop (Space/Enter activates only it), never selects or sends `confirmSubmission`.
- Header "Round {n}", subtitle "{judge} is judging" (`round.judgeId`; judge line in screen).
- Above green line: band alone in header from `players[]` (`name`, `score`, `joinOrder`), `target`, `resolved`, `round.number`.

**Submitted (`submitted`)**

- no count, hint or list.
- Felt draws every submitted play, including own, as identical back, so callout is only play cue; who has played is on seats.
- Header "Round {n}", subtitle "{judge} is judging"; band alone in header.

**Round result (toast only)**

- Played cards only carry bookmarks: winner line and each "Also played" row with non-null text; none for `[card removed]`, spectator or unseated host (seated host included).
- Over has no toast/inline panel: result is table scene's `ResultScene`

**Paused (`paused`)**

- `aria-hidden` pause glyph and bold first reason — "Waiting for 1 more player" / "Waiting for {n} more players" (separate keys), or "Waiting for Sam to finish writing" when seats with status `writing` cover `needed` (otherwise one "{name} is still writing" line each after the count) — then "The game picks up again once enough players have joined and finished writing. The host can also end it.".
- Beyond resume line, only if count line applies (not `onlyYou`/`covered`), "Share invite" opens lazy share sheet; header has no Share.
- Host gets link "End the game from the host console" to `/g/:id/host` (link, not button; bar icon same route).
- `round.judgeId` may be `null`; band alone in header.

**Over (`over`)**

- Header "Final results", subtitle "Finished"/"Ended"; keeps 44 px Home icon link to `/` beside History (accessible name "Home", both FINISHED/ENDED), People's Choice and `[data-podium]` awards; header is band alone.
- `ResultScene` and Over main share one centred `max-w-xl` column.
- Winner line (`over.winner`) or ended note, `aria-hidden` 2-1-3 podium (gold/silver/bronze 90/66/48 px, 40/34/34 avatars, names, scores), accessible ranked "Final standings" `<ol>` of all players ("#n", name, "(you)", score, proportional bar, "{n} rounds played") and, on FINISHED only, `Winning card · round {n}` panel with mini green→red cards and owner (`over.winningOwner`) from `rounds/{resolved}` are `ResultScene`.
- No inline result/Dismiss/second Winner line; ENDED has no winner line/winning-card block.

**Board (spectator, unseated host after lobby)**

- In LOBBY: read-only chip row ("Target {n}", "Filter on/off", "Pitch on/off", pack) + waiting line `lobby.waiting` as plain text (accessible copy for decorative felt; no room code), no band/header slot.
- Later phases: no chips/pack.
- Disabled spectating: "Spectating isn't available".
- Paused: tinted pause banner, no Share invite; WRITING pause gets seat-neutral resume line, never "keep writing".
- Outside LOBBY band has no seat: HUD "First to {target}" + "Watching", "Round {n}" if `round !== null`; sr-only "First to {target} points · Round {n}" (no round when null).
- Band alone (plates carry scores).

**Me**

- Seat leave confirm appends "Cards you saved haven't been kept yet. Leaving gives them up." only when the shared lazy saves doc is loaded non-empty; loading/empty do not warn.
- Host: no personal link, note to sign in, Leave confirms they cannot sit down again (conflict 9), never the saved-cards warning (seated host keeps host-uid saves); host with no seat has no Leave.
- Leave sends command; WC15 cleanup on tombstone (§6.1).
- Seated player also sees band (HUD "Round {n}" if round exists, "First to {target}", "You {score} of {target}"; accessible "You {score} of {target}") from `players[]`/`target`, no list.

**Table or page.** `SCREEN_MAP` maps 14 `ScreenKey`s: eleven `table`, `board` `board-if-view`, `departed`/`unknown` `page`. Ten full-screen routes have no table: Home, Past games, Join, Host sign-in/create, Host console, History, Me, Departed, Gone, Blocked/Update (last three routes lazy). Sitting-out seat reads "Dealt in next round"; disabled spectator doc (`view` null) shows "Spectating isn't available" on Board only.

**Pitch field.** Input "Pitch it (optional)" in `[data-pitch-dock]` before `[data-confirm-bar]`, only when `settings.variants.pitch` on (default on; LOBBY switch). Hint "Don't say whose card it is"; counter "{n} of 140 characters" counts `clean`-normalized code points against `TEXT_LIMITS.pitch`, no `maxLength` (open question 5).

- Blank omits `pitch`; else trimmed. Over 140: `aria-invalid`, error counter, Play disabled, nothing sent; server `CONTENT_REJECTED` shows reject copy. 44 px input outside live region, disabled while sending, not persisted, cleared on round change. Judging shows `card.pitch` quote beside card. Sticky region 192/136 px desktop/compact, one line short landscape (7.3).

**Standings.** `Standings` (`screens/standings.tsx`) mounts via `GameBody` as `TableScene` header on live table views except LOBBY; only `Game.tsx`/`Me.tsx` mount it. Reads `players[].score`, `target`, `round.number`, `audience`, own id.

- Tinted `[data-standings]` has `sr-only` `<p data-standings-strip>`: "You {score} of {target}" (seated) or "First to {target} points" (no seat), + " · Round {n}" iff round exists.
- `aria-hidden` HUD slots: round ("Round {n}" iff round), target ("First to {target}"), you ("You {score} of {target}"/"Watching"). Visible copy omits "points"/dot. Band alone incl. Over (plates show scores; Over lists ranks/rounds); never a list or live region (§9.2).
- Plates mark top "Leader" (`data-leader`, text); none at 0. Not proven: losing "N rounds played" live (no open issue tracks it); HUD type/contrast by eye (narrow wrapping unproven).

**Who has played.** No round screen or Board shows aggregate progress/wait hints. Seats carry Played, Choosing, Waiting, Judging and Judge badge as text (sr-only on compact plates); `game/announce.ts` never announces progress; `round.nobody` stays only for host console's "Waiting on {names}". Not proven: seats alone on a ten-seat phone, low vision, or sole Judge-waiting cue (no open issue tracks these).

**Not built (M8).** "Watch" (Join/Departed). **Not built (no milestone).** Host sign-out (`signOutEverywhere` parsed, unused). Left/removed devices show Departed; cold reopen can land on `NeedsLink` (conflict 24), and Home can rejoin by room code after asking to replace the held seat (§2.4).


### 7.3 Wireframes

**Not built (M8).** Redraw, write-in, vote and spectator controls in these wireframes. **Not built (M7).** Any notification control in them.

`docs/mockups/m6-table-ui.html` renders static mockups (light/dark); design aid, not production code; this section is the specification.

Phone: one-handed, primary actions in bottom third inside confirm bar. Felt omitted; table boxes start `TABLE_CLEARANCE_PX` (12 px) below the header band row, clear of sticky header/band/talk trigger (7.1a).

Band as in 7.2 Standings; figures show `Round 4 First to 6 You 2 of 6` with `[Talk]` beside it (right of same row for seated WRITING/PLAYING).

**Hand (non-judge, SUBMITTING, pitch on).** Selected card raised/outlined; second tap on Play sends. Pitch dock sits above Play in the sticky confirm region (see 7.2).

```
[Saved copy]
Round 4                 [host][seat]
Maya is judging
Round 4 First to 6 You 2 of 6 [Talk]
Green: Sticky
Your hand (7)
  [The DMV] [Pizza]       144 px compact cards, role=radio, selected
  [Tax Day] [My first car] raised, clear focus; 2 across at 390, 3 at
  [The Moon] [Taco Tuesday] short landscape/1280; vertical scroll only
  [Airport pickup]
--- confirm region (sticky) ---
  Pitch it (optional) 0 of 140 chars   hint placeholder; 136 px
  [Don't say whose card it is       ]
  [ Play "Pizza" ]   Redraw hand (once)
```
Short landscape/1280: 3 across beside 360 px table; whole hand may pass fold at scroll 0 (vertical scroll). Short landscape dock label/input/counter one line (hint stays `aria-describedby`).

**Judging reveal (judge).** Order is exactly `round.reveal`, never re-sorted; no owner info on screen.

```
Round 4                 [host][seat]
You are judging
Round 4 First to 6 You 2 of 6 [Talk]
Judge: Maya / Green: Sticky
5 cards in. Pick your favorite.
  [ Pizza ]            compact row, 44 px radio
  [ The DMV ]          selected: outline + lift
  [ ask anyone ] “…”   pitch quote beside card
  [ Tax Day ] / [ My first car ] / [ The Moon ]
  [ Pick "The DMV" as the winner ]
the table follows, under the plays
```

**Waiting states.**

```
Submitted (non-judge)             Judge waiting (SUBMITTING)
bar: Round 4, Maya judging        bar: Round 4, You judging
standings band                    standings band
You played: “Pizza” with a pitch. Judge: Maya / Green: Sticky
The judge sees plays in shuffled order, no names.
Green: Sticky
```

No round screen counts/lists who has played: seats carry it (Played, Judge badge). Waiting screens show band first; Board band alone; Over band + result scene standings/rounds.

**Writing form.**

```
Write your cards [Saved][host][seat]
Still to go: 10 red
First to 6         You 0 of 6 [Talk]   band; empty round before round 1
[ How a round works ]                  primer above list
Red: a noun you write, e.g. "The DMV".
Green: an adjective or phrase from the pack.
1 [ My first car ] x                   sr number; "Red card 1"
2 [ The DMV ] x                        counter on focus or >=70/80
... [ Add a card ]  Need ideas? [Show examples]
--- confirm region (sticky) ---
All cards written. Saving doesn't finish writing: tap Finish writing.
[ Finish writing ] (disabled until 0 to go)   full draft
```


**Round result frame on the table.** Between rounds, felt draws: tilted gold-framed winning card with hard shadow, paired green card, `<owner> played this` caption, seven coloured sparkles (static under reduced motion), winner seat's gold-lifted tile, `+1` bubble, judge's `judged` bubble until next newer view or 3 s expiry. Felt is `aria-hidden`; toast is the single accessible copy; no new live region.

**Round result toast.** Fixed bottom over next screen, above confirm bar; green line scrolls clear (7.1a); wrapper `pointer-events-none`, only panel takes taps (7.1).

```
... next round screen, uncovered at top ...
--- fixed layer starts here ---
Round 4: "Sticky"
Winner: Ana  with  "The DMV"
> More from this round                native <details>, closed
[ Dismiss ]
Confirm bar (unchanged, not covered)  44 px + safe area
```

Opening disclosure shows "Also played" and "Sat out" in capped scrolling body. Over has no toast/inline panel: `ResultScene` and Over's main share one centred `max-w-xl` column (no `.tbl` box).

- FINISHED column: winner line, tile-backed 2-1-3 podium, `Winning card · round n` panel (inline mini green→red cards + owner; no full-size `Card`), standings panel (proportional bars, `{n} rounds played`), then Over sections. ENDED: ended note replaces winner line, no winning-card panel; podium/standings stay.
- Over keeps header bar, Finished/Ended copy, History and My seat links (44 px), 44 px Home icon link to `/` beside History, People's Choice and `[data-podium]` awards.

```
Final results      [host][seat]
Finished
Winner: Kit                           (ENDED: ended note)
  #2 (34) Sam [5]  #1 (40) Kit [6]
  #3 (34) Lee [4]
Winning card · round 4                FINISHED only
  [Sticky] -> [A melted popsicle]
  Winning card by Kit                 [data-winner-owner]
#1 Kit [===========] Score 6 (you)
#2 Sam [========   ] Score 5
#3 Lee [=======    ] Score 4
4 rounds played
History / My seat / People's Choice / Podium awards; 44 px targets
```

**Host console.**

```
Host - Room KQBD (works 72 h)   [Share]
Invite link (never expires)     [Copy]
Players (5): Ana (you)
  Sam [Reissue link] [Remove]
  Lee [Reissue link] [Remove]
Round: waiting on Kit, Jo
  [Reveal what's in] [Pass judging]
Settings (lobby): Target [6]  Filter [on]
Variants: Pitch Write-in Redraw Vote
Spectators: [on]  may vote [on]
[End game]        [Delete game...]
```

### 7.4 Interaction details

- **Pick-then-confirm (C1).** Select local; Confirm = one command with frozen `expectedVersion`. After `ok:true` focus heading: `turn = submitted`, or `judge_wait` for last submitter (closes round in same command, LLD 1 8.2 slot 4). While sending bar shows "Sending", slot locks; no fake "submitted".
- **Judge reveal and E10.** Maps `round.reveal` in array order (`submissionId`); never sort/shuffle/random (`sort`/`Math.random` banned in reveal screens/`ui/RevealList.tsx`). 44 px rows: radio `JudgeReveal`, static `JudgingWait`; own play inline "Yours". Pitch on + non-null: 144 px card + `<q><em>` quote (wraps long words, below when narrow), `aria-describedby`; else full-row card, no quote/id. Radio name = card text + Yours. View order survives refresh/reconnect/commands. Staggered entrance off under reduced motion.
- **Anonymity-preserving UI (WC5).** No owner for pending cards to anyone. Non-judge's own reveal card tagged "Yours" from `you.yourSubmission.cardId` outside `table/`; pending table cards have no own marker (identical backs; `yourSubmission` forbidden under `table/`). Who has played is seat list in `joinOrder`, never aligned with cards.
  - Owners only from resolved `rounds/{n}`.
  - Card text/ids never in title, neutral container `aria-label`, URLs, logs or notifications; an action control may name the card it acts on (Remove card, bookmark Save/Saved). If `reveal` shrinks or `submittedBy` loses a name, toast "A card was withdrawn"; leave/removal notice names leaver and says card withdrawn, never naming card.
- **What the host sees.** Seated player's board plus console; console lists `players[]` and `waitingOn`, never owners/hands. `removeCard` only for table-visible cards (green card, `reveal` cards, plays/green card in resolved docs; LLD 2 oq 4), never hands/pools/drafts; History offers same control on live resolved play in LOBBY/WRITING/PLAYING, none on redacted. `NOT_PLAYABLE/below_minimum` explains too few remain, points to "End game". Console lobby settings: target, filter, Pitch; after lobby only frozen target.
- **Host controls.** `Reveal what's in` (console only; no judge reveal). `Pass judging` (confirm: "The next player judges using the same cards. If they played a card, it returns to their hand."; shown whenever a round is open, including host-judge). `Remove player` (confirm).
  - `Reissue link` (confirm: "The old link stops working. You'll get the new link to send. You'll be able to see it, so only do this for someone who asked."; sheet shows new link + Copy, "Copied"/"Couldn't copy", announced once, visible on failure; failed reissue "Couldn't confirm. Reissue again.", no replay).
  - `End game` (confirm). `Delete game` (type room code; copy: "Permanently removes the game and its history for everyone. Backups may keep it for up to 14 days."; one `deleteGame`, `NOT_FOUND` = success, "Deleting the game..." until gone). Nudge and round-wait duration deferred to #139.
- **Spectators-off copy.** "Spectators: off. People can't watch live, but finished rounds stay readable to anyone who has the game link." Resolved rounds stay readable to anyone with game id. The copy is not built (M8).
- **Settings in LOBBY.** `updateSettings.patch` sends complete `variants` (sending `spectators` is not built, M8); pack chosen only at create, frozen at start. Host lobby: static `[data-pack-chip]` after Pitch switch; seated lobby/Board read-only chip row; console "Content pack: …". Filter on sends `{profanity: "on", pack: "family"}` one patch; Pitch switch sends `{variants: {...current, pitch}}` only. After lobby only `profanity` editable (`targetFrozen`; `WRONG_PHASE` uses §9.4 copy); Board shows no chips/pack line.
- **Create game.** Host name + optional target/filter/pack; one idempotency key; success goes to `/g/{gameId}` and opens share sheet (room code, link, `navigator.share` if available). `createGame` always sends `settings.pack` (`family` default); host seat is normal `player` (`you.turn = lobby`).
- **Removed, left, late joiner, spectator** follow `DepartedView` and §§3.2, 7.2; host who left seat in LOBBY keeps lobby/host controls without seat, "You" marker or Me link; after lobby sees Board + console, no "sit down" button (conflict 9). A host `takeSeat` command would change that.

**Pack picker.** Create form only: named `radiogroup` "Content pack", native radios 44 px rows; Family default, Adult only while filter off. Filter on with Adult selected resets to Family, disables Adult, shows "The adult pack needs the profanity filter off."; reason + help line "The pack supplies the green cards; you write the red ones. The pack is fixed when the game starts." are `aria-describedby`.

- Wire `createGame.settings.pack` → `view.settings.pack`, sent at create, frozen at play. Chip labels/console line are typed copy keys (`i18n/lazyCopy.ts`, §10.1).
- Filter gates offer/dealt pack, not cards; server does not reject `adult` + `profanity: "on"`. Writing red-only, no green tab/field, muted examples red-only; a green write target (a game created without a card pack) is unsupported, host ends it.

### 7.5 Host console

`/g/:id/host` is lazy (`screens/HostConsole.tsx`). Renders for host session (`session.kind === "host"`) or seated host (`view.audience === "player" && view.you.isHost`); others redirect to `/g/:id`. Lobby and shared `GameStatus` header link it for hosts, including unseated after lobby.

**Back link.** Header stacks real wouter `Link` to `/g/:id` reading "Back to the game" (`me.back`, same key as Me/History) under `<h1>`; ghost Share button top-right. First tab stop after heading, 44 px target; a link, not `history.back()`, so reload/bookmarked URL works. Loading skeleton/redirect states keep no link.

- **Players.** `players[]` in join order, never hands. Each row stacks name-and-badges (name wraps, no truncation) above side-by-side "Reissue link"/"Remove" with accessible names "Reissue link for {name}"/"Remove {name}". Reissue confirms then shows returned URL in copy sheet, never old secret; Remove confirms via command client `host` slot (same spinner/`NOT_FOUND` as lobby: "That player is no longer in the game.").

  Reissue is one-shot (`commands/host.ts`), own in-flight state, no retry; unknown outcome "Couldn't confirm. Reissue again.", `NOT_FOUND` uses player copy. Buttons/links ≥44x44 px; 360 px/wide/emoji names unproven (no open issue tracks it).
- **Round.** Green card and `round.reveal` cards, remove control each; never hands/pools/drafts. `waitingOn` names from view. "Reveal what's in" only while submissions open (`round.reveal === null`), sends `closeSubmissions` with tap-time `expectedVersion`, disabled when nothing played; `NOT_PLAYABLE/no_submissions` copy. Only early reveal (host-judge uses it here). "Pass judging" confirms, sends one `passJudging`; next judge sees remaining `reveal` in same order; host-judge keeps same control.
- **Settings.** LOBBY only: target and profanity filter send `updateSettings` exactly as lobby; pack shows as one "Content pack: …" line from lazy copy, filter on resets it to Family same patch. Pitch switch of 7.4 also here; no write-in/redraw/vote/spectator toggles. After lobby target frozen, no settings remain. Playability line calls both figures supply ("62 red cards in play", "48 green cards from the pack"), never "written".
- **End and delete.** End game confirms, sends `endGame`. Delete requires typing canonical room code (case-insensitive, trimmed); button disabled until match. `commands/host.ts` mints one key, retries transport failures, maps repeat `NOT_FOUND` to success (API15); screen keeps "Deleting the game..." until `gone`; definitive rejection shown, no second key.
- **Reissue.** `commands/host.ts` sends `reissueRejoinLink` exactly once (rotates secret, unknown outcome not replayed); thrown transport error "Couldn't confirm. Reissue again."; `NOT_FOUND` uses player copy, not card copy.
- **Cleanup.** `GameSession` runs `session/cleanup.ts` once after `departed`/`gone` or revoked seat (`needsLink`/`revoked`) disposes session. Leave/removal/Gone clears four `dc.*` key families, seat secret, remembered-game entry, guarded sign-out of named game app, then Firestore cache.
  - Revoked seat clears key families then reads stored seat: absent/equal to this tab's secret = full cleanup; different secret means another tab stored reissue, so forget only this tab's old secret (`forgetSecret`), skipping remembered-game delete, named-app sign-out and cache clear. Terminal Gone/Departed renders no lingering share/save-link sheet. Host sign-out unowned.

## 8. Notifications, install onboarding, service worker

**Not built (M7).** Sections 8.1 and 8.2, and the push parts of 8.3. The precaching worker (8.3), the update flow (8.4) and the version gates (8.5) are built. The only turn cue built is the screen itself and the polite live-region line (9.2): no in-page banner, title, favicon dot or app badge.

### 8.1 Permission status machine (LLD 6 section 6)

```ts
type NotifStatus = "unsupported" | "ios_needs_install" | "permission_default" | "permission_denied" | "registration_failed" | "registered";
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
const pushCapable = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
function status(): NotifStatus {
  if (isIos && !standalone) return "ios_needs_install";
  if (!pushCapable) return "unsupported";                    // includes iOS < 16.4
  if (Notification.permission === "denied") return "permission_denied";
  if (Notification.permission === "default") return "permission_default";
  return lastRegisterFailed ? "registration_failed" : "registered";
}
```

- **When to ask.** Never on load or non-gesture. In-app card ("Get a ping when it's your turn, including when it's time to write your cards", Turn on / Not now) precedes the browser prompt: after join/create on Lobby or Writing; once more on first `submitted`/`ready`; on Writing for undecided late joiners. "Not now" suppresses 14 days (`dc/meta`); header bell always available.
- **Registration.** On `granted`, `getToken(messaging, { vapidKey: VITE_FCM_VAPID_KEY, serviceWorkerRegistration })` (our `/sw.js`), then `registerPush({v, gameId, fcmToken, deviceId})` **only** if token differs from last registered hash or 7 days since last registration (`push_uid`: 20/hour, LLD 6 section 2.3). Once per game/seat; `messaging` initialized once on default app (token per browser, call per seat), under `navigator.locks`. Registration is per `(uid, gameId)` (LLD 6), so many games mean one each; `push_uid` is per uid, which avoids collisions between them.
- **Off.** Turning off calls `unregisterPush` per game and sets `notif.off.{gameId}`; `denied` on open also calls `unregisterPush`. Reissue/removal needs nothing client-side (LLD 6 2.4).
- **iOS flow (16.4+).** 4-step sheet from chip when `ios_needs_install`: (1) **Copy your personal link** (Safari storage is separate, so install starts with no session), (2) Share, Add to Home Screen, (3) open from Home Screen, **paste the link** on Home ("Paste a link"), (4) tap "Turn on notifications". Before step 1 rechecks `status`; below iOS 16.4 says push unavailable and game still shows "your turn" on open. Safari seeding installed start URL is unverified (conflict 4).
- **Android and desktop.** Capture `beforeinstallprompt` into `uiStore`; "Install app" calls `prompt()`. Installing is optional for push.

### 8.2 Fallbacks and the "not reaching you" signal (C4)

| Status | UI |
|---|---|
| `registered` | Bell chip filled |
| `permission_default`, `permission_denied`, `unsupported`, `ios_needs_install`, `registration_failed` | Persistent, dismissible-per-session banner on Lobby, Writing and Hand with the specific fix (per-platform re-enable text for `denied`) |
| any | **Your-turn indicators that need no push (C4):** in-page banner on open and every transition into a waited-on state when `view.waitingOn` includes `you.playerId` ("It's your turn: pick a red card" / "Time to judge" / "Time to write your cards" / "The game is back on. It's your turn" after a resume) |

**any**

- phase-independent, covering WRITING (turn `write`, unfinished), SUBMITTING, JUDGING and resume-after-pause
- document title `(1) Your turn - Deep Cuts` (generic, no card content) and favicon dot
- `navigator.setAppBadge(1)` when waited on and visible, cleared when acted on
- `aria-live="polite"` announcement

- **Phase coverage (U1).** LLD 2 4.4 maps unfinished WRITING writers to `you.turn = write` and resumed games to the underlying turn (no new `YouTurn`); banner/title/badge key on `waitingOn` alone. Pushes follow LLD 6 triggers (writing started, new round, all submitted, new judge, resume, result, game over, host-ended `game_ended`; result/game-end also reach late joiners writing, K-D); screen copy generic, no card text/names. Client renders no notification copy: worker shows server `title`/`body` (LLD 6 `COPY`, "The host ended the game." for `game_ended`); unknown `v` gets generic fallback.
- **Badge from the worker.** On a displayed push, worker records `{gameId, kind, at, seen:false}` and calls `setAppBadge(unseenGames)`; page marks receipts `seen` once a **server-confirmed** view applies and clears the badge when none remain.
- **"Not reaching you" heuristic** (LLD 6 section 6; LLD 7 conflict 3): at the **first server snapshot of a page load**, if `waitingOn` includes me, `registry.lastWaitingOnMe` was false, `lastSeenAt` is set and **no** receipt for this game has `at > lastSeenAt`, count one missed notice; two consecutive misses show "Turn alerts don't seem to be reaching this device" with a button running `unregisterPush`, `deleteToken`, `getToken`, `registerPush`. Live transitions never count; hint only.

### 8.3 Service worker (`src/sw/sw.ts`, `injectManifest`)

**Not built (M7).** The `push` and `notificationclick` listeners, and the `onPush`, Collapse and `onClick` bullets.

```ts
// vite.config.ts (excerpt)
VitePWA({ strategies: "injectManifest", srcDir: "src/sw", filename: "sw.ts", registerType: "prompt", injectRegister: false,
  manifest: { id: "/", name: "Deep Cuts", short_name: "Deep Cuts", start_url: "/", scope: "/", display: "standalone",
              launch_handler: { client_mode: "navigate-existing" }, icons: [/* 192, 512, maskable */] },
  injectManifest: { globPatterns: ["**/*.{js,css,html,svg,png,woff2}"], maximumFileSizeToCacheInBytes: 1_500_000 } })

// sw.ts
precacheAndRoute(self.__WB_MANIFEST); cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/__\//] }));   // Hosting's /__/auth/* must reach the network
self.addEventListener("push", (e) => e.waitUntil(onPush(e)));
self.addEventListener("notificationclick", (e) => e.waitUntil(onClick(e)));
self.addEventListener("message", (e) => { if (e.data?.type === "SKIP_WAITING") self.skipWaiting(); });
```

Plain precache with native Cache Storage (no Workbox runtime). Navigation fallback denies `^/__/` and matches `/index.html` (cached shell wins); `SKIP_WAITING` activates waiting worker.

- Rejected navigation fetch falls back to shell, else static 503 HTML ("You're offline", `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`). Non-navigation same-origin GET miss goes to network; rejected fetch resolves to empty `503 Service Unavailable`. Precache-only, no runtime Firebase caching (`includeManifestIcons: false` + `Set` avoids duplicate `cache.addAll` rejection; `ignoreVary` handles `vite preview` `Vary: Origin`).

- **Strategy.** Precache shell only; no runtime Firebase caching (Firestore own transport; callables POSTs; auth/App Check stay live); no `firebase/messaging` in worker.
- **`onPush`.** Parse `event.data.json()`; use `payload.data ?? payload` (conflict 2). If `v !== "1"` show generic fallback and `url = "/"` (LLD 6 2.1). Always `showNotification(title, { body, tag: data.tag /* g-{gameId} */, renotify: true, data: { url, gameId, kind }, icon, badge })`; **never skip** (iOS revokes permission otherwise). If visible focused window for same game exists, pass `silent: true`, post `{type: "push", kind}`, close after 4 s. Write receipt, update badge in same `waitUntil`.
- **Collapse.** `tag = g-{gameId}` with `renotify` replaces an older notice and still alerts; server `Topic` header handles undelivered messages (LLD 6 3.4). Client-side, only honor `tag`.
- **`onClick`.** Close; `clients.matchAll({ type: "window", includeUncontrolled: true })`; existing client: `focus()` + `postMessage({ type: "navigate", url })` (router navigates in place); else `clients.openWindow(new URL(data.url, self.location.origin).href)`. URL is relative `/g/{gameId}`, no fragment (LLD 6 NT1).

### 8.4 Update flow

Hand-rolled in `sw/register.ts` and `app/version.ts` (no `virtual:pwa-register`, keeping `workbox-window` out of entry). Waiting worker raises "Update available - Reload" (`UpdateBanner`), vertical padding 2 px in short landscape so one-line note doesn't push 360 px table out of 390 px viewport; Reload posts `SKIP_WAITING`, reloads once on `controllerchange`. Soft `sv` gate calls `registration.update()`, dismissed per version; `update()` also on visible `visibilitychange`, max hourly.

- Both in-flow banners carry `[data-update-banner]`; update prompt precedes soft warning. On first install (`navigator.serviceWorker.ready`), "Ready to work offline" (`[data-offline-note]`) is a fixed top-centre `pointer-events-none` overlay toast outside flow using existing toast classes/tokens (no new token), `role="status"`, auto-clear 8 s; in-flow banners precede it.
- Drafts/selections persisted. Hosting serves `/sw.js`, `index.html`, manifest `no-cache` (LLD 0 4).

### 8.5 Version gates (LLD 5 section 2.6)

| Signal | UI |
|---|---|
| `HttpsError` `failed-precondition` with `details.reason === "CLIENT_OUTDATED"` | Full-screen "Update required", stops all calls, runs `registration.update()` and `updateSW(true)`; if still outdated after reload, unregister workers, clear `caches`, reload. Raised by every callable, including host `hostProfile`, `listGamesByHost`, `createGame` |
| `ViewDoc.schema > VIEW_SCHEMA` (read from raw envelope before any parse, section 4.1) | Same screen |
| Response `sv > CONTRACT_V` | Non-blocking "New version available" banner and `registration.update()` |
| Unknown enum value (accepted by loose schema) or other loose parse failure | "Update needed" banner on affected screen, last good view kept |

**Outdated recovery.** Reload runs `reloadForOutdated` (asks registration update, sets short-lived `dc.outdatedReloadAt`, reloads). If same block recurs within 60 s, `recoverOutdated` on mount unregisters all registrations, deletes origin caches, consumes marker, reloads once more; a third load shows block instead of looping. `app/outdatedRecovery.test.tsx` covers both paths. Real browser teardown is not e2e-observed (needs raised `MIN_V` build); manual script owns that and blocked screen.

## 9. UX and design system basics

### 9.1 Tokens (Tailwind 4 `@theme`, `styles/index.css`)

| Token | Value | Notes |
|---|---|---|
| Spacing | 4 px base (`--spacing: 0.25rem`); screen gutter 16 px; card gap 12 px | |
| Type scale | 14 / 16 / 18 / 20 / 24 / 32 px; body 16 px; card text 18 px (`text-lg`), line-height 1.35; 22 px for the green card | Below 14 px only: HUD 11 px mono labels/13 px emphasized values; felt centre label 24 px room code/10 px uppercase, decorative `aria-hidden` (7.1a). 200% zoom must not clip |
| Red card | fill `#B3261E`, text `#FFFFFF`, contrast about 6.5:1 | Noun card; flat top with rounded corners, "RED" chip |
| Green card | fill `#1B6B3A`, text `#FFFFFF`, contrast about 6.5:1 | Adjective card; arch top (26 px top corners, 12 px bottom), "GREEN" chip; `Card` keeps this shape; round screens use one-line "Green: {text}"; felt mini card density radii + 3 px `--color-card-edge` frame; over compact mini green inline on same tokens (7.1a) |
| Surface/text (light) | bg `#FAFAF7`, text `#1A1A1A` (about 16:1), muted `#5C5C57` (about 6:1) | |
| Surface/text (dark) | bg `#121212`, text `#F2F2EE` (about 16:1), muted `#B4B4AE` | Cards keep the same fills in dark mode |
| Seat surface | `--color-seat` `#FFFFFF` light / `#1E1E1E` dark | Text ≥4.5:1; avatar backgrounds ≥3:1 |
| Felt | `--color-felt` `#2F6B4A` / `#235238`, edge `--color-felt-edge` `#143626` / `#0B2016`, stripe `--color-felt-stripe` `#357552` / `#2A5C40`, rim `--color-felt-rim` `#8A5A2B` / `#5C3D1E`, outline `--color-felt-outline` `#3B2712` / `#000000` (light / dark) | Decorative, `aria-hidden`, no text |
| Card edge | `--color-card-edge` `#1A1A1A` light / `#050505` dark | Felt green card 3 px inset frame + 400 ms green-flip edge; start screens 3 px ink borders, hard shadows (`shadow-[0_3px_0_var(--color-card-edge)]`), gold current-tab text; dark pixel edge = `--pix`, distinct from card green/felt; red cards unchanged |
| Focus ring | 3 px, `#2457D6` light / `#8AB4FF` dark, offset 2 px | at least 3:1 against adjacent colors |
| Avatar ring (both densities) | viewer `--color-ring-v` `#000000` light / `#FFFFFF` dark; judge `--color-ring-j` `#110033` / `#FFCC66` | 2 px border on animated avatar (`[data-avatar]`), 40/32 px sizes, moves with sprite, no geometry |
| Viewer plate | `--color-seat-you` `#F5C26B` light gold / `#8A5514` dark deep amber; text `--color-fg` | Full seat plate and compact rows use scheme-aware tint with `text-fg`; `fg` on `seat-you` 4.5:1 both schemes (10.62/5.52); non-viewers keep `--color-seat` with muted score |
| Played marker | `--color-ring-v` on `[data-outline]`; visible ✓ in caption/glyph (`--color-fg` on seat) | Reuses viewer ring on its own tile layer plus visible ✓; no green/played-only ring token. `ring-v` 3:1 on seat/tile/felt/stripe; paused 50% composite over seat 3:1 (3.95/5.15 light/dark) |
| Standings HUD band | background `--color-tile` `#F5F1E6` light / `#1B1B18` dark; text `--color-fg`, labels `--color-muted`, own score `--color-hud-score` `#1B6B3A` light / `#8FD3A7` dark | Tinted `[data-standings]`; text, labels and score accent 4.5:1 on tile both schemes; scheme-aware score token keeps dark accent lighter |
| Pause banner | background `--color-tile`, border `--color-muted`, text `--color-fg`, decorative pause glyph `--color-danger` | Tinted `[data-pause-banner]` on Paused, Write, Ready, Board; text 4.5:1 on `tile`, glyph 3:1 both schemes; no new token |
| Settings chips | background `--color-tile`, text `--color-fg` | Static `[data-chips]` spans on seated Lobby and lobby spectator Board, and host Lobby `[data-pack-chip]`; `fg` on `tile` 4.5:1 both schemes; no new token/CSS |
| Result gold | `--color-result-gold` `#F5C26B` light / `#F0C060` dark | Felt result card frame, winner highlight and sparkles, and start screens gold current Games tab with `--color-card-edge` text (4.5:1) |
| Sparkle blue | `--color-sparkle-blue` `#2C6E8F` both schemes | Decorative 6 px sparkle pixels on `aria-hidden` motion layer or static result DOM, like felt exempt from 1.4.11; other sparkles reuse `card-red`, `card-green`, `--color-result-gold` |
| Podium medals | `--color-podium-gold` `#8A6200` light / `#F0C060` dark, `--color-podium-silver` `#59636E` / `#C3C9D1`, `--color-podium-bronze` `#8F4B1F` / `#D9925A`; step text `--color-bg` | Decorative 2-1-3 pixel podium steps (gold 90, silver 66, bronze 48 px, 3 px ink border), scheme-aware, no raw hex: `bg` text 4.5:1 on each medal, each medal 3:1 on `bg`/`tile`; `--color-result-gold` untouched |
| Offline-ready toast | surface `--color-bg`, text `--color-fg`, border `--color-muted`; `rounded-lg`, `p-3`, `shadow-lg` | Fixed top-centre `[data-offline-note]` (7.1, 8.4); existing toast utilities/tokens, no new CSS token; `fg` on `bg` 4.5:1 light/dark |
| Pixel start screens | ink `--color-card-edge`, hard shadow `0 3px 0 var(--color-card-edge)`, raised surfaces `--color-seat`, gold current tab `--color-result-gold` with `--color-card-edge` text, monospace uppercase labels at 14 px floor (list rows monospace bold), targets at least 44 px | Lazy-only `ui/pixel.tsx` primitives (`Screen`, `Title`, `Section`, `Field`, `Select`, `Button`, `LinkButton`, `ErrorText`, `Note`, `Panel`, `ListRow`, `ListLink`, `BackLink`, `GamesSwitch`) imported only by lazy `Home`/`PastGames`/`HostHome` |

**Felt**

- one `[data-felt-surface]` rule paints 6 px diagonal stripes (`repeating-linear-gradient` `background-image`), box-shadow rim/outline and fixed `rgba(0,0,0,.22)` shadow
- CSS only
- undimmed wrapper for green card, pool shapes and centre label (7.1a)
- dark edge is 1.10:1 vs `bg`, owner may want stronger (no open issue)

**Avatar ring (both densities)**

- ordinary uses `--color-tile-frame`. ≥3:1 vs `felt`/`felt-stripe`/`tile`/`seat`: viewer 3.32/3.82/18.61/21.00 light, 8.99/7.77/17.26/16.67 dark
- judge 3.10/3.56/17.36/19.60 light, 6.03/5.21/11.57/11.18 dark

**Result gold**

- scheme-aware because dark viewer gold `#8A5514` is 1.45:1 on dark felt. 3:1 vs `felt`/`felt-stripe` both schemes (3.86/3.36 light, 5.32/4.59 dark)
- avatar matte stays `--color-tile`

**Pixel start screens**

- `Panel` separates `ListRow` siblings with 2 px `card-edge` divider
- `ui/kit.tsx` untouched
- invite uses kit default via `JoinForm`
- no new token/raw hex
- rare "Switch to this link?" uses kit wrapper

- **Color is never the only signal.** Red/green cards differ by shape, `RED`/`GREEN` chip text and an icon; writing primer mini chips carry visible `GREEN`/`RED` at 14 px plus green arch/red shape on existing tokens. A unit test checks WCAG contrast for every token-table pair (fail below 4.5:1 text, 3:1 UI); Playwright axe covers the rest.
- **Dark mode.** `prefers-color-scheme` default; `data-theme="light|dark"` on `<html>` overrides (`dc.theme`); `color-scheme` and two `theme-color` metas follow.
- **Card component.** `<Card kind="red|green" interactive selected disabled you>`: red flat-topped rounded card or green arch; `RED`/`GREEN` chip is the only kind marker (no glyph); min height 88 px; text wraps with `overflow-wrap: anywhere` alone, never truncates (80 code points fits); Hand Play/JudgeReveal Pick labels wrap. Green top radius bounded `rounded-t-[26px]` (12 px bottom), not `rounded-t-full`; `data-shape="pill"` DOM hook.
  - Selected: 3 px outline + lift, no tick, `aria-checked="true"` on radio; `you` adds "Yours". `interactive` is `<button role="radio" aria-checked>`; result/podium and non-judge `JudgingWait` cards are static with no radio role/mark.
  - `compact` (JudgeReveal/JudgingWait rows): text beside Yours on first line instead of `RED`, 18 px (`text-lg` on card), tight leading, 4 px vertical padding, 44 px floor `min-h-11`, same wrap no clamp; text `min-w-0`, Yours `shrink-0 whitespace-nowrap`; quotes outside `Card` (`[data-pitch]` on `<q>`, `overflow-wrap: anywhere`), card 144 px only with a quote sharing the row else fills it.
  - Hand uses `compact`, 144 px wide, wrapping rows, no sideways scroll (7.1a Hand). Text span `data-card-text`. Props plain strings, `submissionId` DOM key only (never owner), `describedBy` for `aria-describedby`.
  - Fills are tokens in `styles/index.css`. Over compact `Winning card · round n` draws inline mini cards on `bg-card-green`/`bg-card-red`/`text-card-*-text` with `[hyphens:auto] [overflow-wrap:anywhere]`, not full-width `Card` (7.1a Scene over). Pixels at 320 px, 200% zoom and light theme unproven.
- **Motion.** UI transitions 120-200 ms; table motion uses 7.1a scale/caps (green flip 400 ms, reveal flips 300 ms, winner lift 500 ms, plan cap 1.8 s). Tailwind `animate-*`/`transition-*` only via `motion-safe:`; under `prefers-reduced-motion` transitions/staggers removed and state never relies on animation. Scripted table motion is WAAPI from `motion/stage.ts`, ending with final state present; `useReducedMotion` finishes the plan.
  - **Avatar motion is the one CSS keyframe path:** avatar loops/`avatar-shot` are tile classes; `avatar-toss` is added/removed by scripted `poolArrive` (`--avatar-toss-delay`/`--avatar-toss-duration`); `useReducedMotion` suppresses avatar classes/one-shots/toss, with `@media (prefers-reduced-motion: reduce)` backstop.
  - `styles/motion.test.ts` covers Tailwind motion utilities only; `styles/tokens.test.ts` pins contrast pairs and scheme-aware values with planted controls; token, felt-surface and rendered-fill guards cover `rgb(47, 107, 74)` light / `rgb(35, 82, 56)` dark.
- **Theme control.** Three-state System / Light / Dark control on Me writes `dc.theme`, sets/removes `data-theme` on `<html>`, keeps both `theme-color` metas in step; CSS owns `color-scheme`.
- **Touch and layout.** Minimum target 44x44 CSS px, 8 px between targets; primary actions in a bottom bar padded `max(env(safe-area-inset-bottom), 12px)`; `viewport-fit=cover`; `h-dvh` shells; no hover-only affordances; content max width 640 px centered on desktop. Thumb zone holds Confirm, Pick, Reveal, Finish; destructive host actions stay behind confirm sheets.

### 9.2 Accessibility requirements

- **Focus on screen change.** An own screen change (confirm, pick, finish) moves focus to the new `<h1 tabindex="-1" data-heading-for="{screen}">`: on table screens `SceneHeading` in header banner landmark (one h1, found via `h1[data-heading-for]`, not inside `main`); scene-less screens render it in place.
  - `GameState.cause` separates own results from remote snapshots; `GameBody` moves focus only on own changes, never first mount (`game/focus.ts`). Remote changes never move focus; polite region announces them ("It's your turn" plus screen line). Dialogs use `<dialog>` with native focus trap and return focus to trigger.
- **Live regions.** One polite region per active surface.
  - `LiveRegion` (`aria-live="polite"`, `role="status"`) mounts once per `Game` route shell and `MeLive`, and once in an open `Dialog`. Host console has no route-shell region; dialog copy controls own theirs.
  - Shell/dialog owns state via `useAnnouncer`/`AnnounceContext`; `GameBody`/`CopyButton` use `useAnnounce` (no-op outside provider). `announce` writes to the top active sink, so dialog-open announcements stay in the dialog region; opening a dialog clears the route region (`ClearContext`). Clears/writes next tick so repeats still change DOM; silent snapshots clear the game route region.
  - `UpdateBanner` (shell-level above route table) carries update/soft/offline status with `role="status"` (never `alert`); offline-ready `[data-offline-note]` is fixed `pointer-events-none`, auto-clears 8 s without focus/taps. `App` mounts it lazily from `Sheets` behind null `Suspense`, separate from route `LiveRegion`.
  - Announces once: remote waited-on transition ("It's your turn" plus screen line), new `resolved` ("Round N is in."), each player leaving the open round (leave line first), each new remote table-talk line, in 7.1a order. Own actions/first view never announce; blocking errors `role="alert"`. `game/announce.ts` pure copy; `game/announce.test.ts`, `screens/Game.test.tsx`, `focus.test.tsx` cover it.
  - Not live: `Toast` keeps its own region except `announced` (leave notice already in route region). Result toast is `role="region"` "Round result" (one announcement for remote `resolved`; new `resolved` replaces/closes disclosure; native 44 px Dismiss `<button>`, no global Escape, appearance/3 s auto-dismiss never move focus; hover/focus-within/open disclosure pause, 7.1).
  - Standings band never live/status/alert/log: accessible copy `sr-only` `<p data-standings-strip>`, visible `[data-standings-hud]` `aria-hidden="true"`. Over `ResultScene` adds no live region: remote FINISHED/ENDED still makes one route announcement, podium `aria-hidden`, ranked `<ol>` the accessible list.
  - Table layer permits exactly two status lines: save chip (`role="status"`, `data-save`) and header talk picker `[data-talk-picker]` (`SlotStatus` `role="status"` Sending/Retrying/offline in flight, error `role="alert"`, open `Dialog` region active).
  - Pause banner never live; glyph decorative (`aria-hidden="true"`, `focusable="false"`). `ConnectionChip` renders only when not live.
  - **Copy controls.** Five controls use one `CopyButton`: stable `aria-label` (base label), three stacked labels in one grid cell so width cannot change. Visible label flips to "Copied" ~2 s on success, "Couldn't copy" on failure until next attempt, staying enabled. Result announced once through active region ("Copied", or neutral "Try again."); personal link stays hidden; room code, invite link and host's new link stay visible/selectable. Risk (WCAG 2.5.3 Label in Name): visible text not in stable name; live region carries result, axe doesn't check 2.5.3, manual script human-checks.
- **Table scenes.** 7.1a owns keyboard/reading order, live-region copy and motion-never-moves-focus; rules above apply unchanged. Remote screen changes never call `focusScreenHeading`; if change replaces focused node, focus drops to body (X3 asserts).
  - Header icon links "My seat" and "Host console" (`aria-label`, aria-hidden svg, 44 px targets) come first in Tab order before talk trigger; heading not a tab stop. Over's icon-only Home link sits beside History in Over main on FINISHED/ENDED, named "Home" from lazy `over.home` copy (`aria-label`, `aria-hidden` svg, 44 px target); no heading/live region.
  - Non-lobby live screens mount talk trigger and `Dialog` in scene header (`[data-scene-header]`) after standings band; open Dialog owns active region; command errors `role="alert"`.
- **Semantics.**
  - Hands/reveal lists are `radiogroup`s with roving tabindex (`ui/roving.ts`), arrows, Space/Enter select; hand bookmarks are separate native `aria-pressed` buttons in each card cell (not radio roles, their own Tab stops; axe allows them inside the radiogroup wrapper); confirm bars are real buttons named by full action text;
  - `Seats at the table` lists who played/waits/judges as text (compact plate sr-only + `title`), not icons alone; live region never announces progress; connection chip has text label. Lobby/Board LOBBY chips are static text spans on pinned `fg`/`tile`, never icon-only, no control/role/tab stop; seated names on `Seats at the table`, host-only `Players` roster keeps Remove.
  - Pack picker is one named `radiogroup` ("Content pack") of native radios, each 44 px `min-h-11` label row; profanity filter disables Adult with reason in group `aria-describedby` ("The adult pack needs the profanity filter off.") plus help line.
  - Writing rows keep names ("Red card 1", "Remove red card 1") in the red list, which explains the two card types in two muted lines.
- **Legibility.** User zoom never disabled; card text at least 18 px; contrast per 9.1; document `lang` is `en`.
- **Verification.** `axe` runs in Playwright on every inventory screen (11.3) and is the only proof of computed colours; component tests assert roles and names.

### 9.3 Internationalization stance

English only in v1, no hard-coded strings: copy in `i18n/en.ts` (`as const` keys with `{param}` placeholders), via `t("key", params)` (type-checked). Lazy-route-only copy lives in `i18n/lazyCopy.ts` inside those chunks, via `h(key, params)` and same `format()` (10.1):

- host screens (sign-in errors, pack line/names), Home/Past games landing (`app.name`, `home.games`, `home.host`, `past.title`, `host.listError`), History, Me including result toast, Over Home label, share/save sheets, talk picker, writing primer/explainer/empty note, theme/motion controls, shared modal `cancel`, remove-card strings, bookmark labels/errors and the seat leave warning; `share.share` ("Share invite"), `share.code` ("Room code") and `host.reissueRetry` are lazy-only via `h()`.

Counts: `plural(n, { one, other })` over `Intl.PluralRules`; numbers/dates `Intl`. Lint: `react/jsx-no-literals` plus `no-restricted-syntax` on JSX literal `aria-label`, `title`, `placeholder`, `alt`. Settings chip labels are typed `en.ts` keys (`settings.chipTarget`, `settings.filterOn`/`Off`, `settings.pitchOn`/`Off`, `settings.chipFamily`/`Adult`, `settings.packUnknown`); `settings.packLine` and create/console pack names lazy-only.

- Server-owned copy (notification title/body) is not translated. SW 503 "You're offline" page is the one literal exception (`sw.ts`, 8.3). New locales need a second catalog and `lang` switch.

### 9.4 Typed error copy (WC13)

`commands/errorCopy.ts` maps `ErrorCode` of `@dc/contracts` with per-`detail` entries typed from `DETAIL_BY_CODE` (missing copy is a compile error; a test iterates both tables). `errorCopy(reason, detail?, context?: "join" | "removeCard" | "removePlayer" | "reissue")` returns a message key; unknown reason gives the generic error, unknown detail the code's copy. Detail-only codes also have bare fallbacks (`CONTENT_REJECTED` "That text can't be used. Change it and try again.", `NOT_PLAYABLE` "That can't be done right now."); bare `NOT_FOUND` is pick/vote/remove-card copy.

The command client does recovery re-sync (`NOT_AUTHORIZED`/`WRONG_PHASE` without detail; `NOT_FOUND` from `pickWinner`, `castVote`, `removeCard`, `removePlayer`), seat `NOT_AUTHORIZED` (`seat_revoked` direct to `NeedsLink`, no probes) and `RATE_LIMITED` slot lock; the sending screen owns focus, navigation, selection and control visibility. Revoked-seat cleanup (WC15) is `GameSession`'s: records own name on applied views, then `markNeedsLink(gameId, "revoked")` runs 6.1 cleanup so NeedsLink still says "You were playing as X"; transient probe failure clears nothing.

| Code (detail) | User text | Recovery |
|---|---|---|
| `NOT_AUTHORIZED` | "You can't do that in this game." | Re-sync (no detail means an ordinary role rejection; revoked seats carry `seat_revoked`) |
| `NOT_AUTHORIZED` (`sitting_out`) | "You're sitting this round out. You'll be dealt in next round." | None |
| `NOT_AUTHORIZED` (`own_card`) | "You can't vote for your own card." | None |
| `NOT_AUTHORIZED` (`seat_revoked`) | "Your link was replaced. Ask the host for the new one." | `NeedsLink` directly, no probe; seat registry entry and cache cleared |
| `WRONG_PHASE` | "That isn't available right now. The game has moved on." | Re-sync view |
| `WRONG_PHASE` (`finished`) | "You've already finished writing." | None |
| `STALE` | "The round changed while you were choosing. Take another look." | Keep selection if still valid, re-render |
| `NOT_IN_HAND` | "That card isn't in your hand any more." | Clear the selection and its `dc.sel.*` key; nothing is resent |
| `ALREADY_SUBMITTED` | "You've already played a card this round." | Info; view shows it |
| `ALREADY_TALKED` | "You've already used your table talk this round." | None (one emote per round; trigger disables from `players[].talk` once the view reflects it) |
| `ROOM_FULL` | "This game is full." | Back to Home |
| `ROOM_FULL` (`join_cap`) | "This game can't take any more joins." | Back to Home |
| `NAME_TAKEN` | "Someone here already has that name. Try another." | Focus name field |
| `CONTENT_REJECTED` (`EMPTY`) | "Write something first." | Focus field |
| `CONTENT_REJECTED` (`TOO_LONG`) | "That's too long. Trim it down." | Focus field |
| `CONTENT_REJECTED` (`INVALID_CHARS`) | "That has characters we can't use." | Focus field |
| `CONTENT_REJECTED` (`PROFANITY`) | "This word isn't allowed in this game." | Flag the changed cards (6.3) |
| `PAUSED` | "The game is paused until more players join." (no "third player"; count is on the paused screens) | Show invite share |
| `RATE_LIMITED` | "Too many tries. Wait {seconds} seconds and try again." | Disable slot for `retryAfterMs` |
| `NOT_FOUND` (join) | "We couldn't find that game. Check the code, or ask for the invite link. It may also be full." | Edit code |
| `NOT_FOUND` (rejoin link) | "This link doesn't work any more. Ask the host for a new one." | `NeedsLink` |
| `NOT_FOUND` (`seat_replaced`) | "Your link was replaced. Ask the host for the latest one." | `NeedsLink` |
| `NOT_FOUND` (pick, vote, remove card) | "That card is no longer in the game." | Re-sync, clear selection |
| `NOT_FOUND` (remove player) | "That player is no longer in the game." | Re-sync |
| `NOT_FOUND` (reissue link) | "That player is no longer in the game." | None; reissue again for someone else |
| `NOT_PLAYABLE` (`players`) | "You need at least 3 players to start." | None |
| `NOT_PLAYABLE` (`minimums`, `below_minimum`) | "The game doesn't have enough cards for that." For `removeCard`: "Removing this would leave too few cards to keep playing. You can end the game instead." | None; host console highlights End game |
| `NOT_PLAYABLE` (`no_submissions`) | "Nobody has played yet, so there's nothing to reveal." | None |
| `NOT_PLAYABLE` (`incomplete`) | "Finish writing all your cards first." | Scroll to counters |
| `NOT_PLAYABLE` (`no_replacement`) | "There aren't enough cards left to do that." | None |
| `INVALID_ARGUMENT` | "That value isn't allowed. Check it and try again." | Inline |
| `VARIANT_UNAVAILABLE` | "That option is off in this game, or you've already used it." | Hide control |
| `VARIANT_UNAVAILABLE` (`vote_cap`) | "This game has reached its voting limit." | None |

Gates and failures:

- `CLIENT_OUTDATED` "Update required" (reload);
- `unauthenticated` "Please sign in again" (refresh once, then `NeedsLink` or sign-in);
- `invalid-argument` (shape) "Something went wrong in the app. Reload and try again" (client bug, no retry);
- `aborted`/`unavailable`/`deadline-exceeded` "Still trying..." then "Couldn't confirm. Tap to retry.";
- `internal` on a command "Couldn't confirm. Tap to retry." (outcome unknown);
- offline "Waiting for a connection. Not played yet." (screens pick among the three from slot state and `conn`);
- `resource-exhausted` "This game has reached its limit.";
- App Check probe failure "We couldn't verify this browser."

## 10. Performance and resilience

### 10.1 Budgets and splitting

| Budget | Limit (gzip) | Enforced by |
|---|---|---|
| Entry for `/g/:id` (HTML + CSS + JS needed for first paint) | 300 KB | `scripts/check-web-size.ts` in `verify` (LLD 0 section 8) |
| Any lazy chunk | 60 KB | same |
| Service worker | 40 KB | same |
| CSS | 20 KB | same |

Clean build: entry **299,893 B**, 107 B under the 300 KB cap (never raised), with `@dc/contracts` marked side-effect-free so the web entry tree-shakes server-only schemas; entry CSS 7,287 B, lazy over CSS 833 B, `sw.js` ~1.1 KB; every lazy chunk under 60 KB (largest `Sheets` 11,143 B).

- Figures use `check-web-size.ts`'s Bun zlib; clean builds vary a few hundred bytes across machines, so measure on the build machine. Any entry-code addition must pay for itself.
- Lazy `Me` carries the Me route wrapper and `ResultPanel`; lazy `Sheets` carries banners, primer/explainer/empty note, talk picker/bubbles, notices, screens, sheets, bookmark controls/state, `PasteLink` and result frame/scene; over CSS/layout/sparkles ride lazy `Sheets`/`resultLayout.ts`.

**How the entry is paid for** (in order):

- **Move lazy-only copy** from `en.ts` to `i18n/lazyCopy.ts`, read via `h()` (9.3); compression makes savings smaller than raw size.
- **Move code into an existing lazy chunk.** `Home` (`/`) owns its chunk (`JoinForm`/`SwitchSeat` stay in entry); lazy motion stage shows end state before load and retries a failed import on the next plan; `Me`, `GameSheets`, share/save `Sheets` are lazy; `TalkPicker` and Board waiting line ride lazy `Sheets`; `useHostUser` in `app/hostUser.ts`.
- **Ride an existing lazy chunk.** Result frame/scene and `resultLayout`/sparkles ride lazy `Sheets` (live result read/expiry in `TableScene` so `Pool` stays pure); helpers (`table/box.ts`, `PasteLink`, `CommandNotice`, version hook) stay outside entry-only modules.
- **Avoid a new dynamic entry for shared code.** Lazy `Pool.tsx` (300.9 KB) and `Over` (300,388 B) measured worse than inline because Vite de-merged `retryPolicy` (29.9 KB) and `jsx-runtime` (3.4 KB) into modulepreloaded chunks; measure a split first.
- **Take `Link` from `ui/kit`** in lazy screens, never `wouter` directly (+1.0 KB gzip split of a 100 KB shared chunk).

Sprites are drawn in code; no dependency added. Not proven: real-phone loading of lazy stage/`Sheets` (incl. `TalkPicker`, bookmarks and useSavedCards)/`lazyCopy`/host/History/Me chunks (incl. Me route wrapper), lost plan/primer/talk trigger/result toast/Paused Share invite/bookmark controls/seat leave warning opening their lazy chunks on cold/failed chunk (deck chunks: LLD 8 step 10.10; the rest: no open issue), and cross-machine entry-build noise.

`check-web-size.ts` takes KB as 1000 bytes, level-9 gzip via node `gzipSync` under Bun (Node `zlib`/CLI `gzip` read lower; quote the check). Entry = `index.html` + referenced scripts/modulepreloads/stylesheets; lazy chunk = any other `.js`; worker = `sw.js`; CSS per file; missing `dist/index.html` or referenced absent file fails. Two load-bearing web-only changes:

- **`re2js` is stubbed.** `vite.config.ts` aliases `re2js` to `apps/web/re2js-stub.js` whose `RE2JS.compile` throws; `@firebase/firestore` 4.20.0 imports it in `dist/common-*.esm.js` (bare imports in `index.esm.js`, `pipelines.esm.js`) only for pipeline expressions `like`/`regex_contains`/`regex_match` via `isPipeline`; no standalone use, no pipelines run. **Risk on Firebase upgrade:** use elsewhere throws at runtime, not build; re-check import sites each upgrade. `scripts/web-build.test.ts` fails if alias stops applying.
- **No popup/redirect resolver.** Auth uses `authOf` (3.1), not `getAuth`.

E2e runs email-link/custom-token sign-in, view listener and persistent cache across reloads/tabs in chromium with no console error; production, staging and other browsers unproven. Worker hand-registered so `workbox-window` stays out of bundle.

Lazy chunks:

- motion stage, `HostConsole`, `History`, Past games, `Me` (route wrapper, `ResultPanel`), `GameSheets`/share-save `Sheets` (also `Dialog`, `Confirm`, `WritingPrimer`/`WriteIntro` primer, explainer lines and empty note, writing examples/pre-pack notice, `TalkPicker`, bookmark controls/state and `useSavedCards`),
- `Home`, `HostHome`, `HostFinish` (email-link functions stay in entry via `app/live.ts`), writing prompts,
- `i18n/lazyCopy.ts` (all lazy copy incl. modal `cancel`, primer/explainer/empty note, talk picker, result toast, sign-in errors, landing copy, share/save sheets, bookmark labels/errors and the seat leave warning except `share.share`/`share.code`) and `messaging` (not built, M7);

V6 asserts prompts, primer, explainer/empty-note copy, talk picker, result toast, bookmark copy, control and saves-path markers occur in no entry-referenced chunk and every matching chunk is under 60 KB, and runs the same guard on copied builds whose `index.html` is planted to reference the bookmark chunk and whose main entry chunk is planted with a duplicate marker as negative controls.

Firebase by function only (`firebase/app`, `auth`, `firestore`, `functions`, `app-check`, `messaging`; no Analytics/Storage/Database/compat; lint bans `firebase/compat`); contracts via package index; SVG/small PNG images; system-stack fonts.

### 10.2 Firestore persistence decision

Persistent local cache with `persistentMultipleTabManager()`, per app. Implications:

- **Stale views.** Cached view can be days old: paints immediately but `confirmed = false`, never enables commands (WC14); `expectedVersion` guards all five round commands.
- **Anonymity.** Cache holds only documents this viewer could read (own view doc, shared spectator doc, round docs), already redacted. A shared device would expose the previous player's hand, so leave, removal, revoked seat and Gone run `session/cleanup.ts` once final:
  - `clearGameLocal(gameId)` (`dc.draft`, `dc.votes`, `dc.sel`, `dc.intent`), seat secret, registry entry, guarded sign-out of the named game app, then `terminate(db)` and `clearIndexedDbPersistence(db)` on that app (dispose, terminate, clear; 6.1).
  - Default app is never cleared or signed out (covers every hosted game); host sign-out that would clear it is not built.
- **Rounds.** Round docs are immutable apart from `redacted` rewrites; History listener syncs deltas (4.1), so removed card text never persists once connected.
- **Fallback.** If persistence cannot start (private mode, quota), SDK falls back to memory cache without the "Saved copy" paint.

### 10.3 Resilience

- **Error boundaries.** App root (reload screen with "Copy diagnostics"), one per route, one around each game screen so a rendering bug in `JudgeReveal` cannot blank the app; boundaries log nothing; diagnostics hold app version, `CONTRACT_V`, last `sv`, last error codes, no identifiers/text.
- **Flaky networks.** All calls use retry layer (5.2); listeners re-attach with backoff; connection chip shows `Saved copy`, `Offline` or `Reconnecting`, nothing when live or before first view (mockup "Live" chip is design aid only).
- **Loading skeletons** match each screen layout until first applied view/round doc, with 10 s escape to retry card (`Loading`). A missing round region renders a shaped skeleton (hand: seven slots; reveal, judge-wait, submitted, sit-out: three progress bars), never `null`. Result toast keeps its own skeleton in the fixed bottom slot so the doc arriving cannot move the screen; on `Over` the skeleton is inline.
- **Analytics.** None (1). Errors reach us only via server metrics (`dc_client_outdated_total`, `dc_api_invalid_total`, `dc_appcheck_denied_total`, LLD 5 section 9). No card text, names, secrets or ids leave the device except in calls needing them.

## 11. Testing

Which tests own which claim: [testing.md](../testing.md).

### 11.1 Component tests (`bun test apps/web/src`, LLD 0 section 6)

- Runner: `bun test --preload apps/web/test/setup.ts` (happy-dom), `@testing-library/react`, `@testing-library/user-event`. Vite-only imports go through `src/firebase/config.ts` and `test/fakes`. Conflict 10 covers CI.
- **Fixtures.** Goldens export each `(state, viewer)` cell to `packages/contracts/fixtures/views/{state}__{viewer}.json` (43 cells; `/` → `__`; `bun run fixtures:views`; CI checks clean diff; golden changes bump `PROJECTOR_REV`). Files are view-region docs only; tests compose via `roundDoc`. `apps/web/test/fixtures.ts` loads `raw`/`ViewDocLooseSchema`; `fakeGameDeps.ts` drives real `GameSession` (manual clock, recorded listeners, scripted `command` transport); `views-fixtures.test.ts` parses all 43.

| Test | Assertion |
|---|---|
| Coverage | All `YouTurn`/`audience` values covered; `screenFor` maps every fixture, none `unknown`. |
| Render per fixture | Every screen renders without error/console output; roles and names present. |
| Reveal order (E10) | JUDGING: `[data-card]` DOM order equals `round.reveal`; unrelated `players[]` reorder keeps it. |
| Reveal pitch quote | Tests: `Card.test.tsx`, `rounds.test.tsx`, `e2e/judge-fold`, `table-a11y`. Detail below. |
| Judging reveal compact cards | Tests: `Card.test.tsx`, `rounds.test.tsx`, `e2e/judge-fold`, `table-a11y`. Detail below. |
| Anonymity DOM | No element contains a reveal card and any `players[].name`; no owner text in JUDGING/SUBMITTING; title has no card text. |
| Reducer | `applyViewDoc` monotonic on `(version, viewsRev)` (equal/higher `viewsRev` rebuild, drop lower cached), ignores lower `draftSeq`, flags `schema > VIEW_SCHEMA`, handles `view: null`. |
| Command result | Accepts `response.view` if `view.version >= current`, ignores lower, never orders by `response.version`, keeps `draftRegion`/`viewsRev`. |
| Envelope and enums | `schema = VIEW_SCHEMA + 1` blocks with update screen without parsing; unknown enum strings parse loose, show "Update needed" (`screenFor` `unknown`); other loose failures keep last view. |
| Revoked seat | `auth/user-token-expired` on forced `getIdToken(true)` (visible/`online`/listener) and `NOT_AUTHORIZED/seat_revoked` reply go to `NeedsLink`; network error does not. |
| Join key | `idempotencyKey` only in `sessionStorage`, reused on retry/reload, deleted after persist, absent from storage/console/diagnostics. |
| Command client | Transient errors reuse key/`expectedVersion`; 0.5/1/2/4/8 s jittered schedule; `ok:false` no retry; `RATE_LIMITED` locks; `CLIENT_OUTDATED` blocks; second tap no-op. |
| STALE | Selection kept if card exists, cleared if gone, toast shown, no resend. |
| Drafts | `merge3` idempotent, commutative on disjoint edits, honors remote deletions; debounce 1.5 s; one in flight; flush on hidden; Finish gating on `you.cardsLeft`. |
| Draft own echo (`[A]->[B]->[C]`) | Save `[A]` in flight, edit `B`, echo `A` (`draftSeq = s`), edit `C`, response `s`: never shows `A`, server draft exactly `[C]`, no echo merge; buffered remote edit keeps both sides. |
| Pack picker | `HostHome.test.tsx`: Family default in named `radiogroup`; filter on disables Adult with reason and `aria-describedby`; filter off both; Adult→filter on resets Family; `createGame` sends `settings.pack`; 44 px native radios. |
| Pack read-only | `HostConsole.test.tsx`: one read-only "Content pack: Family"/"Adult" line; filter on sends `{profanity: "on", pack: "family"}`; unknown id "Unknown pack". |
| Settings chips and roster | `Lobby`/`rounds`/`TableScene`: seated Lobby and spectator Board static `span` chips `Target {n}` (resolved), `Filter on/off`, `Pitch on/off`, `Family`/`Adult`/`Unknown pack`, no control/tab stop |
| Red-only writing | Tests: `Write.test.tsx`. Detail below. |
| Writing primer and explainer | Tests: `Write.test.tsx`, `writingPrimer.test.tsx`, `lazyScreens.guard.test.ts`. Detail below. |
| Writing copy and full draft | `Write.test.tsx`: both type lines/examples render; full draft during `writing` shows Finish prompt as `<p>` outside live/status regions, in sticky confirm region above Finish with "Still to go: 0 red" beneath; absent with cards left, dirty edit, or `ready`. |
| Writing scene seats | Tests: `seatCaption.test.ts`, `TableScene.test.tsx`, `Write.test.tsx`, `slots.test.ts`, `e2e/table-scene`. Detail below. |
| Full seat | Tests: `slots.test.ts`, `Seat.test.tsx`, `TableScene.test.tsx`, `sprite.test.ts`, `tokens.test.ts`, `e2e/table-scene`. Detail below. |
| Seat status | Tests: `seatCaption.test.ts`, `Seat.test.tsx`, `TableScene.test.tsx`, `slots.test.ts`, `tokens.test.ts`, `sprite.test.ts`, `Avatar.test.tsx`, `e2e/table-scene`, `table-a11y`, `e2e/motion`. Detail below. |
| Face-up pool cards | Tests: `TableScene.test.tsx`, `rounds.test.tsx`, `slots.test.ts`, `e2e/table-scene.spec.ts`, `table-a11y`. Detail below. |
| Submitted back-only pool | Tests: `selectTable.test.ts`, `table/guard.test.ts`, `slots.test.ts`, `TableScene.test.tsx`, `motion/stage.test.ts`, `rounds.test.tsx`, `Card.test.tsx`, `e2e/table-scene`, `table-a11y`. Detail below. |
| Over Home link | Tests: `rounds.test.tsx`, `slots.test.ts`, `e2e/table-scene`. Detail below. |
| Avatar shapes | Tests: `sprite.test.ts`, `Avatar.test.tsx`, `Seat.test.tsx`, `tokens.test.ts`, `e2e/table-scene.spec.ts`, `e2e/motion`. Detail below. |
| Round result frame | Tests: `slots.test.ts`, `TableScene.test.tsx`, `Seat.test.tsx`, `motion/*`, `e2e/table-scene`, `e2e/motion`. Detail below. |
| Felt green card edge and deck | Tests: `tokens.test.ts`, `slots.test.ts`, `TableScene.test.tsx`, `motion/stage.test.ts`, `e2e/table-scene`, `table-a11y`, `e2e/motion`. Detail below. |
| Felt centre label | Tests: `slots.test.ts`, `selectTable.test.ts`, `table/guard.test.ts`, `TableScene.test.tsx`, `tokens.test.ts`, `e2e/table-scene`, `table-a11y`. Detail below. |
| Pixel start screens and `/host` filtering | Tests: `Home.test.tsx`, `PastGames.test.tsx`, `HostHome.test.tsx`, `startScreens.guard.test.ts`, `tokens.test.ts`, `styles/focus.test.ts`, `e2e/start-screens`, `a11y`. Detail below. |
| Lobby layout | Tests: `standings.test.tsx`, `header.test.tsx`, `Game.test.tsx`, `rounds.test.tsx`, `Lobby.test.tsx`, `seatCaption.test.ts`, `TableScene.test.tsx`, `slots.test.ts`, `e2e/lobby-layout`, `table-a11y`, `join`. Detail below. |
| Host console player rows | Tests: `HostConsole.test.tsx`, `e2e/host-console-layout.spec.ts`, `a11y`. Detail below. |
| Host pitch switch | `Lobby.test.tsx` P1–P8, `HostConsole.test.tsx` P5/H2; Hand field HT4/H1; `rounds.test.tsx` "Hand pitch field" H1–H7 (variant-off overrides fixture). `e2e/host-console.spec.ts` E-5; `table-a11y` covers the host lobby control and seat hand. |
| Table motion | Tests: `motion/plan.test.ts`, `queue.test.ts`, `guard.test.ts`, `stage.test.ts`, `TableScene.test.tsx`, `Game.test.tsx`, `slots.test.ts`, `Hand.test.tsx`, `styles/motion.test.ts`, `e2e/motion.spec.ts`. Detail below. |
| Hand on the table | Tests: `Hand.test.tsx`, `TableScene.test.tsx`, `table/skip.guard.test.ts`. Detail below. |
| Header bar | Tests: `table/header.test.tsx`, `focus.test.tsx`, `Write.test.tsx`, `slots.test.ts`. Detail below. |
| Table clearance | Tests: `table/clearance.test.ts`, `slots.test.ts`, `e2e/table-clearance`. Detail below. |
| Short landscape and compact pitch dock | Tests: `slots.test.ts`, `Hand.test.tsx`, `rounds.test.tsx`, `TableScene.test.tsx`, `Game.test.tsx`, `styles/focus.test.ts`, `Card.test.tsx`, `e2e/hand-fold`, `e2e/table-scene`, `e2e/keyboard`. Detail below. |
| Standings HUD band | Tests: `standings.test.tsx`, `header.test.tsx`, `Game.test.tsx`, `tokens.test.ts`, `e2e/table-scene`, `table-a11y`, `table-talk-layout`. Detail below. |
| Pause banner | Tests: `rounds.test.tsx`, `Game.test.tsx`, `tokens.test.ts`, `TableScene.test.tsx`, `Seat.test.tsx`, `e2e/scenes`, `table-a11y`. Detail below. |
| Table talk | Tests: `TalkPicker.test.tsx`, `Seat.test.tsx`, `TableScene.test.tsx`, `markers.test.tsx`, `e2e/table-talk`, `e2e/table-talk-layout`. Detail below. |
| Writing progress | Tests: `Write.test.tsx`, `Ready.test.tsx`, `viewSemantics.test.ts`. Detail below. |
| View semantics | `viewSemantics.test.ts`: LOBBY seats `writing`, `turn` `lobby`, null `writeTarget`/`cardsLeft`; `cardsLeft` non-null while writing against target (including `{0,0}`); finished writer `ready` null counts while phase WRITING. |
| Ready and console copy | `Ready.test.tsx`/`HostConsole.test.tsx`: Ready counts "Name: 4 of 10 red" no green; console playability supply wording ("62 red cards in play"), never "written". |
| Copy feedback | Tests: `CopyButton.test.tsx`, `Sheets.test.tsx`, `Me.test.tsx`, `HostConsole.test.tsx`, `Game.test.tsx`. Detail below. |
| Prompt set | `prompts.test.ts`: only `RED_PROMPTS` exported; `pickPrompts` returns three distinct red prompts with injected picker. |
| Error copy | Every `ERROR_CODES` entry and `DETAIL_BY_CODE` pair has copy; every `en.ts` key used; lint finds no literal UI strings. |
| Notification status | Table over (iOS) x standalone x PushManager x permission gives expected `NotifStatus`; permission request only reachable from click handler. Not built (M7). |
| Offline-ready note | Tests: `UpdateBanner.test.tsx`. Detail below. |
| Theme and gates | `dc.theme` System/Light/Dark, `data-theme` and two metas; soft `sv` once per higher version and dismissal; worker update store; own-change focus and one live region. |
| Fragment | `#k=` captured, rejoin called, fragment stripped only after definitive result; transient failure keeps it; secret in no `history.state`, `console`, storage key or URL after redeem. |
| Tokens | Tests: `styles/tokens.test.ts`, `styles/focus.test.ts`, `styles/felt-surface.test.ts`, `styles/motion.test.ts`. Detail below. |
| Local cleanup (WC15) | Seed four `dc.*.g` key families and another game's keys; leave, removal, Gone remove exactly game g's keys and cache, not the other game's. |
| Notification coverage | WRITING, resumed-after-pause and judge-changed fixtures show your-turn banner, title, badge; finishing writing clears them. Not built (M7). |
| Text limits | Counters and hints read `TEXT_LIMITS`; no numeric literal 24/80/140 in `src`. |
| Error copy (revoked) | `NOT_AUTHORIZED/seat_revoked` goes straight to `NeedsLink`; no detail triggers token probe. |
| Isolation | Static test: `apps/web/src` imports only `@dc/contracts` among workspace packages, no `@dc/engine` (LLD 0 P5). |

**Reveal pitch quote**

- `Card.test.tsx`: compact text/Yours/role/min-h-11/wrap, no inline pitch slot.
- `rounds.test.tsx` C2: `<q><em>` outside `[data-card]`, `aria-describedby`, radio name card text/Yours, Pitch off/null no dangling id, order, ids, roving/selection, V8 anonymity; only arbitrary utility emitted `[overflow-wrap:anywhere]`.
- `e2e/judge-fold` E7: 390x844 140-char quotes beside cards, 320 wrap (axe on the judging screens is owned by `table-a11y`).

**Judging reveal compact cards**

- `Card.test.tsx`: compact `you` flex row, chip `shrink-0 whitespace-nowrap`, text `min-w-0`.
- `rounds.test.tsx` C2: quoted row `!w-36 shrink-0` (144 px), null/Pitch off `w-full`.
- `e2e/judge-fold`: 390/320, 4 seats, blank pitch, 80-code-point texts: unquoted fills row, pitched stay 144 px, `Yours` one line (<=32 px tall, wider than tall), 320 wrap (axe on the judging screens is owned by `table-a11y`).

**Settings chips and roster**

- host Lobby one `[data-pack-chip]` after Pitch, no `[data-chips]` row, editable controls once
- `Players` host-only
- `Seats at the table` join order
- pack copy lazy-only.

**Red-only writing**

- `Write.test.tsx`: no tabs/green fields
- "Still to go" once as header subtitle from `you.cardsLeft.red`
- `aria-hidden` row numbers
- Saved chip is header `role="status"`/`data-save`, only WRITING status
- row counter on focus or >=70 of 80 code points
- no Others writing list
- non-row rejection top alert
- examples red prompts
- composed green draft never renders
- pre-pack unsupported state
- Finish gated on `{0,0}` clean.

**Writing primer and explainer**

- `Write.test.tsx`: heading, 3-step `<ol>`, 3 green→red pairs, visible labels, examples-only note, two muted explainer lines and empty note only while empty, all before red list, no control/tab stop, PLAYING late joiner's green text absent (P1–P4).
- `writingPrimer.test.tsx`: bordered panel, `<ul>` 3 pairs with aria-hidden arrows, labels not `sr-only`, `data-kind`, no control (V1–V3)
- `WriteIntro` panel/explainer/empty order
- no game/engine imports (P5)
- `write.primer*` and explainer/empty lazy copy exact, no dead keys/pack words (P6), absent from `en.ts`.
- `lazyScreens.guard.test.ts` pins the lazy `WriteIntro` import/mount and no entry copy keys.

**Writing scene seats**

- `seatCaption.test.ts`: count from `progress` red, finished, late joiner, null fallback (W1).
- `TableScene`: meter role/bounds/value/name and absence (W2), counts only (W3), rev-5 no `progress` (W7), late joiner (W6), primer before red list (W8), finished/Ready (W5); `Write.test.tsx` own draft only (W4); `slots` 36 px slot (W9); W10 e2e.

**Full seat**

- `slots.test.ts`: `SEAT_PX` 80x120, `min(5rem, 22%)`, `SEAT_TILE_PX` 40/32, `SEAT_LINES_PX` 120, 28/36 px caption slot, N=4 chips 350.8 px (5.2 px clear of 4 px border), N 1–5 geometry at 360/390/480 px, caption bubble, 12 px badges.
- `Seat`/`TableScene`/`sprite`/`tokens`: transparent box, 40 px avatar own 2 px ring, `bg-seat-you`/`text-fg` plate, visible badges/captions, played outline `[data-outline]` (`ring-v` + ✓), 4.5:1 contrast, token allow-lists.
- `e2e/table-scene` FS2/M5 keeps 40 px avatar, felt-between-seats and caption outcomes; transparent/border/ring classes are owned by the component/static tests above.

**Seat status**

- `seatCaption`: "Judging" caption, talk/departure precedence; `Seat`/`TableScene`: played marker/outline both densities, viewer tint, caption slot, pause dim, avatar rings; `slots`: measured captions, 28/36 px clearance, ring-token guard; `tokens`/`sprite`: pairs/guards/media-dark.
- `e2e/table-scene` M5 (Pixel N=4): real game to Judge+Leader+Host, chip/rim clearance, Judging caption, played-marker structure and no sideways scroll (axe on the table scenes is owned by `table-a11y`)
- viewer tint, avatar rings and outline ring/shadow classes are owned by `Seat.test`/`Avatar.test`/`TableScene.test`/`sprite.test`/`tokens.test` above.
- Viewer/judge ring duplicates are not browser-tested: `Seat.test`/`Avatar.test`/`sprite.test`/`tokens.test` own rings and `e2e/motion` counts normal avatar loops.

**Face-up pool cards**

- `TableScene`/`rounds`: text-free face-up shapes with empty CSS-only mark, reveal order/ids, no reveal words in felt, screen reveal full long text; `slots` geometry and `Pool.tsx` old-markup guard.
- `e2e/table-scene.spec.ts`: 390x844 N=4 full/N=10 compact judging, long single-word cards (axe on the judging table scenes is owned by `table-a11y`).

**Submitted back-only pool**

- `selectTable.test.ts`: submitting pool `{ faceDown, faceUp }` back-only every audience, viewer play counted, judging order unchanged
- `table/guard.test.ts` forbids `yourSubmission` under `table/`
- `slots` guards `Pool.tsx`
- `TableScene`: every `submittedBy` id incl. viewer as identical plain backs, no own/Yours hooks, no play text on felt
- `motion/stage` `poolArrive`
- `rounds`/`Card`: Submitted callout, judging `Yours` chip
- `e2e/table-scene` back counts and callout (axe on the submitting table scenes is owned by `table-a11y`).

**Over Home link**

- `rounds.test.tsx`: FINISHED and host-ended ENDED Over have one "Home" link in Over's main beside History, href `/`, no text, decorative `aria-hidden` svg, `size-11` 44 px, not in `ResultScene`, reaches `/`.
- `slots.test.ts`: ResultScene mini cards carry `[data-card-text]` (no raw Card), over CSS and result-scene 16 px gutter guard.
- `e2e/table-scene`: named, visible, >=44x44 px, href `/`, activation opens `/`; FINISHED shares History row with >=8 px gap at 390x844/1280x800 light/dark (`data-over-home`) plus shared-column/podium/bar/mini-card-fit/Home geometry (raw-card class/min-height predicate removed; styling owned lower).
- Build check pins 10.1 (`over.home` lazy, no dynamic entry).

**Avatar shapes**

- `sprite.test.ts`/`Avatar.test.tsx`; `e2e/table-scene.spec.ts` renders real `Avatar` for six shapes at 40/32 px in running page, asserts five fills per tile and the allowlisted synthetic-gallery axe scan, attaches light/dark PNGs (plain, 4x) for eye check (no pixel diff).
- Viewer/judge rings and animated targets are owned by `Seat.test`, `Avatar.test`, `sprite.test`, `tokens.test` and the normal avatar-animation count in `e2e/motion`.
- Real-phone reading is not proven (no open issue).

**Round result frame**

- `resultLayout.ts`/`slots.test.ts`: constants, tilted framed card, paired green, caption, 7 sparkles, seat bubbles, N 3–10, all slots/widths + 390 px square, 2 px clearances; W1.3 source guard for `ResultScene` mini cards (`[data-card-text]`, no raw Card) and the over CSS/result-scene gutter padding.
- `TableScene`: frame hooks/redaction/static reduced sparkles/winner `+1`/judge `judged`/expiry/3 s lifetime, winner gold tile/lift classes.
- `Seat`/`motion/*`: 750 ms step, `winnerLift`, 7 sparkles/cleanup; guards wrap/no-clip, lazy scenes.
- `e2e/table-scene`: real picks N=4/6, N=3 360 px, desktop, winnerLift WAAPI timing/keyframes, frame/sparkle geometry, sparkle/burst counts, clearances, controls, reduced-motion zero WAAPI (the allowlisted transient-felt-frame axe scan runs once at N=4 390x844); `e2e/motion` MO21/MO22.

**Felt green card edge and deck**

- `tokens.test.ts`: `--color-card-edge` `#1A1A1A`/`#050505`.
- `slots.test.ts`: `DECK_*` (three 24x36 px backs, 2 px step, 28x40 px box, 8 px gap), deck/green/pool clear N 3–10, 360/390/480 px, and felt-green radii/wrap/fitted font/hyphenation/soft-hyphen rules and source guard.
- `TableScene.test.tsx`: circular `[data-felt-surface]` `rounded-full` (planted control), edge classes unchanged radii/wrap, deck count/size/step, beside green submitting/judging, absent lobby/writing/over, hidden with result frame then restored, `aria-hidden`, text-free, zero table focusables.
- `motion/stage`: 24x36 back in deck box, transform-only growth, reduced motion.
- `e2e/table-scene`: green card box/clip and one-line green copy, deck clearance, zero tab stops (axe on the table scenes is owned by `table-a11y`); `e2e/motion`: deal + MO19/MO20.

**Felt centre label**

- `slots.test.ts`: `centreLabelOf` (lobby code + non-host waiting line, host code alone, spectator waiting line only; writing counts present seats, excludes `left`/`removed`, ready done, ignores `progress`; null submitting/judging/over), `LABEL_BOX_PX` 68x96 px, `LABEL_TOP` 0.5, centred/safe N 3–10.
- `selectTable`/`guard`: `roomCode` from `you`/`host` only.
- `TableScene`: `aria-hidden` lobby/writing labels, "Writing"/"N of M done", absent other phases and late-joiner fixture, no focusables/deck; `tokens`: 4.5:1.
- `e2e/table-scene`: N=3/6/10 clearance, zero tab stops (axe on the table scenes is owned by `table-a11y`).

**Pixel start screens and `/host` filtering**

- `Home`/`PastGames`/`HostHome.test.tsx`: shared `<nav aria-label="Games">` switch (absent Home until finished game; Live `/`, Past games `/games`), Past games both entries, `/host` (h1 "Your games", Create a game first, FINISHED/ENDED hidden, "Show more" while `next`, "No games yet." conditions, 44 px "Past games" after ended row)
- `startScreens.guard.test.ts`: ink borders, hard shadows, mono uppercase, gold current, 44 px targets, no raw hex, three lazy pixel screens
- `tokens`: `card-edge` on `result-gold` 4.5:1
- `styles/focus.test.ts`: exact `:focus-visible` rule.
- `e2e/start-screens` (Pixel): Home fresh/Host out-in/Past games/Home finished, 44 px targets, keyboard order/visible focus, no sideways scroll
- pixel token/class styling is owned by `startScreens.guard.test.ts`/`tokens.test.ts`
- `a11y` (both projects) owns axe for Home fresh/finished, Past games empty/finished and Host home signed out/empty/finished (the finished states moved into its walk).

**Lobby layout**

- `standings`/`header`/`Game`/`rounds`: no band/HUD/strip/header slot/talk trigger in every LOBBY view; non-lobby keep.
- `Lobby`: host editable Target/Profanity/Pitch once + `[data-pack-chip]` after Pitch, no `[data-chips]` row, `Automatic ({n})`, sticky confirm region/bar (Start/lifecycle slots/errors), pack-chip `self-start`, seated chip row/waiting note no controls, Start disabled below three/cached, `Players` host-only.
- `seatCaption`/`TableScene`/`slots`: "here" captions both densities.
- `e2e/lobby-layout` LC2 (Pixel 390x844, one seeded lobby with `test.step`s): host settings once with one static pack chip, no chip row, host-only `Players` roster, `Seats at the table` join order, seated four static chips no control/tab stop, no sideways scroll
- no band/header slot, host Start in viewport at scroll 0, pack chip geometry, resolved target in Automatic, "here" captions (lobby host/seat axe is owned by `table-a11y`)
- `join` E1 keeps the host Pitch off reaching seated chips state
- sticky and `self-start` classes are owned by `Lobby.test.tsx`
- chip wording by `Lobby.test.tsx`/`rounds.test.tsx`
- scene-header/table-scene no band
- build check 10.1.

**Host console player rows**

- `HostConsole.test.tsx`: stacked row DOM, guard against single-row `grow break-all`, `[overflow-wrap:anywhere]`/no-wrap/no-clip class guard, short labels with full `aria-label`, long-name rendering
- `e2e/host-console-layout.spec.ts` E-6 (Pixel 390x844): one-line names, no horizontal clip/overflow, text inside row/viewport, shared action row, 44 px targets (the host-console screen's axe is owned by `a11y`).

**Table motion**

- `motion/plan.test.ts` MO1–MO8/MO10, `queue.test.ts` MO11/MO12, `guard.test.ts` MO9, `stage.test.ts` MO10/MO13, `TableScene.test.tsx` MO13–MO16, `Game.test.tsx` MO15, `slots.test.ts` MO16; MO17/MO18 are `Hand.test.tsx` HT9 and `styles/motion.test.ts`; lazy stage tested.
- `e2e/motion.spec.ts` MO19–MO22 seeds the round through the helper (MO19/MO20 open at the prior writing/ready state and the last `finishWriting` triggers the round start, so a direct hand mount plays no deal/flip; MO21/MO22 seed the round 1 hand then drive plays/pick through the UI) and keeps WAAPI deal timing/flight geometry, pool/reveal/toss counts (toss observed via the stage's transient `data-loop="toss"` hook, restored/cleared after the flight), quiet and reduced-motion zero counts, sparkle/burst counts
- burst colours/6 px, result card gold/tilt/shadow and winner-tile classes are owned by `motion/stage.test.ts`, `resultLayout.ts`, `slots.test.ts` and `TableScene.test.tsx`.

**Hand on the table**

- `Hand.test.tsx` HT1–HT5, HT8b–HT10, H1: roving tabindex, wrapping hand no horizontal scroll/size containment, 12 px row gap, full 18 px text never clamped, pitch in dock with `aria-describedby`, Play-only bar with slot status, NOT_IN_HAND/PAUSED, layout-neutral, DOM order
- `TableScene` HT6/HT7 (Submitted; zero seat `[data-facedown]`, one seat-less pool card per `submittedBy`)
- `table/skip.guard.test.ts` HT8a.

**Header bar**

- `table/header.test.tsx`: SH1 cell order, one h1 in banner `<header>`
- SH2 per-screen title/subtitle
- SH3 no screen h1/My seat/Host console link
- SH4 My seat seated only
- SH5 Host console bar host only
- SH6 44 px `size-11` icons, Tab order icons then talk trigger, h1 not stop
- SH8 standalone h1/subtitle
- SH10 `SceneHeader` only in `Game.tsx`
- `focus.test.tsx` SH7 own change focuses `h1[data-heading-for]`
- `Write.test.tsx` SH9 Saved chip in bar
- `slots.test.ts` header 88, green line 144/504.

**Table clearance**

- `table/clearance.test.ts` CL3: `TABLE_CLEARANCE_PX` minus `TABLE_RIM_PX` >=6 px, `.tbl` `margin-top` == `TABLE_CLEARANCE_PX`, short-landscape SL5 (margin/scale `TABLE_SHORT_SCALE` 328 px under band, `transform-origin: top`, header slot `order: -1`), `tbl` class on both cells, `[data-felt-surface]` rings reach `TABLE_RIM_PX`.
- `slots`: table bottoms 460, header cell flex column, green line 516–540.
- `e2e/table-clearance`: 2D rect separation >=6 px between painted header/table rects, 44 px bar, no sideways scroll, SL1–SL4 geometry; computed padding is only a measurement.
- CL2 and SL1 share one seeded N=6 hand; the seatless host case seeds seats then leaves and starts through the UI.

**Short landscape and compact pitch dock**

- `slots.test.ts` C3/C5: compact/short-landscape media rules, scroll-0 toast overlap, compact inset 68, `MEASURED_390x844`
- `Hand` HT4/HT10 dock/Play-bar split
- `rounds` region sticky, over-limit disabling
- `TableScene`/`Game` C4/C6 top-chrome slot (`px-4`, no double gutters), sticky-bar measurement, scroll padding (`Game.test.tsx` owns inline `scrollPaddingBottom`)
- `e2e/hand-fold` E1–E4, E5 390x844, W1 1280x720, H1/H2 dock above Play at scroll 0, L1/E4 844x390 keep geometry, focus/checked state, 4 px raise and drawn outline bounds (exact 3 px/2 px rule and selected classes owned by `styles/focus.test.ts`/`Card.test.tsx`), whole-word breaks (hyphens owned `Hand.test.tsx`/`Card.test.tsx`/`slots.test.ts`) and F1 hit/bottom geometry
- `e2e/table-scene` E5 1280x720 keeps header-span, clearance and 192 px stacked-bar geometry (grid-template/sticky property assertions removed, media rules owned `slots.test.ts`), 16 px gutter, banner clear
- `e2e/keyboard` hand radio → selected card bookmark → remaining bookmarks → dock → Play
- E5/H1/F1/W6 share one seeded 390x844 hand and L1/E4/H2 one seeded 844x390 hand.

**Standings HUD band**

- `standings.test.tsx`: `[data-standings-strip]`, `sr-only` line, `aria-hidden="true"` `[data-standings-hud]` with three slots (`Round {n}` only with round, `First to {target}`, `You {score} of {target}` or `Watching`), score push updates both
- `header`: band in `px-4` header slot, `flex-1 min-w-0` before talk trigger, plain block on Me
- `Game.test.tsx` C4 owns the status-row and header-slot `px-4` classes
- `tokens`: `fg`/`muted`/`hud-score` on `tile` 4.5:1, `#1B6B3A`/`#8FD3A7`
- `e2e/table-scene` V4: 390x844/1280x800 band/trigger/slot alignment geometry, single-line height/overflow and planted narrow-band control (axe on the table scenes is owned by `table-a11y`)
- no computed padding/white-space assertions
- `table-talk-layout` reads band.

**Pause banner**

- `rounds.test.tsx` PA1: tinted `[data-pause-banner]` on Paused/Write/Ready/Board, decorative `aria-hidden` glyph `text-danger` no text, bold first reason (`<strong>`) below `<p>Game paused</p>`, no live region or action on Write/Ready/Board, Paused's "Share invite" only share control in banner after resume line opening `ShareSheet` (count line only; absent `covered`/`onlyYou`), all V2 copy + null
- `Game` C9 opens sheet
- `tokens`: `fg` on `tile` 4.5:1, `danger` 3:1
- `e2e/scenes` PB1 keeps structure, reason order, glyph attributes, no live region, Share threshold and geometry (banner tint/glyph classes and contrast owned by `rounds.test.tsx`/`tokens.test.ts`).
- Pause dim exact 0.5 is owned by `TableScene.test.tsx`/`Seat.test.tsx`; browser `scenes` MO24 and `table-a11y` keep relative dim (<1) with text/green/pool at 1, and the departed `grayscale` class is owned by `Seat.test.tsx`/`TableScene.test.tsx`.

**Table talk**

- `TalkPicker.test.tsx`: trigger 44 px, dialog semantics/eight buttons/Cancel, Escape/focus return, live region, 44 px classes
- `Seat.test`/`TableScene.test`: compact talk caption `sr-only`/title and bubble placement
- `markers.test.tsx` owns compact bubble placement
- `e2e/table-talk` V7 keeps keyboard open/Escape/focus return/Enter choose, touch/pointer activation, remote live line/bubble, reduced-motion static bubble and allowlisted open-picker/N=4 bubble scans
- `e2e/table-talk-layout` owns E1 both-project trigger strip-row geometry/above felt/44 px/narrower-than-half, open-picker 44 px targets and the compact-bubble clearance loop (N=6/10) with the allowlisted N=10 scan
- the native `<dialog>` focus trap is intentionally unasserted (TT3).

**Writing progress**

- `Write.test.tsx`: no Others writing heading/list even while others write (also rev-5 doc) and when late joiner alone
- `Ready.test.tsx`: only writing seats, never PLAYING submitter, "Everyone else is ready." only with no writer (rev-5 doc "n red to go")
- `viewSemantics.test.ts` W4: `progress` non-null exactly with `cardsLeft` and agrees.

**Copy feedback**

- `CopyButton.test.tsx`: success ("Copied", one announcement, revert), failure ("Couldn't copy", persists, retryable), three labels one grid cell with inactive `invisible`, timer cleanup, overlapping copies latest wins.
- `Sheets`/`Me`/`HostConsole`/`Game`: five call sites, hidden personal link, visible new link on failure, dialog's own region, repeated copy changes region, one explicit `[aria-live="polite"].sr-only` region on `Game`/`MeLive` and inside open `Dialog`
- console none at rest
- route announcement lands in open dialog.

**Offline-ready note**

- `UpdateBanner.test.tsx`: offline-only branch fixed top-centre overlay and `pointer-events-none` `[data-offline-note]` with toast classes, no `[data-update-banner]`, exact copy as `role="status"` (never alert), clears after 8 s
- soft/update banners stay in flow with `[data-update-banner]` and take precedence.

**Tokens**

- WCAG contrast of every token pair meets 4.5:1/3:1 (`styles/tokens.test.ts`)
- `styles/focus.test.ts` pins the exact `:focus-visible` 3 px focus-colour outline with a 2 px offset (planted mutations)
- `styles/felt-surface.test.ts` pins the rim/stripe/shadow rule
- no motion utility lacks `motion-safe:` (`styles/motion.test.ts`).

**Coverage caveats.** Not proven here: real-phone/non-Chromium appearance, colour-vision and light/dark eye checks by eye (no pixel-diff gate or screenshot capture) and axe; 320 px/zoom/font/short landscape by eye; real screen-reader reading of unchanged names/copy (manual script in 11.3; no open issue); entry sizes on other machines; full e2e beyond targeted cases.

Deferred/out of scope: Watch fallback (E7), lobby explainer/Copy link bar, restyle of remaining M5 screens, server-side phase filtering, old-game search/filters, real People's Choice vote (M8), stalled-stream poll (manual script, 4.3), raised-`MIN_V` screens (manual script), E12 not covered.

**Where the tests live.**

- **Drafts.** `drafts/merge.test.ts` D1 (mirrors `clean()`), D2 (`fast-check`: unique keys, idempotent, disjoint commute, local order). `draftStore.test.ts` D3–D9: own echo, buffered snapshots, boot/throttle/restore, debounce/one in flight/flush/dispose, PROFANITY rows, Finish gating/flush, rejected finish keeps mirror.
- **Round screens.** `rounds.test.tsx` renders all 43 fixtures via `GameBody`, covers screens/reveals/pause banner (7.1)/seat status five/six seats; `selection.test.tsx` `dc.sel.*`; `Card.test.tsx` structure/compact row, no inline pitch slot.
- **Result toast.** `resultPanel.test.tsx`: copy, `[card removed]`, Dismiss registry write, wrapper `fixed`/`pointer-events-none` after `<main>`, inset from active sticky bar, `RESULT_TOAST_MS` (2999/3000 ms), one `lastSeenResolved` write (no replay/spectator), newer `resolved` cancels old timer, no Dismiss/write while card shows, 44 px Dismiss; `Game.test.tsx` one `[aria-live]` for remote `resolved`.
- **Leave notice/session.** `departureNotice.test.tsx` (variants, once, by name, one `[aria-live]`, Dismiss writes `seenDepartures` no replay, spectator Board, no ids); `game/announce.test.ts`; `session/registry.test.ts`; `GameSession.test.tsx` T17 all-rounds query (once, keyed by `round`, last good map, errors tolerated, dispose).
- **Host console/History/cleanup.** `HostConsole.test.tsx` H1–H8/U1–U3 (host roles/redirect, room code, players, `waitingOn`, lobby settings, remove/reissue, early reveal, pass, end, typed delete, remove card, below-minimum, 150-red reserve, stacked rows/long names); `History.test.tsx` H9; link tests; `cleanup.test.ts`/`storage.test.ts`/`GameSession` key families, one game, failing registry step, departed/gone, dispose; `commands/host.test.ts` + contracts: parsing, one delete key, `NOT_FOUND` success, reissue.

### 11.2 End to end (Playwright, `e2e/`, emulators, `vite preview` built with `--mode emulator` (`.env.emulator`), LLD 0 section 6)

Multiple browser contexts play one game against the Node bundle with `PUSH_SENDER=fake` (LLD 6 section 4.5; not built, M7) and the emulator clock.

**Harness.** `bun run test:e2e`; `playwright.config.ts` runs chromium desktop (1280) and Pixel 7, one worker, no retries, against `vite preview` on `127.0.0.1:5002`. Contexts abort off-machine requests, fail on one (Firestore `cleardot.gif` excepted) or uncaught page errors; tests start from empty Firestore.

- Host signs in via Auth emulator `oobCodes`. Emulator clock and `PUSH_SENDER` are not used yet; three-seat round needs three pages (`MIN_PLAYERS` 3).
- Every browser test runs in one project via `onlyInProject(testInfo, project, why)` unless desktop and phone can fail differently, in which case it declares `bothProjects(testInfo, reason)` and records a `viewport-reason` annotation (TT6);
- `scripts/e2e-projects.test.ts` enforces the declaration (non-empty reasons; file-scope `test.beforeEach` guards count for the file), requires any test that sizes by `testInfo.project.name` to be `bothProjects`, and pins the exact kept-both set: `a11y` non-table axe walk, `scenes` PB1, `table-a11y` N=4 table walk, `table-scene` V4, `table-talk-layout` E1 talk trigger;
- `scripts/e2e-a11y.test.ts` pins scan ownership and the exact feature-scan exceptions, and `scripts/e2e-journeys.test.ts` pins journey-only assertions and contract 4.7's layout owners. Seeded setups use `e2e/support/seed.ts`: host sign-in/create stays the UI path, non-host seats join through real guest `joinGame` calls (real `#k=` rejoin links), players and phase advance through the emulator-only `storeHarness` (`run`/`load`, the real Store/projector on the Node bundle) with host/seat actors, and pages open only through the host game route or a seat's rejoin link.

`scripts/e2e-seeding.test.ts` enforces the strict flow owners (UI join only in `join`; UI writing/typing/Finish only in `draft`, `offline`, `keyboard`) and that no join/write UI controls run outside them, with planted controls; specs that seed additional seats or a post-lobby phase use the helper, while host-only lobby/home setups keep the host sign-in/create UI, and folded same-state/same-viewport assertions run in `test.step`s within one seeded setup. `scripts/e2e-output.test.ts` enforces that e2e sources capture no screenshots or attachments (TT10, #279).

The e2e static policies and shard planner share recursive, symlink-aware discovery (`scripts/e2e-files.ts`).

Named `join`/`membership`/`return` checks and the moved `lobby-layout`/`host-console-layout`/`table-talk-layout` checks run at step gate (`bun scripts/emulators.ts exec -- ...`); full `test:e2e` only at batch slice gate, CI three duration-grouped shards from `e2e/shards.json` (`E2E_SHARD=<i>/3`, LLD 0 section 8).

**Specs.**

- `smoke` (desktop only): build reaches emulators.
- `seed` (desktop only): helper proof H1: four seats seeded to round 1 hand/judgeWait; an init recorder logs every rendered `data-screen` and asserts `invite`/`write` never render, seats/names and expected screens are present, three hands hold seven cards and one judge waits; fails without the helper, if it drives the old UI path, or if it stops one command short.
- `join` (desktop journey): E1 host signs in, creates a game, three players join by code and by link, `expectPlayers` seats-first state, duplicate-name alert visible (wording owned by `Join.test.tsx`), host Pitch switch reaches the seated player's chip state `Pitch off` (wording owned by `Lobby.test.tsx`/`rounds.test.tsx`); copy/roles are state locators/values only, no geometry.
- `lobby-layout` (LC2; Pixel only, 390x844; both share one seeded lobby in `test.step`s): host controls once with one static pack chip, no chip row, seated four static chips no control/tab stop, host-only `Players` roster, `Seats at the table` join order (strip sr-only `(you)`), no sideways scroll; no band/header slot, host Start in viewport at scroll 0, pack chip geometry, resolved target in Automatic, "here" captions (sticky confirm region and pack-chip `self-start` classes owned by `Lobby.test.tsx`; chip wording `Lobby.test.tsx`/`rounds.test.tsx`; lobby host/seat axe `table-a11y`).
- `membership` (desktop journey): seeded seats through the helper; remove, leave, start, write screen stay UI subject flows. Spectator Board chip row is component-tested (`rounds.test.tsx`; no public spectating UI); unseated host after Start is Board in `table-a11y`/`scenes`.
- `return`: seeded seats through the helper; reload, second tab, personal link opened/pasted and switch question stay UI subject flows. `draft`: seeded seats through the helper; two cards on one device, same seat on second via `#k`, edit converging back, draft restored after reload; "Still to go" red-only.
- `full-game`: E3 path (seeded first round; title "three players play a full game from a seeded first round to FINISHED"): three seeded seats in round 1 at target 2, >=2 rounds with judge changing driven through the UI, result toast each round, FINISHED/Over on all three; the toast case seeds round 1 and drives its plays/pick through the UI. Toast visible near 2.5 s, gone 2.5–4 s, absent 4 s after reload. Round screens carry `data-round` (number only, +1 per round), exactly non-judges played.
  - `test.slow()` on the desktop project only (the journey is viewport-neutral).
  - Removed layout/structure/copy claims with surviving owners (TT12): standings band/HUD/strip structure and no summary/tab stop `standings.test.tsx`/`header.test.tsx`; band/trigger geometry `table-scene` V4; finish result scene `scenes`; FINISHED over card/standings/no felt/seats `table-scene`; over ENDED `table-a11y`; "Finished" subtitle `rounds.test.tsx`/`header.test.tsx`. Does not assert anonymity DOM or real People's Choice vote (M8).
- `host-console` (E-1 to E-5; desktop journey): seeded lobby/writing/judging setups through the helper; subject pass, reissue, remove, delete, Pitch switch and hand assertions stay UI flows.
  - Stalled judge passed, next judge picks, card order preserved (E3/E6/E10);
  - reissue sends old `#k` device to `NeedsLink`, shows new link (E5); mid-game removal clears that device's four key families, leaves another game's (E7/WC15); typed delete sends open devices to Gone, removes host registry entry (conflict 23); host Pitch switch reaches seated Hand.
  - E5 sends `leave` from reissued seat (Auth emulator grants refresh after `revokeRefreshTokens`; stale `ep` claim refused `NOT_AUTHORIZED/seat_revoked`, 3.3). Polls deletion up to 60 s, asserts screens/keys only.
  - Removed exact-copy assertions with wording owners (TT12): Pass judging dialog copy `HostConsole.test.tsx`; NeedsLink revoked copy `NeedsLink.test.tsx`; Gone heading copy `Game.test.tsx`/`routes.test.tsx`. Remaining copy/roles are state locators/values only. Row layout moved to `host-console-layout`; stacked/wrap/no-clip classes are owned by `HostConsole.test.tsx` U1; the host-console screen's axe is owned by `a11y`.
- `host-console-layout` (E-6; Pixel only, 390x844): short/24-code-point names one line without horizontal clip/overflow, text inside row/viewport, action buttons share a row beneath the name with short visible labels and full accessible names, every visible host-console button and link >=44x44 px; stacked/wrap/no-clip classes owned by `HostConsole.test.tsx` U1; axe owned by `a11y`.
- `a11y` (both projects, pinned 390x844/1280x720): seeded seats through the helper; leave/start/end/switch/navigation and scans stay UI flows, with the joiners' pages away while the helper writes so the non-table walk never renders the write screen;
  - non-table axe walk (11.3): Home fresh, Past games empty, `/host/finish`, not-found, Host home signed out and signed in empty, invite, switch question, Me light and dark-chosen, host console, departed, NeedsLink, History, Gone, plus the finished Host home, Past games with finished row and Home finished-game known after the game ends (before delete);
  - result-toast geometry at both reference projects/themes on result page with `[data-confirm-bar]`: `[data-green-line]` scrolled to top ends above toast (scroll 0 overlaps only lower line on phone; 7.1a); bottom scroll Dismiss >=44 px, toast clear of bar; disclosure open keeps Dismiss visible/clickable, `[data-screen]` keeps top/left/width to viewport bottom; theme reset in `finally`.
- `offline`: seeded seats through the helper; Start and offline writing/submission stay UI flows. E9 (offline shell, cached view, disabled commands, dirty draft flushed on reconnect, held command resumed on `online`, one submission), E11 (two tabs/one seat, one submitted card, loser `ALREADY_SUBMITTED`), worker failure checks.
  - Offline after `caches.delete("dc-shell-v1")`: game route gives clean 503 HTML ("You're offline", `text/html; charset=utf-8`, `no-store`); `/not-precached-probe` empty 503; happy path zero worker failures. Console errors allowed: Chromium offline logs and Firestore one-time backend warning; other errors fail (worker output via CDP). Observes draft/submission count, not view `version`; one-bump rule in `commands/client.test.tsx`/`viewReducer.test.ts`.
- `update-banner`: 390x844/844x390 light/dark; `/sw.js` held until "before" felt measurement then released to raise `offlineReady`. "Ready to work offline" `role="status"` as `[data-offline-note]`, no `[data-update-banner]`, felt top unchanged before/during/after 8 s auto-clear, top-centre overlay whose centre tap hits beneath; fixed/pointer-events classes and toast token classes are owned by `UpdateBanner.test.tsx`, contrast by `tokens.test.ts`.
- `writing-primer` (Pixel only): seeded writing state through the helper; 390x844 light/dark host writing screen: bordered panel, heading, three-step `<ol>`, three green→red pairs with visible labels and `aria-hidden` arrows, examples-only note; all in viewport, no sideways scroll; axe on the writing scene is owned by `table-a11y`. Step and slice gates.
- `writing-layout` (Pixel only): seeded writing state through the helper (the 0-card and 10-card states save the full draft through the helper, not by typing); 390x844 host writing with two other writers: confirm region/bar holds Finish writing and "Still to go: N red" in viewport at scroll 0 and at the page bottom for 0 and 10 written; no red-list or Others writing heading/list; Saved is header `[role="status"][data-save]` chip, only status in screen; the sticky class/bottom pin are owned by `Write.test.tsx`; axe on the writing scene is owned by `table-a11y`. Step and slice gates.
- `start-screens` (Pixel only):
  - 390x844 Home fresh (no Games switch), Host signed out/in (h1 "Your games", Create a game first, "No games yet." and `/host` after only game ends, unfinished row while playing, 44 px "Past games" after ended row), Past games, Home finished: 44 px targets, keyboard order, visible focus (`:focus-visible` plus a drawn ring), no sideways scroll; pixel ink-border/hard-shadow/mono/gold styling is owned by `startScreens.guard.test.ts`/`tokens.test.ts`, exact focus ring by `styles/focus.test.ts`;
  - axe on these Home/Past games/Host home states (including finished) is owned by the both-project `a11y` walk. Copy/"Show more" rules in `HostHome.test.tsx`.
- Result toast helpers: `e2e/support/game.ts` `holdResult` (focus inside), `hoverResult`, `dismissResult` (tolerates detachment/auto-dismiss); `a11y`/`table-a11y` hold focus inside, `motion` holds every toast, `keyboard` holds by hover, `scenes`/`full-game` tolerate a departed toast.
- `table-scene` (E1, E2, W10): seeded writing/hand/judging/finished setups through the helper (`storeHarness` + real join links); E1 proves the roving radios are one Tab stop and each card bookmark is its own native Tab stop (Space saves without selecting/confirming); subject plays, picks, talk and header assertions stay UI flows (M5 advances host-pick rounds through the helper, then one UI play shows the played marker; the over FINISHED case seeds the finished state, while the ENDED case seeds writing and drives End game through the host console UI).
  - 390x844 keyboard/pointer hand, zero seat `[data-facedown]`, own play plain back, writing counts/meters, compact plates, reduced-motion round.
  - Submitted: identical unlabelled backs, callout, cards clear of seats in pool/table box, no `Yours` on felt.
  - Green card: box/clip geometry, every shipped phrase at N=4 and N=10 with no split lacking a hyphen, `[data-green-line]` `p` "Green: {phrase}", one line; radii/wrap/fitted font/hyphens/contrast owned by `slots.test.ts`/`TableScene.test.tsx`/`tokens.test.ts`.
  - Green-edge/deck: deck clear of pool/seats, `aria-hidden`, text-free, zero table tab stops; card-edge token/classes owned by `tokens.test.ts`/`TableScene.test.tsx`.
  - Centre-label N=3/6/10 lobby/writing: `aria-hidden` code/waiting line / "Writing"/"0 of N done", no deck, zero tab stops. Reduced-motion judging: text-free pools, reveal full text.
  - Round-result (80-code-point cards):
    - 500 ms `winnerLift` WAAPI timing/keyframes, paired green, owner caption, `+1`/`judged` bubbles, seven static/motion sparkle nodes count/position/clearances; reduced motion static sparkles count/position, full text, 80-emoji/multi-word controls, and the allowlisted transient-felt-frame axe scan once at N=4 390x844;
    - gold/tilt/shadow/burst colours/6 px and wrap classes are owned by `slots.test.ts`/`resultLayout.ts`/`motion/stage.test.ts`/`TableScene.test.tsx`.
  - E5 1280x720 negative control keeps header-span, table clearance and 192 px stacked-bar geometry (grid-template/sticky property assertions removed; media rules owned by `slots.test.ts`); gutters >=8 px; the 844x390 4 px vs Host console 16 px spacing is owned by the `slots.test.ts` screen spacing guard (scoped 4 px media rule and unscoped-rule ban, plus non-table `Screen`/Host console `p-4 gap-4` and outside-table-scene static guard); spectator banner clear.
  - FINISHED over: one `max-w-xl` column podium → winning card → standings → Over, proportional bars, mini cards fit + 80-code-point pass, 44x44 History/My seat/Home, Home shares History row >=8 px gap; raw-card `min-h-[88px]`/`minHeight` predicate removed (owner `slots.test.ts` W1.3 mini-card and result-scene gutter guards).
  - V4 runs both projects at 390x844/1280x800 (band/trigger/slot alignment, single-line geometry and planted narrow-band control; slot `px-4` class owned by `Game.test.tsx`/`slots.test.ts`, no computed padding/white-space assertions); four-seats (390x844 and 360x800) and writing run pixel-only (desktop's 360 px table column has the same geometry); R2 avatar-ring geometry owners: `Seat.test`, `Avatar.test`, `sprite.test`, `tokens.test` plus `e2e/motion` normal avatar-animation count; reduced-motion avatar cases and six avatar shapes run desktop-only.
  - FINISHED over keeps the allowlisted table-scene axe scan at 390/1280 and the six avatar shapes keep the allowlisted synthetic-gallery scan; all other table scenes are scanned by `table-a11y`.
  - Named checks step gate; full e2e slice gate.
- `motion` (MO19–MO22): seeded rounds through the helper. MO19/MO20 open pages at the prior writing/ready state and the helper's last `finishWriting` triggers the round start (a direct hand mount plays no deal/flip); MO21/MO22 seed the round 1 hand then drive plays/pick through the UI.
  - Counts flight/flip nodes. MO19: hand pages see seven deal flights and one flip (judge flip only), then no flight/motion node/scripted animation, seven hand cards, green in screen line.
  - MO20 reduced motion: zero movements.
  - MO21: seat-less play, judge reveal face up, pick and result at 390x844, no judging author, toss observed via the stage's transient `data-loop="toss"` hook (restored/cleared after the flight); waits for pre-final play outlines, then result frame (paired green, owner caption, winner +1/judge judged, seven motion sparkle nodes, WAAPI > 0). MO22 reduced motion: same end state, zero WAAPI/motion sparkles, seven static sparkles.
  - Round start records seven WAAPI deal calls (24x36 px first frame in deck box, last on hand card, 240 ms, 80 ms stagger).
  - MO19/MO20: deck visible, `aria-hidden`, text-free, zero movement reduced motion. Gold/colour/tilt/shadow/winner-tile and 6 px sparkle styling are owned by `TableScene.test.tsx`/`motion/stage.test.ts`/`slots.test.ts`.
- `scenes` (MO23–MO25, PB1): seeded hand/finished setups and helper late-join/finish; leave and End game stay UI flows (Start and finishing are seeded through the helper).
  - Leaver seat keeps slot/name with departure layer active and notice naming them (departed `grayscale` class owned by `Seat.test.tsx`/`TableScene.test.tsx`); pause dims felt/avatars relative (<1; list/caption/text/green/pool stay 1; exact 0.5 owned by `TableScene.test.tsx`/`Seat.test.tsx`), shows reason, new player resumes; finish shows result scene (2-1-3 podium, `Winning card · round n`, bars, rounds), ENDED has no winner line/card.
  - PB1 390x844/1280x800: `<p>Game paused</p>` above `[data-pause-banner]`, reason lines first `<strong>`, glyph svg `aria-hidden`/not focusable/no text, no live region, "Share invite" in banner after resume line as only share control opening `ShareSheet`; covered state waits by name, no count line, no Share invite; no sideways scroll; banner tint/glyph classes and contrast are owned by `rounds.test.tsx`/`tokens.test.ts`; axe on both pause states is owned by `table-a11y`.
  - Step/slice gates.
- `table-clearance` (CL1/CL2): CL2 and SL1 share one seeded N=6 hand in `test.step`s; the seatless host case seeds seats then leaves and starts through the UI.
  - 2D rect separation (largest of four edge gaps, >=6 px) between felt inflated by 6 px rim, top seat tile/plate, and every painted header rect, 44 px bar, no sideways scroll. CL1: N=4 390x844/844x390 light/dark talk unset/set, 1280x720 desktop; CL2: N=6 compact; seatless host Board banner.
  - SL1–SL4 at scroll 0: felt and seat stacks in viewport at 844x390 (N=4/N=6) and 1280x720 (N=4), no sideways scroll, header slot spanning scene, bar clear of rim, felt 328 px top 56 at 844x390 (360 px top 100 at 1280x720); computed padding is only a measurement (rules owned by `slots.test.ts`/`clearance.test.ts`).
- `scene-header` (SH11/SH12): seeded lobby/writing/ready/hand/judging setups; helper start/write advances the lobby-to-ready states, while the plays/pick for the submitted/judging bar claims stay UI flows.
  - 390x844 (844x390 ready/hand/judge reveal) Lobby bar title/subtitle in one 44 px row, no band/header slot/talk trigger; Write, Ready, Hand, Submitted, Judge waiting, Judging (judge/player) and seatless host Board: title/subtitle in one 44 px row above band; one h1 (none in screen), no My seat/Host console link inside screen, Host console only host, My seat only seat, 44 px icons, no sideways scroll; 1280x720 desktop keeps table below band; axe on the table screens is owned by `table-a11y`.
- `table-a11y` (X1/X2, both projects pinned 390x844/1280x720 for N=4): seeded lobby through the helper; leave/start/end stay UI subject actions and helper advance drives writing/ready/hand/submitted/judging/covered/sitOut; the ten-seat sample seeds seats then starts/leaves through the UI.
  - The nine table scenes/layers (11.3), plus lobby seat, ready, hand, judgeWait, sitOut and covered pause, with a pitched play so judgeReveal/judgingWait cover the pitch quote markup; target sizes, visible focus indicators (`:focus-visible` plus a drawn ring; exact 3 px solid rule owned by `styles/focus.test.ts`) and no scene live region;
  - pause check is relative (felt <1, text/green/pool =1; exact 0.5 owned by component tests); the ten-seat lobby/paused sample stays pixel-only at 390x844. `keyboard` (X3): section 11.3.
- `judge-fold` (Pixel only): judging setups seeded through `reachJudging` (helper); 390x844 Pitch on, six seats put five reveal rows above `[data-confirm-bar]` at scroll 0 (44 px cards, quoted pitch beside, described, outside radio); ten seats >=4 of 9 above at scroll 0, each row above once scrolled.
  - E7: 140-char pitches beside cards in viewport, no overflow/sideways scroll; 320x844 quotes wrap under. Compact-card case 390x844/320x844, four seats, 80-code-point texts, blank first pitch: unquoted fills row (`aria-describedby` absent), pitched stay 144 px, `judgingWait` own card fills row with `Yours` one line (<=32 px tall, wider than tall), 320 wrap.
  - Reveal table has no focusable element, first row above felt; Tab from top stops talk trigger then first reveal row; axe on the judging screens (pitch quote included) is owned by `table-a11y`.
  - `fold.ts`: `measureFold`, `visibleAboveBar`, `expectAboveConfirmBar`, `reachHand`, `reachJudging` (the last two seed through `e2e/support/seed.ts`; `reachHand` writes/finishes through the helper).
- `hand-fold` (Pixel 390x844 + desktop 1280x720): seeded hands through `reachHand` (helper); E5/H1/F1/W6 run as steps in one seeded 390x844 hand and L1/E4/H2 in one seeded 844x390 hand.
  - 390x844 Pitch on, E1–E4 non-judge + W1 desktop: seven 144 px cards (>=44 px tall), wrapped rows, horizontal, no sideways scroll, dock/Play bar own contents.
  - Scrolled clear of sticky confirm region: hand, dock, Play in viewport; each card reachable vertically, clickable/focused, 4 px lift + drawn outline bounds (measured from computed outline width/offset; exact 3 px/2 px rule and selected classes owned by `styles/focus.test.ts`/`Card.test.tsx`) unclipped.
  - E5 loops non-judge seats: no sideways scroll, wrapped rows, reachable. H1/H2 scroll 0: dock fields in viewport above Play bar, hit at centres, 390x844/844x390.
  - L1 844x390: viewer seat + hand card in viewport above Play bar, no sideways scroll, no focusable table element. E4 landscape: dock fields one line, `aria-describedby` names hint/counter, Play alone in sticky bar.
  - F1 last-card focus leaves hit/bottom geometry above confirm region (inline scroll-padding measurement owned by `Game.test.tsx`); W6 whole-word breaks (computed hyphens removed, owned by `Hand.test.tsx`/`Card.test.tsx`/`slots.test.ts`); axe on the hand scene is owned by `table-a11y`.
- `table-talk` (V7; Pixel only):
  - seeded lobby/writing states through the helper; talk picker and emote actions stay UI flows. Keyboard open/Escape/focus return/Enter choose, touch and pointer activation (trigger and Cancel tapped, emote clicked), remote live line/bubble, reduced-motion static bubble and the AX1 allowlisted scans of the open picker and N=4 bubble;
  - copy/roles are state locators/values only (dialog wording/semantics/44 px classes owned by `TalkPicker.test.tsx`, caption/title and bubble placement by `Seat.test`/`TableScene.test`/`markers.test`, the native `<dialog>` focus trap intentionally unasserted (TT3)); no 44 px targets or layout claims.
- `table-talk-layout` (V7/E1; Pixel for open-picker targets and seat loop, both projects for E1; every page pinned to the reference viewport): seeded writing/hand/judging states through the helper; talk trigger and picker actions stay UI flows.
  - Open-picker 44 px targets (emote buttons, Cancel, trigger, host trigger) Pixel 390x844;
  - E1 both projects (390x844 phone, 1280x720 desktop) write/hand/judgeReveal: trigger >=44x44, narrower than half viewport, on HUD band row above felt;
  - compact plates at 6/10 seats Pixel 390x844: visible one-line bubble inside the table box clear of every plate and chip, allowlisted compact-bubble axe scan once at N=10 in both themes (N=6 layout assertions only); caption/title and bubble placement owned by `Seat.test`/`TableScene.test`/`markers.test`, route live region is the only announcement.

| # | Scenario | Key assertions | Covered by |
|---|---|---|---|
| E1 | Host signs in (emulator oobCode), creates game, 3 players join by code and invite | Join under 10 s with no account; room code/link work; name conflicts show copy | `join` |
| E2 | Write cards (offline typing, reload mid-draft, second tab) | Draft restored; counters from `you.cardsLeft`; Finish gated; `ready` screen | `draft`, `offline` |
| E3 | Play a full round to a winner and to FINISHED | Hand, submitted, judge reveal, result toast, over/history; reveal order stable across reload and `passJudging`; no owners before result | `full-game`, `host-console`; reveal order across reload not covered |
| E4 | Return after reload / closing browser | Same screen/hand; cached paint then confirmed; "Saved copy" chip offline; stalled stream poll returns server's newer version (section 4.3) | `return`, `offline`; stalled stream is manual script's (section 4.3) |
| E5 | Rejoin on second device via `#k` link | Fragment stripped after redeem; both devices live; host reissue sends first to `NeedsLink`; old link shows invalid-link copy | `return`, `host-console` |
| E6 | STALE | Judge selects card, host passes judging, judge confirms: `STALE` toast, selection cleared, no state change | `host-console` |
| E7 | Removed player | Local draft/votes/selection/intent keys cleared; tombstone screen; "Watch" fallback to spectator doc; spectator-disabled message | `host-console`; Watch not built (M8) |
| E8 | Push denied and unsupported | Denied context: banner copy, your-turn banner on open, title/badge set; no `registerPush`; CDP `ServiceWorker.deliverPushMessage` shows notification with `tag`, click opens `/g/{id}` | Not built (M7) |
| E9 | Offline and reconnect | `setOffline(true)`: shell loads, commands wait, draft edits kept; online: poll, flush, retry same key (one version bump) | `offline` |
| E10 | Outdated client | Server `MIN_V` raised in test build: hard block screen, reload recovers | Manual (needs raised `MIN_V` build); `app/outdatedRecovery.test.tsx` covers logic |
| E11 | Two tabs, one seat | Double submit yields `ALREADY_SUBMITTED` info and one submission | `offline` |
| E12 | Second game on one browser | Joining game B leaves game A and host session signed in (named apps) | Not covered |

### 11.3 Accessibility, visual, device matrix

- **Axe.** `@axe-core/playwright` runs on each reachable screen of section 7.2 in light/dark at the pinned reference viewports 390x844 and 1280x720, failing serious/critical violations (incl. `color-contrast`), reduced motion on.
  - `e2e/a11y.spec.ts` runs in both projects and owns the non-table screen walk (Home fresh and finished-known, Past games empty and finished row, Host home signed out/empty/finished, `/host/finish`, not-found, invite, switch question, Me light and dark-chosen, host console, departed, NeedsLink, History, Gone);
  - `e2e/table-a11y.spec.ts` also runs in both projects for its N=4 table-scene walk (lobby host/seat, spectator Board, writing, ready, hand, judgeWait, submitted, judging with a pitch quote, result toast after the transient felt result frame expires, departure layer, pause and covered pause, sitOut, over ENDED) at 390x844/1280x720, and its ten-seat lobby/paused sample stays pixel-only at 390x844;
  - `table-a11y` adds 44x44 targets, visible focus indicators (`:focus-visible` plus a drawn ring; exact 3 px solid rule owned by `styles/focus.test.ts`) and no scene live region on table scenes.
  - Feature specs keep `scan()` only for the exact allowlisted exceptions a walk cannot reach: the open talk picker and N=4 talk bubble (`table-talk`), the compact talk bubble once at N=10 (`table-talk-layout`), the transient felt result frame once at N=4 390x844, FINISHED Over at 390/1280 and the synthetic avatar-shape gallery (`table-scene`), enforced by `scripts/e2e-a11y.test.ts` with exact call-site match/count.
  - Seeded e2e setups render the same states, so axe coverage is unchanged. `keyboard` (X3) drives a round by keyboard reduced motion: after Space selects a hand card, it asserts Tab lands on that card's bookmark stop, then tabs the remaining stops to dock pitch and bar Play (pixel 390x844, desktop 1280x720); `table-scene` E1 owns the full bookmark-stop sequence assertion on its pixel hand.
  - "Update required"/"Update needed" unreachable in e2e (need raised `MIN_V`); manual script owns them. Component tests add role/name assertions (no happy-dom contrast). Copy controls are component-tested, not axe.
- **Visual regression stance.** No pixel-diff gate in v1 and no e2e screenshot capture (TT10, #279): there are no screenshot or attachment calls because no named review consumes them, and `scripts/e2e-output.test.ts` fails the policy if `screenshot`, `attach` or `toHaveScreenshot` returns to an e2e source. Failure diagnostics come from Playwright's `trace: "retain-on-failure"` and the failure-only report upload; revisit `toHaveScreenshot` for Card only if styling regressions appear.
  - Browser specs assert outcomes only (geometry, reachability/focus, semantics, animation counts); exact focus-ring, design-token, class, spacing and pause-dim values live in component/static tests (`styles/focus.test.ts`, `styles/tokens.test.ts`, `styles/felt-surface.test.ts`, component tests).
  - `table-scene` checks felt surface presence/geometry (N=3/6/10 both schemes), green card box/clip and one-line copy (N=4/N=10), lobby full-seat geometry (N=3/4/5, light/dark, reduced motion), and the felt's centre label, green edge/deck and seat cycles; axe on the table scenes is owned by `table-a11y`, apart from the allowlisted transient-frame and synthetic-gallery scans.
  - Viewer/judge avatar-ring colour and animated target are owned by `Seat.test`, `Avatar.test`, `sprite.test`, `tokens.test` and the normal avatar-animation count in `e2e/motion`. Judging pool, round result and motion deal tests keep their geometry, counts and timing assertions. No pixel-diff gate added.
- **Device matrix.**

| Tier | Targets | Gate |
|---|---|---|
| PR gate (LLD 0 e2e) | Chromium desktop 1280, Chromium mobile emulation (Pixel 7 profile) | Every PR |
| Nightly | WebKit with iPhone 14 profile, Firefox desktop | Non-blocking (conflict 10). Not built (no milestone). |
| Manual before launch and after any worker change | LLD 6 section 10.4 checklist: Android Chrome (installed and tab), iOS 16.4+ Safari tab and installed PWA, desktop Chrome/Firefox/Safari | Release checklist. Push rows not built (M7). |

### Manual screen-reader script

Full games have been played on phones on staging (#169), but no result is recorded for the individual checks below, so they are not proven and no open issue tracks them.

Eight passes: iOS VoiceOver (Safari tab) and desktop screen reader (macOS VoiceOver or NVDA), each light/dark, N=4 and N=10, reduced motion on. Three players, one spectator, one unseated host. Swipe unless told.

| Scene | Do | What you should hear | What the tests cannot show |
|---|---|---|---|
| Lobby | Join as fourth seat; swipe from top once | "Seats at the table", each seat in join order: name, "(you)", score, status; no Judge/Leader/Host; felt silent | Heard seat vs seat on left; seat fade |
| Lobby settings chips | Read Lobby as host, seated player and spectator Board; swipe past chips, Tab through Lobby | Host: Score target, Profanity filter, Pitch, one static pack chip, sticky Start bar (Need N more), no band/full chip row | Clarity; chips as settings not controls; duplicate context; host/seated distinguishable without sight |
| Writing | Swipe to primer, first red card; type one card | Primer, "Red card 1"; each seat "Writing N of 10" + "meter"; finished "Finished writing" | Typing echo/save lag; count re-read each save |
| Submitting | Let another seat play; stay on your screen | Nothing announced; that seat "Played" with visible ✓ and outline; felt face-down cards silent; judge "Judging" | Announcement late/merged/cut off |
| Judging (judge) | Swipe into reveal group; Right twice; Space; open Pick | "Reveal", each card text/position in order, "selected", Pick name carrying card text; felt pool silent | Heard/seen order; text-free face-up cards ignored by rotor |
| Judging (non-judge) | Wait while two cards land | Nothing on new submission; only your turn when yours | Polite-queue under rapid updates |
| Result | Resolve round with focus on your card | Exactly one line "Round N is in."; toast adds nothing; focus stays on card | Toast region competing; line interrupted |
| Standings HUD | On seated round screen and Me swipe to standings band (absent in lobby); another score push | Accessible line once ("You 2 of 6 · Round 1" seat; "First to 6 points · Round 1" spectator/unseated host), never visible HUD slots, no duplicate; pushed score silent | HUD readability; line/HUD agreement; silent change missed |
| Pause | Wait for pause; swipe banner, glyph, seat list, controls; also covered/no-Share and Write/Ready/Board | "Game paused", reason lines in order (bold first, late-writer lines, next steps); glyph skipped; Paused with count only: "Share invite" in banner after resume line opens share sheet, no header Share; covered and Write/Ready/Board no Share invite; reason not live; every seat name/status | Pause contrast (A4 owns numbers); dim reads "paused"; glyph ignored in rotor; banner wraps at 200% zoom |
| Departure | Seat leaves mid-round; open next round | "`<name>` left" once; seat reads Left; line gone next round; reload does not replay | Reload/late-join repeats (unit-proven) |
| Over | Finish; swipe from header | Transition silent (only route "Round N is in."); FINISHED winner line or ENDED note; podium skipped; ranked standings read rank, name, "(you)", score, then "N rounds played"; FINISHED green/winning red cards + owner line; heading, People's Choice, podium awards follow; no second announcement | Podium skipped; note/list order; card/owner clear without table |
| Table talk | As seated player open "Say something"; choose "Nice"; other seat sends emote | Trigger, eight phrase buttons, "Cancel", no text field; own choice silent; other announces once "`<name>`: `<emote>`"; bubble replaces status, clears next round | Promptness; emote vs status confusion; labels natural |
| Spectator | Open table as spectator and unseated host | "Spectating" once; seats read public status only; no hand, no pending card owner | Privacy mask spoken |
| 10 seats, 200% zoom | Repeat Lobby and Pause at ten plates; touch-explore three; read seated/host Lobby | Plate name/score/status via sr-only/title; ring on yours; seated 6–10-seat Lobby no roster, host plate house chip (aria-hidden) + sr-only Host text/title; leader/late-joiner star/plus chip | Touch hit areas; outline at zoom; Bluetooth tab order; 10 px chips readable; star vs judge crown |

**Lobby settings chips**

- seated: static chips after room code: Target {n}, Filter on/off, Pitch on/off, Family/Adult/Unknown pack, no control/picker/tab stop, Tab skips, no roster, only "Seats at the table"
- no standings band

Record in PR: device, OS, AT and version, theme, any merged/repeated/skipped line. A defect found here becomes its own issue; the playtest does not fix it blind.

## 12. Invariants

### 12.1 HLD C1 to C4

| Inv | Mechanism | Tests |
|---|---|---|
| **C1** The client never computes outcomes | Imports only `@dc/contracts`; turn, counts, playability and awards come in `GameView` (`you.turn`, `cardsLeft`, `host.playability`); `screenFor` only maps enums; no optimistic state (WC2) | Isolation, render-per-fixture, command client tests |
| **C2** Correct after being closed for days | Boot reads one view doc (at most one round doc); no prior-snapshot reliance; poll on open and focus | E4; reducer; cached-boot confirmation |
| **C3** Every command carries an idempotency key; retries are safe | One UUIDv4 per intent reused for retries (WC3); frozen `expectedVersion`; server ledger and `fp` | Command client; E9 |
| **C4** Degrades without push | Section 8.2: banners, your-turn banner on open, title/badge, `NotifStatus` UI; no feature needs push | Notification status; E8. Banners, title/badge and `NotifStatus` UI not built (M7). |

### 12.2 New invariants (WC)

| # | Invariant | Mechanism and tests |
|---|---|---|
| **WC1** | Applied view `(version, viewsRev)` and draft `draftSeq` never decrease (command results: `view.version` never decreases); unknown `schema` blocks on raw envelope before parsing | `applyViewDoc`, `applyCommandResult`; reducer, command-result, envelope tests |
| **WC2** | UI game state derives only from latest applied `GameView` plus local-only state; command effects appear only after a view applies (no optimistic update) | Single writer `GameSession.apply`; E3, command tests |
| **WC3** | One idempotency key per intent, reused on retries; `expectedVersion` for the five required commands equals `view.version` at tap time, never recomputed | `Intent`; command tests |
| **WC4** | Unknown outcome never shown as success | "Not confirmed yet" state; E9 |
| **WC5** | Reveal cards in `round.reveal` order keyed by `submissionId`, no owner before the round doc; no card text, name or id in title, URL, logs, notification copy or analytics | Reveal-order and anonymity DOM tests; lint (no `console`, no `sort` on reveal paths) |
| **WC6** | Rejoin secret never in URL after redeem, log, route state, worker message or notification; only IndexedDB `seats`. Pending join `idempotencyKey` only in `sessionStorage` until join response persists, then deleted; never logged | Fragment, join-key tests; E5 |
| **WC7** | A seat or spectator session lives only in its game's named app, host session only in default app; actions on one game never change another's session | E12 |
| **WC8** | Unconfirmed selection keyed by `(gameId, round.number)`, discarded when either changes; never sent to server | Selection tests |
| **WC9** | At most one `saveDraft` in flight; flush edits on blur, hide and before `finishWriting`; remote drafts three-way merge; own in-flight save snapshot is echo, never remote edit; older `draftSeq` never overwrites newer | Draft, [A]->[B]->[C] echo tests; E2 |
| **WC10** | Push permission never requested on load or without a user gesture; every `NotifStatus` has visible UI and working non-push signal | Status tests; E8. Not built (M7). |
| **WC11** | `CLIENT_OUTDATED` and `ViewDoc.schema > VIEW_SCHEMA` hard-block; higher `sv` soft-warns; unknown enums parse loose to a default branch ("Update needed"), never crash | Reducer, envelope-and-enums, gate tests; E10 |
| **WC12** | Remote screen changes never move focus; announced in polite live region; targets at least 44x44 CSS px; no literal UI strings in components | Component tests; axe; lint |
| **WC13** | Every `ErrorCode` and `detail` has user copy (compile time and runtime) | Error-copy tests |
| **WC14** | Cached snapshots enable no commands until a server-confirmed snapshot or poll applies; no mutation queued across page loads | Cached-boot; E4, E9 |
| **WC15** | Leave, removal, sign-out and deletion clear the game app's Firestore cache, seat secret, registry entry and its `localStorage`/`sessionStorage` keys (`dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*`, `dc.intent.{gameId}.*`) | `clearGameLocal` then `session/cleanup.ts`, each step guarded, once final; two-game tests assert one game clears on leave/removal/Gone; E7 |
| **WC16** | Entry bundle for `/g/:id` at most 300 KB gzip; no chunk eagerly imports a second Firebase product set | Size check in CI |

**Status.** WC15 covers leave, removal, Gone and a revoked seat (6.1); sign-out not built (no milestone; `signOutEverywhere`). WC10 unenforced until M7: no permission prompt.

## Open questions / conflicts

1. **Service worker (LLD 6 section 2.1).** Resolved: `/sw.js` handles raw `push` with no Firebase SDK or config; section 8.3.
2. **Raw push payload shape.** Open: the worker assumes FCM sends the data-only message as JSON `{data: {...}}` or flat (`payload.data ?? payload`); verify on staging with the first push (LLD 6 checklist 1–4) and that `Topic` is honored (LLD 6 oq 10).
3. **Receipt window (LLD 6 section 6).** Resolved: the `at > lastSeenAt` rule; section 8.2.
4. **iOS storage isolation.** Open: Safari and installed PWA storage are isolated; the host email link opens Safari (LLD 4 oq 10) and paste sign-in handles it. Whether Home Screen install seeds the current URL (`#k`) is unverified and needs a device test.
5. **UI limits.** Resolved: contracts exports `TEXT_LIMITS` (code points), imported with no mirrors; LLD 5 section 2.2.
6. **Revoked seat detail (LLD 4 ID3).** Resolved: `NOT_AUTHORIZED` with `seat_revoked`; sections 3.3 and 9.4.
7. **Functions SDK reports a failed fetch as `internal`.** Open: the client treats offline `internal` as transient via `navigator.onLine` (section 5.2). `@firebase/functions` 0.14.0 maps a thrown `fetch` to status 0 and so `internal` (read, not observed). An emulator network-block test would settle it; `unavailable` removes the special case.
8. **`CONTENT_REJECTED` on `saveDraft` names no card.** Resolved: the client flags changed cards; section 6.3.
9. **A host who left their seat cannot sit again (LLD 4 oq 7).** Resolved: no "sit down" action; section 7.4.
10. **LLD 0 test and CI wiring.** Resolved (#13, #14, #45, #48, #52): web tests on happy-dom and `test:e2e` in CI; section 11 and LLD 0 section 6.
11. **Fixture export.** Resolved (#31): golden `ViewDoc`s in `packages/contracts/fixtures/views`; section 11.1.
12. **Content-Security-Policy.** Open: there is no CSP (reCAPTCHA Enterprise, Firebase endpoints, `wss` and long-poll, Tailwind inline style would need allowing); Report-Only is proposed and no open issue tracks it. The other hosting headers are built (LLD 0 section 4).
13. **Sign-out cache clearing.** Resolved: a client duty; sections 3.3 and 6.1 (WC15).
14. **Idempotency key persistence.** Resolved (#47): an unresolved intent does not survive relaunch; section 6.1.
15. **`lobbyInfo` is optional for the join form.** Resolved: code and name go to `joinGame`, `lobbyInfo` is only a hint; section 7.2 and LLD 5 section 7.3.
16. **Host `deleteGame` shows "missing view doc".** Resolved: how `Gone` differs from `Invite`; section 3.2.
17. **Per-seat push registration cost.** Resolved: accepted, one registration per game; section 8.1.
18. **Late-join and phase hints.** Resolved: "game in progress" shows only after joining; section 7.2.
19. **Spectators off and history.** Resolved: rounds are readable with the game id; LLD 3 section 3.2.
20. **`YouTurn` coverage for U1.** Resolved: no gap; section 8.2 and LLD 2 section 4.4.
21. **Loose schemas and unknown enums.** Resolved: unknown values are accepted and a parse failure shows "Update needed"; section 4.1 and LLD 5 section 2.5.
22. **Command responses have no `viewsRev`.** Resolved: order by `view.version`; section 4.2 and LLD 2 section 8.4.
23. **Deleted game is "Gone" only for an open tab.** Resolved: a cold reopen shows `NeedsLink`; section 3.2.
24. **Removal race on cold reopen.** Resolved: accepted in v1; section 3.3.

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 0 Platform | `apps/web` layout, Vite modes/env, `vite-plugin-pwa` config, `check-web-size.ts`, `e2e/` Playwright specs, `test:web`, preview-channel behavior (staging debug App Check token) | Hosting headers (`Referrer-Policy`, no-cache `/sw.js`; LLD 0 section 4), `**` SPA rewrite (`/__/` reserved, LLD 0 section 4; the worker denies it, section 8.3); CI web-test step, optional WebKit/Firefox nightly; App Check debug token plumbing; `web` imports only `@dc/contracts` (P5) |
| 1 Engine | Nothing (never imported). Renders `Rejection` codes/`detail`; sends 16 commands (incl. `setTableTalk`) unchanged | `ErrorCode`/`detail` in `DETAIL_BY_CODE`; `TEXT_LIMITS` via contracts (conflict 5); `saveDraft` rejection semantics (conflict 8) |
| 2 Projector | Own `views/{uid}` or `views/spectator`, `rounds` by `round`, `(version, viewsRev)`/`draftSeq` ordering, `resolved` handshake, `DepartedView`/spectator fallback, enum defaults, cache/anonymity | `GameView` fields per LLD 2 section 4.2; `viewsRev` in `ViewDoc` envelope (K-F); `you.turn`/`cardsLeft` only derived UI inputs; golden fixtures (conflict 11); stable `reveal` order (PJ6) |
| 3 Store | Single-document listeners only (no `list` on views); missing own view doc = deleted; `permission-denied` spectator = unavailable; serialized `saveDraft`; `deleteGame` `NOT_FOUND` = success | Rules per LLD 3 section 3; `redacted` round-doc rewrites visible to collection listener; draft region/`draftSeq` per LLD 2 section 8.4 |
| 4 Identity | Named-app-per-game sessions, host default app, fragment capture/strip, stored secret + "Copy my link", silent `rejoin`, sign-out/cache clearing, paste-link recovery, App Check on every app | `rejoin`, `joinGame`, `spectate`, `reissueRejoinLink`, `hostProfile` per LLD 4/5; `Referrer-Policy`; `seat_revoked` detail (conflict 6) |
| 5 Command API | `call()` from `CALLABLES`, `v` per request, `sv`/`VIEW_SCHEMA`/`CLIENT_OUTDATED`, key generation/retry table, `expectedVersion = view.version`, serialized/debounced `saveDraft`, loose schemas, error copy per code | Contracts exports (`ERROR_CODES`, `DETAIL_BY_CODE`, `TEXT_LIMITS`, enum tuples, loose enum schemas, fixtures); `joinGame` key replay independent of room code (K-C); `internal` network behavior (conflict 7) |
| 6 Notifications | Permission/install onboarding, `getToken` with our worker registration, `registerPush`/`unregisterPush` cadence (token change or 7 days, `deviceId`), always-show push handler, `tag`/`renotify`, click routing `/g/{id}`, receipts + "not reaching you" hint, badge | Payload shape per LLD 6 section 3.4 (verify raw form, conflict 2); worker location decision (conflict 1); `VITE_FCM_VAPID_KEY` in env files |
