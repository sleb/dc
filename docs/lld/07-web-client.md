# Deep Cuts: LLD 7, Web Client (PWA)

Status: draft v0.1. Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [00-platform-build-deploy.md](./00-platform-build-deploy.md) (LLD 0), [01-game-engine.md](./01-game-engine.md) (LLD 1), [02-view-projector.md](./02-view-projector.md) (LLD 2), [03-game-store.md](./03-game-store.md) (LLD 3), [04-identity-sessions.md](./04-identity-sessions.md) (LLD 4), [05-command-api-contracts.md](./05-command-api-contracts.md) (LLD 5) and [06-notifications-scheduler.md](./06-notifications-scheduler.md) (LLD 6). This LLD specifies `apps/web`: architecture and routing, session and listener data flow, the command layer, local-only state and draft sync, the screen inventory, notification and install onboarding, the service worker, the design system basics, performance and resilience, and the test plan. It builds on the names of LLDs 0 to 6 unchanged (`GameView`, `ViewDoc`, `RoundDoc`, `YouTurn`, `ErrorCode`, `DETAIL_BY_CODE`, `CONTRACT_V`, `VIEW_SCHEMA`, `defineCallable` bodies, `registerPush`); where they look wrong or underspecified the issue is recorded in "Open questions / conflicts", not silently changed. HLD invariants C1 to C4 are kept and mapped to mechanisms (section 12); new invariants are labeled **WC1 onward**. "Must" statements are testable. The client holds no authority: it renders what the Projector produced and sends commands, so most of this document is about faithful rendering, safe retrying and graceful degradation.

## 1. Decisions at a glance

| Topic | Decision | Rationale |
|---|---|---|
| Framework and build | React 19, Vite, TypeScript strict, Tailwind CSS 4 (`@tailwindcss/vite`), `vite-plugin-pwa` | tech-stack section 1; exact versions pinned in `apps/web/package.json` (LLD 0 section 3) |
| Router | `wouter` (about 2 KB) | Six routes, no loaders; a data router would duplicate the listener layer |
| State management | **No state library.** Three small stores on `useSyncExternalStore` (`session`, `game`, `ui`) plus component state | Server state is one document per viewer; derived values come from the Projector (`you.turn`), so there is nothing to normalize or memoize across screens. Saves dependency weight and keeps the C1 boundary visible |
| Firebase SDK | Modular imports only: `app`, `auth`, `firestore`, `functions`, `app-check`, `messaging` (messaging lazy) | Bundle budget, section 10 |
| Firebase app layout | Default app holds the host session; one named app `game-{gameId}` per game for seat or anonymous sessions (LLD 4 section 1) | Joining game B must not sign out game A or the host |
| Optimistic UI | **None for game state.** Only local-only state (selection, draft text) and in-flight indicators | C1: the client never computes outcomes; the command response already carries the fresh view, so the cost is one round trip |
| Firestore persistence | **Enabled**, multi-tab, on every Firebase app; cleared on sign-out, leave and removal; cached snapshots are marked stale and commands wait for a server-confirmed snapshot | LLD 2 asks for a persistent cache for round docs; instant paint and an offline read-only view; the cache holds only what that viewer may already see (section 10.2) |
| Service worker | `vite-plugin-pwa` `injectManifest`, **one** worker at `/sw.js` handling precache, raw `push`, `notificationclick`, receipts; no Firebase SDK inside it | A custom push handler cannot be expressed in `generateSW`; one worker avoids two competing registrations at scope `/` (conflict 1) |
| Update flow | `registerType: "prompt"`; "Update available" banner; hard block on `CLIENT_OUTDATED` | LLD 5 section 2.6; never reload under a typing user without consent |
| i18n | English only; no library; typed message catalog `src/i18n/en.ts` and `t()`; lint bans literal UI strings | Keeps a locale switch cheap without paying for ICU runtime |
| Analytics | None. No Firebase Analytics, no third-party scripts besides reCAPTCHA Enterprise (App Check) | Privacy and R1; server metrics (LLD 0, 5) already show the client health that matters |
| Component tests | `bun test` + happy-dom + Testing Library (not Vitest) | LLD 0 section 6 runs `bun test apps/web/src`; one runner for the repo |
| Fixtures | Golden `ViewDoc` JSON exported from the Projector tests into `packages/contracts/fixtures/` | The web imports only `@dc/contracts` (LLD 0 P5); no engine import for tests either |
| Theme | System by default; manual light/dark override stored locally | Section 9.1 |

## 2. Architecture

### 2.1 Folder structure (`apps/web`)

```
apps/web/
  index.html  vite.config.ts  tsconfig.json  tsconfig.test.json  tsconfig.node.json  .env.staging  .env.emulator  .env.production   # Vite .env.<mode> names, LLD 0; .env.production arrives with M9 (no prod project yet); tsconfig.node.json covers vite.config.ts
  public/  icon.svg (any and maskable; 5.8)
  src/
    main.tsx                 # boot: capture #k, stored theme, default app (App Check first), render, register the worker (section 2.4). Built in 5.1; theme and worker in 5.8
    vite-env.d.ts            # /// <reference types="vite/client" />, so tsconfig.json keeps `types: []`
    app/                     # App.tsx, routes.tsx (the one route table), ErrorBoundary.tsx, BlockedScreen.tsx, NotFound.tsx, blocked.ts (checkEnvelope, probeAppCheck) built in 5.1; services.ts (what the screens do outside React) and live.ts (its real binding), safeNext.ts built in 5.4; version.ts (the soft `sv` and worker-update store) and UpdateBanner.tsx in 5.8
    firebase/                # config.ts, appcheck.ts (#14), apps.ts (defaultApp, gameApp, deleteGameApp), auth.ts (authOf) and serverRead.ts (serverGet) from 5.2, callable.ts (callCallable, the only callable transport; 5.3's command client wraps it) built in 5.1; persistence.ts (the one initializeFirestore call) in 5.2; emulator.ts (the emulator build's wiring) in 5.4
    session/                 # boot.ts (captureBoot, pending #k, pasted links), resolve.ts, redeem.ts, registry.ts (seats and remembered games over lib/kv), seatProbe.ts (probeSeat, watchSeat, onNotAuthorized), sessionStore.ts (startSession, restartSession, markSeated, askSwitch, useSession, blockApp, markNeedsLink), live.ts (the real IndexedDB/Auth/callable wiring) built in 5.1; join.ts, seatName.ts, emailLink.ts (send limits, sign-in error copy) in 5.4; cleanup.ts (WC15) in 5.7; the revoked-seat name capture in 5.8
    game/                    # GameSession.ts (listeners, poll, backoff, probes, holds, useGame, the all-rounds query), viewReducer.ts (GameState and the pure version rule), rounds.ts, live.ts (the real Firestore/Auth/timer wiring) built in 5.2; screenFor.ts in 5.4; the all-rounds query in 5.6; announce.ts (the one live region's copy) and focus.ts (own-change focus) in 5.8; derived.ts later
    commands/                # client.ts (one command client per GameSession), intent.ts (slots, payload equality), retry.ts (the retry loop), errorCopy.ts; built in 5.3; host.ts (deleteGame, reissueRejoinLink; not command-client commands) in 5.7
    drafts/                  # merge.ts (mergeKey, merge3) and draftStore.ts (debounce, mirror, own echo, flags, finish), live.ts (the real clock/storage binding) built in 5.5
    notify/                  # status.ts, register.ts, install.ts, badge.ts
    sw/                      # sw.ts (injectManifest source: shell precache, navigation fallback, SKIP_WAITING) and register.ts (hand-rolled registration and update flow) built in 5.8; receipts.ts is M7
    screens/                 # Home, HostHome, HostFinish (both lazy chunks), Join, JoinForm, PasteLink, NeedsLink, SwitchSeat, Game, Lobby, Me, commandUi (built in 5.4); Write and Ready in 5.5; Hand, Submitted, JudgeWait, JudgeReveal, JudgingWait, SitOut, Paused, Board, Over, ResultPanel, roundUi and selection in 5.6; Departed, Gone, History and HostConsole (both lazy chunks) in 5.7
    ui/                      # ConnectionChip (5.2); kit (Button, Field, Dialog, Confirm, Loading) and Sheets (share, save-your-link) in 5.4; Card and Toast in 5.6, plus LiveRegion (built in 5.6 and mounted once in `GameBody` in 5.8, #52)
    i18n/                    # en.ts, t.ts built in 5.1; prompts.ts (writing examples, a lazy chunk) in 5.5
    lib/                     # store.ts (createStore, useStore), kv.ts (KeyValueStore, idbKv), storage.ts (guarded storage, key builders) built in 5.1; uiStore.ts (the open sheet) in 5.4; theme.ts (`dc.theme`, `data-theme`, the two metas) in 5.8; reduceMotion.ts (`dc.reduceMotion`) in 6.2; uuid.ts, platform.ts later
    table/                   # the table scene shell (6.2, #158): slots.ts, selectTable.ts (the one view reader), sprite.ts, Avatar, Seat, seatCaption, TableScene, useReducedMotion
    styles/index.css         # Tailwind @theme tokens (section 9.1); System / Light / Dark overrides and color-scheme in 5.8
```

Screens reach the world only through `Services` (`app/services.ts`), which `App` provides and tests fake. Tests sit beside the code (`*.test.ts(x)` in `src`). Effectful modules take injected deps last (`fn(args, deps = realDeps())`); only the real deps touch `window`, `indexedDB` or Firebase, so no test imports a live SDK path. The happy-dom preload (which also unmounts Testing Library renders between tests) and shared fixtures and fakes (`fakeKv`, `fakeLocation`) live in `apps/web/test/` (`setup.ts` exists from #13), outside `src`, so `tsconfig.json` never compiles them.

Imports: `@dc/contracts` only among workspace packages (LLD 0 P5 lint). `console.*` is banned in shipped `src` by the `no-console` lint rule (5.1; tests are exempt) so view content cannot reach a console (WC5).

### 2.2 Routes and deep links

| Route | Screen | Notes |
|---|---|---|
| `/` | Home | Join form (code + name), "Your games" (host list and remembered seats), "Host a game", "Paste a link" |
| `/host` | Host home | Sign-in (email link) or signed-in list from `listGamesByHost`, "Create game" |
| `/host/finish` | Email-link completion | `isSignInWithEmailLink`, then `replaceState` to `next` (LLD 4 section 3.1); `next` accepted only if it starts with `/` and not `//` |
| `/g/:gameId` | Game (everything phase-dependent) | Invite link, push deep link and rejoin link (`#k=`) all land here |
| `/g/:gameId/history` | History | Every round doc from the session's all-rounds query; the host may remove a resolved card. Any live session; no second listener (`followAllRounds()` is idempotent) |
| `/g/:gameId/host` | Host console | Built in 5.7: a host session, or a seated host whose view has `you.isHost`; every other principal redirects to `/g/:gameId` |
| `/g/:gameId/me` | My seat: copy link, notifications, leave | |
| `*` | Not found | Link to `/` |

- **Push deep link** is `/g/{gameId}` (LLD 6 section 2.1). The worker either focuses an open window and posts `{type: "navigate", url}` (the router handles it without reload) or opens a new window. The route needs no state from the notification (WC10).
- **Invite link** `/g/{gameId}` with no session shows the join form for that game (name only); a 4-letter code goes through Home.
- **Rejoin link** `/g/{gameId}#k={secret}`, handled in section 2.4.
- Manifest `scope: "/"`, `start_url: "/"`, `launch_handler: { client_mode: "navigate-existing" }` (Chromium reuses the open window for links).

### 2.3 State management

```ts
// Each store: getSnapshot(), subscribe(), plus a few actions. ~30 lines each; no library.
sessionStore  : { state: SessionState }                       // per open game: who am I, which Firebase app
gameStore     : GameState      // game/viewReducer.ts; the instance is GameSession.store, there is no gameStore file
uiStore       : { toast, theme, installPrompt, notifStatus, updateReady }
```

- `GameSession` (class, one per open game) owns the Firestore listeners, the poll timer and the command client; it is the only writer of `gameStore`. Components read through `useGame(selector)` and call `session.send(...)` (5.3). Anything not in `gameStore` that is game-relevant is local-only state (section 6).
- **Built in 5.2.** `GameState = {view, viewsRev, draftRegion: {seq, draft}, rounds, confirmed, conn, updateNeeded, spectatorUnavailable}`. A held session is re-opened when its target changes while the status stays `live` (a confirmed seat switch changes `playerId`); the old listener is disposed first. `confirmed` never goes back to false; `conn` (`connecting`, `live`, `saved`, `offline`, `reconnecting`) is for display only; `updateNeeded` stays set until a reload. Hard blocks are not in it (`blockApp`). `GameSession` exposes `gameId`, `kind`, `appName`, a read-only `store`, `signal` (aborted on dispose), `applyCommandResult`, `resync()` (never rejects) and `dispose()`. It disposes itself when its session stops being `live`. `createGameHolds(deps)` keeps one per held game and reaches the routes through `GameHoldsContext`, which `App` provides; `/g/:id*` screens get the session from `GameContext` (`useGame`, `useGameSession`).
- **Built in 5.3.** `GameSession` also exposes `send(type, payload): Promise<Outcome>`, `retry(slot)` and `commands`, a read-only store `{slots}` (`useCommand(slot)` reads it). Screens read the session through `useGameSession()` on each render: the instance can be replaced, and in-flight commands go with it. `GameDeps` gained `command`, `refreshTokens`, `uuid`, `random`, `now` and `session` (the guarded `sessionStorage`).
- **Why not Redux or Zustand.** There are no cross-screen derived values worth caching, and the only reducer that matters (`applyViewDoc`, section 4.2) is a pure function tested on its own.

### 2.4 Boot sequence and the `#k=` fragment (LLD 4 sections 4.5, 5, 10)

```ts
// main.tsx, runs synchronously before React mounts and before any third-party script loads
const m = /^#k=([A-Za-z0-9_-]{22})$/.exec(location.hash);
const g = /^\/g\/([A-Za-z0-9]{20})\/?$/.exec(location.pathname);
export const pendingRejoin = m && g ? { gameId: g[1]!, secret: m[1]! } : null;   // module memory only, never stored before redeem
if (location.hash && !pendingRejoin) history.replaceState(null, "", location.pathname + location.search);   // stray fragment: drop it
```

Redeem (`session/redeem.ts`), run by the Game route when `pendingRejoin` is set:

1. Call `rejoin({v, gameId, secret})` through the game's named app (guest allowed).
2. `ok:true`: if the game app already holds a seat session with a **different** `playerId`, ask "This device is signed in as {name} in this game. Switch to this link?" before replacing it. Then `signInWithCustomToken(token)`, store `{secret, playerId}` in IndexedDB `seats[gameId]`, **then** `history.replaceState(null, "", "/g/{gameId}")`, and clear the module variable. **Built in 5.4** (#48): asked before sign-in, only when the held seat's `playerId` differs. The same question guards `joinGame` (the room-code form on Home and the invite form): when the response names a game this device already holds a seat or host session for, it is asked before the new custom token is signed in or the secret stored. "Keep this seat" drops the pending join key and keeps the current session; the player the server already created stays in the lobby for the host to remove. A replay of the seat this device already holds asks nothing. A confirmed switch re-opens the held `GameSession` so its listener follows the new `playerId` (section 3.1). The name comes from one read of the current seat's own view (`session/seatName.ts`, 3 s at most); when that fails the question is generic ("This device already has a seat in this game. Switch to this link?"). "Keep this seat" keeps the current session and stored secret, strips the fragment and discards the link. A confirmed switch updates the registry's `name` for the player it signed in as (one read of the new seat's own view, cleared if that read fails), so Home and the recovery screen never name the previous player. The rejoin link pasted on Home or the recovery screen takes the same path: it is parsed from any origin, held in module memory (never put in the URL) and redeemed. A storage failure after sign-in does not undo the redeem or call `rejoin` again, but it keeps the fragment and the variable, because the link may then be the only copy of the secret on the device; the game is also marked `role: "seat"` in the registry, which is what lets the silent recover of section 3.2 fire.
3. `NOT_FOUND` (uniform, LLD 4 ID10): strip the fragment, delete the variable, show `LinkInvalid` ("This link doesn't work any more. Ask the host for a new one."). `RATE_LIMITED`: strip, show the wait time (the secret is lost, the user re-opens the link later). A silent recover (no fragment) answered `NOT_FOUND` also deletes the stored secret, if it is still the one tried, so it is not retried on every load.
4. Transient failure (`unavailable`, `deadline-exceeded`, `aborted`, offline, and `internal` while offline): **keep** the fragment and the variable; retry with backoff and on `online`; the user can also reload. The fragment is stripped only after a definitive answer. `internal` while online and `unauthenticated` with a passing App Check probe are retried once. `CLIENT_OUTDATED` and a failing probe raise the hard block; any other error ends as "couldn't confirm your link" (`needsLink`, reason `failed`). A captured fragment is kept, so a reload tries again. A link pasted on Home or the recovery screen has no fragment to keep, so a reload drops the module-held secret. The shared failed copy names both: "Paste it again, or reload if it came from the address bar" (the reason does not carry the source).

A rejoin link pasted into a tab already on the game changes only the hash, so a `hashchange` listener reloads the page and the sequence above runs.

**As built in 5.8** (#52): boot applies the stored `dc.theme` before `createRoot` (no flash of the wrong scheme), then registers `/sw.js` after the default app; a browser without service workers skips it. The worker installs the shell precache and receives `SKIP_WAITING` from the update banner.

Hosting sends `Referrer-Policy: no-referrer` and `index.html` carries `<meta name="referrer" content="no-referrer">` (belt and braces; a fragment is never sent in `Referer` anyway). The secret is never put in a path, query, log, route state, notification URL or service-worker message (WC6).

## 3. Sessions and connection

### 3.1 Firebase apps and App Check

```ts
// firebase/apps.ts
export const defaultApp = () => getApp();                                    // host session; also pre-membership callables. App Check, then initPersistence
export function gameApp(gameId: GameId): FirebaseApp {
  try { return getApp(`game-${gameId}`); } catch {}
  const app = initializeApp(CONFIG, `game-${gameId}`);
  initAppCheck(app);                                                        // BEFORE any callable or listener (LLD 0 oq 4)
  initPersistence(app);                                                     // firebase/persistence.ts: persistent multi-tab cache
  return app;
}
```

- **App Check** (`firebase/appcheck.ts`, built in #14): `initAppCheck(app, { appEnv, recaptchaSiteKey, debugToken }, deps?)` calls `initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(SITE_KEY), isTokenAutoRefreshEnabled: true })`; call it on the default app and on every named app. When `appEnv` is `staging` and `debugToken` is non-empty (`VITE_APPCHECK_DEBUG_TOKEN`), it first sets `globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN` (LLD 0 section 7). With `VITE_APP_ENV=emulator`, `initAppCheck` returns `undefined`; the emulator build instead attaches an App Check `CustomProvider` with an unsigned token and points the app at the emulators (`firebase/emulator.ts`, built in 5.4). The token is needed because the Functions emulator rejects an `enforceAppCheck` callable that carries no App Check header at all (LLD 0 section 6); this replaces the earlier "the emulator build skips App Check". `apps.ts` calls it behind a literal `import.meta.env.VITE_APP_ENV === "emulator"` test, so Vite drops the module from every other build (`scripts/web-build.test.ts` checks the staging bundle holds neither the emulator host nor the token). Each new app is connected after App Check and the persistent cache and before its first use: Auth `127.0.0.1:9099`, Firestore `8080`, Functions `5001`. Production never sets a debug token, and `vite.config.ts` fails any `vite build` whose mode is not `staging` (production or emulator) while `VITE_APPCHECK_DEBUG_TOKEN` is non-empty in its environment, so the token cannot reach a production or emulator bundle. `deps` (the global target, `initializeAppCheck`, the provider factory) is injectable, which is how the unit tests observe the order and the gating. `firebase/config.ts` `readConfig(import.meta.env)` validates the `VITE_*` keys and names the first missing one; the site key is required outside the emulator.
- **Auth** (`firebase/auth.ts`, 5.2): every use goes through `authOf(app)`, which calls `initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] })` once per app (cached). That is `getAuth`'s persistence order without its popup and redirect resolver, which no flow here uses (email link, custom token, anonymous) and which `getAuth` would put in the entry bundle; lint bans importing `getAuth`. A flow that needs a popup or redirect would have to pass the resolver at that call.
- **Failure handling.** Firestore enforces App Check, so a failed token shows up as `permission-denied` on listeners and `unauthenticated` on callables, indistinguishable from a rules denial. On any such error the client calls `getToken(appCheck)` once as a probe: if it throws, show `BlockedScreen("appcheck")` ("We couldn't verify this browser. Turn off content blockers for this site and retry.") with a Retry button; if it succeeds, the denial is real. On a view listener (built in 5.2): a seat then runs the seat probe (section 3.3), and only a revoked token goes to `NeedsLink`; a spectator shows unavailable; every kind that is not revoked re-attaches with backoff (section 4.3). A denied poll or round read is ignored: the view listener is the trigger.
- **Built in 5.1 and 5.2** (`firebase/apps.ts`, deps injectable): `gameApp` creates `game-{id}` once, then App Check, then the persistent Firestore cache, in that order; `defaultApp` does the same for the default app, so the host session is cached too (clearing that cache covers all of the host's games, which 5.7 must account for). `firebase/persistence.ts` holds the only `initializeFirestore` call; everything else uses `getFirestore(app)`. `firebase/callable.ts` `callCallable(name, req, deps)` adds `v`, parses with `CALLABLES[name].res` and throws a typed `CallError`; `session/live.ts` `callOn(app, name, req)` is its real binding.
- A named app is kept for the lifetime of its routes plus 30 s (built in 5.2). Every `/g/:id*` route holds its game; 30 s after the last release the `GameSession` is disposed and `deleteGameApp` removes `game-{id}` (never the default app; nothing happens if it was never created). A new hold within the 30 s keeps both. Auth state stays in IndexedDB, so re-entering recreates the app, and nothing attaches or probes until `authStateReady()` has resolved. `deleteGameApp` also removes the `fire_app_check_game-{id}` div: App Check leaves it behind and a re-created app would add a second with the same id (read from the SDK source, firebase 13.4.0; unproven until a staging run with real App Check).

### 3.2 Session resolution at `/g/:gameId`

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

Resolution order (first match wins), implemented in `session/resolve.ts`:

1. Game app has a signed-in user whose uid matches `^seat:{gameId}:` : seat session.
2. Default app has a non-anonymous (host) user and either the registry marks this game `role: "host"` or a one-shot `getDocFromServer(views/{hostUid})` exists: host session on the default app (the doc key is `hostId`, seated or not, LLD 2 section 3.4).
3. Registry has the game, a stored secret and no user: silent `rejoin` (storage partially cleared, LLD 4 section 4.5).
4. Game app has an anonymous user: spectator session.
5. Otherwise `Invite`.

`NeedsLink` is the R4 recovery screen: "We can't find your seat on this device. Open your personal link, or paste it here. Lost it? Ask the host to reissue it." with a paste field (`{origin}/g/{id}#k=...` or the bare secret) and, for a remembered game, the player's name. The **host** recovers by signing in again (`/host`), which repopulates the list from `listGamesByHost` and re-resolves the open games whose session is `needsLink` or `invite` (not final `gone`/`departed`, live, or in-flight states), so a game opened before the sign-in no longer shows the recovery or invite screen (no reload) without creating Firebase apps for games it cannot open.

### 3.3 Auth handling details

- **Host.** `sendSignInLinkToEmail(auth, email, { url: origin + "/host/finish?next=%2Fhost", handleCodeInApp: true })`; the email is kept in `localStorage["dc.hostEmail"]` for same-device completion, otherwise `/host/finish` asks for it (cross-device, LLD 4 section 3.1). After sign-in the client calls `hostProfile({v})` once (bootstrap, LLD 5 section 3.1) and `listGamesByHost`. UX cooldown: 60 s between sends, 5 per hour per browser. Sign-in errors map to copy: `auth/invalid-email`, `auth/expired-action-code`, `auth/invalid-action-code` ("This link has expired or was already used. Send a new one."), `auth/too-many-requests`, `auth/network-request-failed`.
- **Installed iOS PWA** (LLD 4 oq 10): the email link opens in Safari, which has separate storage. `/host/finish` and Home both offer **"Paste your sign-in link"**: the user copies the link from the email, pastes it in the installed app, which calls `signInWithEmailLink(auth, email, pastedUrl)` (the code is consumed there). This needs no server work.
- **Seat.** After `signInWithCustomToken` the SDK refreshes ID tokens hourly (LLD 4 section 4.5). Revocation detection does **not** rely on the `onIdTokenChanged` error callback: Firebase never invokes it for a failed background refresh. Instead the client detects a dead seat explicitly in two ways: (a) a forced refresh `getIdToken(true)` on the game app at session start, on `visibilitychange` to visible, on `online`, and on any listener `permission-denied`; a rejection with `auth/user-token-expired`, `auth/user-disabled`, `auth/user-not-found` or `auth/invalid-user-token` means the seat was reissued or removed (a network error is transient and retried); (b) any command or callable answering `NOT_AUTHORIZED` with `detail: "seat_revoked"` (next bullet). Either goes to `NeedsLink` (reissued, link replaced); built in 5.1 as `probeSeat`, `watchSeat` (start, visible, `online`) and `onNotAuthorized` in `session/seatProbe.ts`, with 5.2 attaching the `permission-denied` trigger and 5.3 the command trigger, unless a tombstone view or a deleted game already explains a removal (5.2: `gone` and `departed` are `SessionState` statuses set by `GameSession`, and `markNeedsLink` is ignored once either is set). A denied seat listener whose forced refresh succeeds, or fails transiently, is **not** a revocation: it re-attaches with backoff and the chip reads "Reconnecting"; a stale seat epoch is caught by `seat_revoked` on a command. A seat token minted before a reissue carries a stale `ep` (seat epoch) claim and is rejected by the server even if the SDK still holds it (LLD 4, K-B), so (b) catches what (a) cannot.
- **Revoked-seat classification.** `assertSeatLive` failures arrive as `NOT_AUTHORIZED` with `detail: "seat_revoked"` (the L5 editor adds it to `DETAIL_BY_CODE`, conflict 6): go to `NeedsLink` with the replaced-link copy, no probe. Fallback while talking to a server without the detail: `NOT_AUTHORIZED` with no `detail` forces `getIdToken(true)`; a rejection with one of the codes above means revoked, success means an ordinary role rejection (generic copy).
- **Spectator.** `signInAnonymously(gameAuth)`, `spectate({v, gameId})`, then `onSnapshot(views/spectator)`. `available:false`, or `permission-denied`/`view: null` on the doc, shows "Spectating isn't available for this game" (LLD 3 section 3.2). Spectator votes are held locally per game (`dc.votes.{gameId}`, LLD 2 oq 5).
- **Leave this device** (`/g/:id/me`): call `unregisterPush` for this game (LLD 6 section 2.3), `signOut(gameAuth)`, delete the IDB seat secret and registry entry, remove this game's local keys (`dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*`, and `dc.intent.{gameId}.*` in `sessionStorage`; one `clearGameLocal(gameId)` in `lib/storage.ts`, shared with removal and the Gone screen), then `terminate` and `clearIndexedDbPersistence` for the game app (section 10.2). The seat itself stays (LLD 4 threat table). On a shared device the draft mirror would otherwise expose the previous player's unfinished cards (the cards are theirs, not yet pooled).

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

- **Schema check before parsing.** The strict and loose `ViewDoc` schemas pin `schema` to a literal (LLD 5 section 2.5), so a doc written by a newer server would fail the parse and look like a client bug. The listener and every server read (section 4.3) read the raw envelope `schema` first: above `VIEW_SCHEMA` goes straight to the hard-block update screen (section 8.5); only an equal schema is parsed. Round docs go through the same envelope check, loose parse and "Update needed" flag.
- **Unknown enum values.** A newer server may add an enum member (for example a new `YouTurn`, `phase`, `status` or `audience`) without bumping `schema` (LLD 5 section 2.5). The loose schemas accept any string in enum positions (`z.union([z.enum(TUPLE), z.string()])`, conflict 21), so such a doc parses; the typed value then hits the default branch of the consuming `switch` (`screenFor` returns `unknown`) and shows the "Update needed" banner. Any other loose parse failure also routes to that banner, keeping the last good view.
- One listener per open game, on one document (LLD 3: no `list` on views). The same snapshot carries the `draft` region (own draft, section 6.3).
- **Rounds.** A single-document listener on `rounds/{view.resolved}` (`game/rounds.ts`, built in 5.2) feeds the result toast; if it errors, the next view snapshot attaches it again. **As built in 5.6** (#50): `Over` calls `GameSession.followAllRounds()` once and attaches `onSnapshot(query(collection(.., "rounds"), orderBy("round")))`; the query merges docs into `GameState.allRounds` by `round`, keeps the last good map on a loose-parse failure, tolerates a query error, and detaches on dispose. The query is session-scoped, not screen-scoped: once Over attaches it, it stays attached after the viewer leaves Over (the session outlives the route) and re-entering Over does not attach a second one; only dispose detaches it. **As built in 5.7** (#51): `History` calls the same idempotent `followAllRounds()` on mount and reads `allRounds`, so a direct visit works and no second listener exists (this replaces the earlier "keeps its own listener" prediction). No per-round one-shot `readRound(n)` is added. With the persistent cache the SDK syncs only deltas, so it also picks up the one permitted mutation (a `redacted` rewrite, LLD 3 ST13) that a cache-only read would miss. Doc ids are strings; order by the `round` field (LLD 2 section 7.1). A missing round doc omits that podium text and never blocks Over.
- **`resolved` handshake (F6').** If `view.resolved = n` and `rounds/n` is not yet present, the result toast shows a skeleton (not a guess), makes a server read (section 4.3) after 3 s and 10 s, and never renders names or card text for that round until the doc arrives. Names always come from `view.players[]` (round docs hold ids only).
- **Cached boots.** A snapshot with `metadata.fromCache` is applied for fast paint but leaves `confirmed = false` (WC14): the connection chip reads "Saved copy", commands are disabled and the first server snapshot (or a server read, section 4.3) flips `confirmed = true`. If no server snapshot arrives within 8 s of the listener being attached the client makes a server read itself and, if that fails, shows `offline` (as it does whenever the browser reports offline). A `permission-denied` read is an answer, so it does not mean offline; a tab hidden at 8 s tries again 8 s later until it is visible. Nothing shows before the first view; after it, chip precedence is offline, reconnecting, saved copy, live. A listener is attached only once the app's Auth has restored; the doc id is that uid, or `spectator`.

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

- Orderings: view region by the pair `(view.version, viewsRev)` compared lexicographically (K-F, LLD 2 section 8.2): after a projector deploy the Store rebuilds views at the same `version` with a higher envelope `viewsRev`, so the rebuilt snapshot wins and an older same-version snapshot (for example from the cache) is discarded. The draft region is ordered by `draftSeq`. The client **never** infers "I am behind" from `view.version` being smaller than a command response `version` (LLD 2 8.4, LLD 5 6.1: on a replay `version` can be lower than `view.version`).
- **Command responses** do not go through `applyViewDoc`. `applyCommandResult` takes `response.view` (a `GameView`) and `response.version`, applies the WC1 check on `view.version` (equal accepted: the response view is freshly projected by the deployed projector), keeps the stored `viewsRev`, and never touches the draft region (a `saveDraft` response's `draftSeq` is handled by the draft store, section 6.3). A later listener snapshot at the same `version` and same or higher `viewsRev` is then accepted as usual.
- Every enum `switch` over `phase`, `status`, `turn`, `audience` has a default branch that sets `unknownValue` and shows the "Update needed" banner (LLD 5 section 2.5, WC11).

### 4.3 Missing or late snapshots (C2, F3 revised)

| Trigger | Action |
|---|---|
| Mount, `visibilitychange` to visible, `pageshow` (bfcache), `online` | Server read of `viewRef` through `applyViewDoc(..., "poll")` |
| Visible and no server snapshot for 120 s | Same poll (cost: about 30 reads per hour per open tab; billing of the transaction's commit is not measured) |
| Listener error | Backoff re-attach (1, 2, 4, 8, 16, max 30 s), reset by a listener server snapshot; polling continues meanwhile at 30 s |
| Command response | Apply `response.view` immediately through `applyCommandResult` (4.2) |
| Hidden tab | Listener stays (the SDK manages it); no polling |

**A server read is a transaction `get`** (`firebase/serverRead.ts`: `runTransaction(db, (tx) => tx.get(ref))`), not `getDocFromServer`. While a listener on the document is active, `getDocFromServer` is answered from that listener's snapshot, marked `fromCache: false`, and nothing is sent, so it cannot back up a stale listener. Observed against the Firestore emulator with this repo's rules (issue #46; Node build of firebase 13.4.0, the connection frozen while the server moved on): `getDocFromServer` returned the old version with 0 bytes sent; the transaction waited for the server and then returned the new one. The same rules allow the transaction for a seat's and a non-seat's own view, the spectator view and rounds, report a missing doc as missing, and still deny what a `get` denies; with the server unreachable it rejected `unavailable` after about 7.5 s. A connection that hangs without failing leaves the read pending, so it does not show `offline`. The same stale answer and the same fix were then seen in a browser build in headless Chrome. Those checks were probes; no end-to-end test has made them. E4's stalled-stream half is **parked to #53's manual script**: Playwright cannot isolate the WebChannel stream reliably, and no code step owns it.

C2 holds because nothing depends on having seen an earlier snapshot: a tab closed for days boots, reads one view doc and at most the latest round doc.

## 5. Command layer

### 5.1 Types and call path

`commands/client.ts` is one command client per `GameSession`, reached as `session.send`. It calls the `command` callable through `callCallable` (LLD 5 section 3.3), which adds `v = CONTRACT_V` and parses the response leniently (`CommandResponseLooseSchema`, LLD 5 section 2.6): added fields pass, and `reason`, `detail` and view enums are any string. `rejoin`, `joinGame`, `lobbyInfo`, `spectate`, `createGame`, `hostProfile`, `listGamesByHost` and `signOutEverywhere` parse leniently since #48, and `deleteGame` and `reissueRejoinLink` since 5.7 (#51) (`LOOSE_RESPONSES` in contracts, outside `CALLABLES`, so the compat snapshot is unchanged). `sv > CONTRACT_V` (the reload banner) is #52.

```ts
type Slot = "submit" | "pick" | "host" | "draft" | "lifecycle" | `vote:${number}`;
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
| `submit` | `confirmSubmission`, `writeIn`, `redraw` |
| `pick` | `pickWinner` |
| `draft` | `saveDraft` |
| `lifecycle` | `startGame`, `finishWriting`, `leave`, `endGame` |
| `host` | `updateSettings`, `removePlayer`, `removeCard`, `closeSubmissions`, `passJudging` |
| `vote:{round}` | `castVote` |

The map is a `Record` over the command types, so a new type is a compile error.

- **Minted once** (WC3): the key (a lowercase UUIDv4), a JSON copy of the payload (which also drops `undefined` values: the SDK would send them as `null`) and, for `REQUIRES_EXPECTED = {confirmSubmission, writeIn, closeSubmissions, pickWinner, passJudging}` (LLD 5 section 2.4), `expectedVersion = view.version` at the tap. Retries send that same request (LLD 5 section 6.2).
- **Stored key:** `dc.intent.{gameId}.{slot}` is written at mint and removed on a definitive answer. Nothing reads it (conflict 14).
- **A second send on a held slot.** While `pending` or `backoff`: the same type and payload returns the same promise and sends nothing; anything else is `busy`. In `still_trying`: the same type and payload retries with its key only while `view.version` is what it was at mint; otherwise, as for a different command, the new tap supersedes it (the old send resolves `unconfirmed`, the new one has a new key and the current `expectedVersion`). Without the version check an empty payload (`redraw`, `closeSubmissions`, `passJudging`) would resend an earlier round's command. A superseding tap is guarded the same way a reload is (5.2): `expectedVersion` and the ledger. The manual `retry(slot)` and the `online` event still resend the held request with its key.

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

Rules (binding table of LLD 5 section 6.5, specialized):

| Outcome | Client action |
|---|---|
| `ok:true` | Discard the key, then apply `view` via `applyCommandResult` (4.2): a `leave` tombstone disposes the session inside the apply, so the intent is settled first. A `replay: true` is treated the same. The listener can also deliver that tombstone before the response (below) |
| `ok:false` | Definitive: copy for `reason` and `detail`; never auto-retry; discard key; side effects in section 9.4 |
| `RATE_LIMITED` | The slot is `limited` until `retryAfterMs` (1000 ms if the body has none) has passed; a send meanwhile gets the same rejection (remaining time) without a call |
| `aborted`, `unavailable`, `deadline-exceeded` | Backoff with the same key (timeout is 35 s client side on every callable, LLD 5 section 6.4) |
| `internal`, an unparseable response, any unrecognised code | The Functions web SDK reports a failed `fetch` as `internal` as well (conflict 7): if `navigator.onLine === false` use the full backoff schedule, else retry once after 1 s, then `still_trying`, keeping the key |
| `unauthenticated` | Refresh the App Check token and ID token once, retry with the same key. Again: probe App Check (a failure blocks); otherwise `failed` ("Please sign in again."), and a seat is probed (`onNotAuthorized` with no detail; a revoked one goes to `NeedsLink`). A host is never probed as a seat |
| `failed-precondition` + `CLIENT_OUTDATED` | Hard-block screen (section 8.5); no further calls; the other pending sends resolve `unconfirmed` |
| `invalid-argument` | Definitive client bug; no retry |
| `resource-exhausted` (`LIMIT_REACHED`) | Definitive: "This game has reached its limit." |
| `deleteGame` `NOT_FOUND` | Treated as success (LLD 3 section 6.4, LLD 5 table). Not a `command`; 5.7 (#51) |

When the retries are exhausted the promise stays pending until a definitive answer, a supersede, dispose or a hard block, so a screen drives its spinner from the slot state, not from the promise. Dispose and a hard block cancel every timer, resolve every pending send `unconfirmed` and ignore a late response. A session is disposed 30 s after the last `/g/:id*` route releases it (3.1), so that is as long as a retry loop lives; what was unsent or unconfirmed is then dropped without notice, and the next tap uses a new key, as after a reload.

One exception: a pending `leave` when the session becomes `departed`. The server writes the tombstone in the command's transaction, so the listener can deliver it before the callable answers. The player is out either way, so the intent key is removed, and the outcome follows the tombstone's reason. `left` is written only by the player's own leave, and `gone` is what a lobby leave leaves behind: `applied` (`replay: false`), the view showing the effect. A host removal in the lobby also reads `gone` and cannot be told apart; the end state and the follow-up are the same. `removed` means the host removed the player before the leave committed: `unconfirmed`, never success.

The 5.4 end-to-end specs send `startGame`, `removePlayer` and `leave` through the real callables and see the views change. The rest is proven with fake deps only: real error codes, the 35 s timeout, the App Check and ID token refresh and the listener-before-response ordering are unproven, and no step owns them yet.

An unknown outcome is **never** rendered as success (WC4): the UI reads "Couldn't confirm" until a view shows the effect (for example `you.yourSubmission` is set) or a definitive response arrives. A reload with an unresolved intent simply shows the current view; the user acts again with a new key, and `expectedVersion` plus the ledger keep that safe.

### 5.3 STALE and optimistic policy

- **Policy: no optimistic UI for game state (WC2).** The "submitted" state, the winner highlight and the round change appear only after a view is applied. Allowed purely local effects: selecting a card, typing a draft, a spinner on the confirm button, disabling a slot.
- **`STALE`** (LLD 5 section 6.2): do not resend. Keep the local selection if its card id still exists in the (re-delivered) hand or reveal list, otherwise clear it, show the toast "The round changed while you were choosing", and let the listener re-render. The command client only reports `rejected` and never resends; keeping or clearing the selection and showing the toast belong to the round screens (5.6, #50). If the selection disappears while the round and phase stay the same (a withdrawn card: a player left or the host passed judging, LLD 2 oq 8) the client clears it and shows the neutral toast "A card was withdrawn"; nothing marks whose card it was.
- **Multi-tab double submit.** Tab B's `confirmSubmission` after tab A's returns `ALREADY_SUBMITTED`, rendered as information ("You've already played this round"), then the view shows the submission.

## 6. Local-only state, drafts, offline, multi-tab

### 6.1 What is stored where (HLD 3.1)

| Item | Where | Key | Lifetime / on storage cleared |
|---|---|---|---|
| Firebase sessions | SDK IndexedDB, per named app | `game-{gameId}`, default | Gone: `NeedsLink` (seat), re-sign-in (host), new anonymous uid (spectator, local votes lost) |
| Rejoin secret + playerId | IndexedDB `dc/seats` | gameId | Powers "Copy my link" and silent `rejoin`. Gone: ask the host to reissue (R4) |
| Remembered games registry | IndexedDB `dc/games` | gameId: `{role, name?, lastOpenedAt, lastSeenResolved, lastWaitingOnMe, lastSeenAt, seenDepartures?}` (`seenDepartures`: dismissed leave notices' player ids, #126) | Cosmetic; host list rebuilt by `listGamesByHost`; seat entries rebuilt only via the link. A confirmed seat switch replaces `name` with the new player's (5.4) |
| Unconfirmed red-card or winner selection | memory + `sessionStorage` (`Services.tab`) | `dc.sel.{gameId}.{round.number}` = `{phase, id}` | Restored only for the same round and phase while `id` still exists; discarded when either changes (WC8); never sent anywhere |
| In-flight idempotency key | memory + `sessionStorage` | `dc.intent.{gameId}.{slot}` (LLD 5 section 6.3) | Cleared on definitive answer |
| Pending join key | `sessionStorage` only | `dc.join.pending` = `{key, target, displayName}` | The join `idempotencyKey` is a credential (a same-key replay can return the seat's custom token and rejoin secret until the seat's first sign-in, LLD 4, K-C). Minted once per join attempt (same target and name), reused for every retry, including after a tab reload or after the room code expired; deleted as soon as the join response is persisted (custom token signed in and `{secret, playerId}` written to IndexedDB `seats`), on a definitive rejection, or when "Keep this seat" cancels a join that would replace a held seat or host session. The registry `remember` write is cosmetic and best effort: a failure does not keep the key or count as a failed seat store. The join response's `rejoinUrl` is held in memory for the save-your-link sheet when storing the seat fails. `RATE_LIMITED` keeps it: the limit is applied before the join is looked at, so it says nothing about an earlier attempt. Never in `localStorage`, IndexedDB, route state, diagnostics or any log |
| Draft mirror | `localStorage` | `dc.draft.{gameId}` = `{red, green, baseSeq, base, dirty}` | Survives reloads; cleared on `finishWriting` ok (5.5), and by `clearGameLocal` on leave, removal and Gone (5.7) |
| Spectator votes | `localStorage` | `dc.votes.{gameId}` | Lost with storage; a new uid is a new vote (LLD 4 section 7). Cleared on leave, removal and Gone. Spectator voting is a weaker identity by design (a seated player can vote anonymously, including for their own card; People's Choice never affects scoring); UI copy stays neutral and does not claim one vote per person |
| Notification state | IndexedDB `dc/meta`, `dc-sw/receipts` | `deviceId` (128-bit, once per install), last registered token hash, `notif.off.{gameId}`, prompt dismissals, `missedNotices` | Gone: re-register on next opt-in |
| Host email for link completion | `localStorage` | `dc.hostEmail` (LLD 4) | Removed after completion |
| Sign-in link sends | `localStorage` | `dc.hostSends` = send times of the last hour (the 60 s and 5 per hour courtesy limits of 3.3) | Cosmetic; the server has its own limit |
| Theme | `localStorage` | `dc.theme` | Falls back to system |
| Reduce motion | `localStorage` | `dc.reduceMotion` = `on` or `off` (6.2, #158) | Absent or malformed reads as off; `useReducedMotion` ORs it with the system `prefers-reduced-motion` query |

All access goes through `lib/storage.ts`, which wraps every read and write in `try/catch` (storage can throw in private windows or be cleared) and makes every screen render correctly with empty storage. After a successful join the client calls `navigator.storage.persist()` and shows a one-time **"Save your personal link"** sheet (Copy, Share, Continue) because non-installed Safari can evict script-writable storage after 7 days of non-use (LLD 4 section 4.5).

**As built in 5.7** (#51, WC15): `clearGameLocal(gameId, local, session)` removes exactly `dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*` and `dc.intent.{gameId}.*` and nothing of another game. `session/cleanup.ts` then deletes the seat secret, the remembered-game entry, signs the named game app out, and clears its Firestore cache, each step guarded so one failure does not skip the rest. `GameSession` runs it once, after the `departed`/`gone` transition, a missing server view, or a revoked seat has disposed the session. **5.8** (#52) added the revoked case: it reads the stored seat; when it is absent or still holds this tab’s secret the full cleanup runs (seat, remembered game, sign-out, cache), and only a different (reissued) secret makes it forget just this tab’s secret and skip the shared sign-out/cache clear/record delete. Host sign-out (`signOutEverywhere`) and its cache-clearing clause remain unowned and unbuilt.

### 6.2 Selection and confirm (C1 interaction, "pick then confirm")

Selecting a card is local; **Confirm** is the only moment a command exists. The bar at the bottom of the screen always states what will happen ("Play 'Pizza'", "Pick 'The DMV' as the winner"). Changing the pick before Confirm is free. A selected card that disappears from the view (removed, withdrawn) is cleared and shows the neutral toast "A card was withdrawn"; a changed round or phase shows the STALE copy of section 5.3 instead. After a refresh the selection is restored from `sessionStorage` only if the round number matches and the id still exists.

**As built in 5.6** (#50): `screens/selection.ts` is the only writer of `dc.sel.*`. The value is `{phase, id}` under the round's key; a restore checks the phase and a live id, a malformed value reads as no selection, and a round or phase change makes the old key unreadable immediately (the phase/round guard) and it is deleted the next time that round's slot is reconciled; `clearGameLocal` removes all of them in 5.7. On `STALE` the hook keeps the selection when the id is still in the hand or reveal, clears it otherwise, shows the toast "The round changed while you were choosing", and never resends. When the selected id leaves the hand or reveal while the round and phase are unchanged, the hook clears it and shows the neutral toast "A card was withdrawn". The confirm spinner and disabled state come from `useCommand`/`useLocked`, never from the `send` promise. The result toast's seen marker is the registry's `lastSeenResolved` (written on Dismiss, only when a record exists); it is not a `sessionStorage` flag.

### 6.3 Draft sync (`saveDraft`, `draftSeq`)

State per game: `local` (what the editor shows), `base` (the last server draft applied, with `baseSeq = draftSeq`), `dirty`.

- **Boot.** The `localStorage` mirror's `local` paints first. A server region with a newer `draftSeq` than the mirror's `baseSeq` is then applied: a clean mirror adopts the server draft as is, a dirty one merges it with `merge3(mirrorBase, mirrorLocal, server)` so unsaved text is never dropped. An older or equal region never overwrites the mirror. Once a server view confirms the client (WC14), a still-dirty mirror schedules a save: a reload inside the debounce, or after a killed unload flush, therefore still reaches the server and can reach Finish.
- **Edits** update `local` and the `localStorage` mirror (throttled 300 ms). A save is scheduled **1.5 s after the last keystroke** (LLD 5 section 6.5), and flushed immediately on blur, on `visibilitychange` to hidden, on `pagehide`, and before `finishWriting`.
- **One in flight.** Saves are serialized (slot `draft`, no concurrency). `saveDraft` sends the full `{red, green}` arrays; texts are trimmed and empty rows are not sent. The draft store keeps the in-flight payload as `sent` (and `sentFrom = base`, the base it was built on). On `ok:true` with `draftSeq = s`: if `s > baseSeq` then `base := sent`, `baseSeq := s`; in all cases `dirty := local !== base` and `sent := null` (typing during the flight schedules another save). **A count-changing save returns no `draftSeq`** (the Store omits it when the aggregate version changed): the client keeps `sent` until the listener echo with `draftSeq > baseSeq` whose key-normalized draft equals `sent`, then advances `base`/`baseSeq` and clears `sent`. The response and its echo may arrive in either order and the second is a no-op; while `sent` is held, Finish counts the save as in flight.
- **Own echo during a flight.** The listener can deliver the snapshot of the client's own in-flight save before its response arrives. A snapshot with `draftSeq > baseSeq` whose draft equals `sent` (same normalized texts per color) while `sent !== null` is the echo, **not** a remote edit: `base := sent`, `baseSeq := draftSeq`, `local` is kept unchanged (later local edits are thereby rebased onto the sent draft), `dirty := local !== base`. The later response with the same `draftSeq` is then a no-op. (A remote edit that happens to equal `sent` is indistinguishable and harmless: the content is identical.)
- **Remote snapshot during a flight.** Any other snapshot with `draftSeq > baseSeq` that arrives while `sent !== null` is buffered (latest wins) and processed when the flight resolves, once the own save's `s` is known: if its `draftSeq > s` it is merged against `base = sent` as below; if its `draftSeq < s` our full-array save already overwrote it, so its changes are recovered with `local := merge3(sentFrom, local, remote)` while `base` stays `sent` and `baseSeq` stays `s`, and a new save is scheduled if `local !== base`.
- **Remote draft (another device or tab).** A snapshot with `draftSeq > baseSeq` (outside a flight, or released from the buffer) is merged three-way, treating each color as a set of normalized texts. The key mirrors the Engine's stored form: NFC, trim, collapse every whitespace run to one space, then a lowercase case fold (`toLowerCase()`) after the Engine `clean()` normalisation (`packages/engine/src/moderation/index.ts`); the web cannot import `@dc/engine` (LLD 0 P5), so `drafts/merge.ts` duplicates it and must follow any Engine change to `clean()`.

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

  Not dirty: adopt remote as is. Dirty: `local := merge3(base, local, remote)`, `base := remote`, `baseSeq := remote seq`, and save again. The editor caps a colour's rows at `you.writeTarget` (Add is disabled at the cap), so this screen cannot exceed it; a server `INVALID_ARGUMENT` remains the authority. **Dirty** compares the sendable form (trimmed, empty rows dropped) by the same key, so the server-clean draft equals the local spelling that produced it.
- **Stale server regions never win:** `applyDraftRegion` ignores any `draftSeq` below the one applied (WC9).
- **`CONTENT_REJECTED` on a save.** The rejection names no card (conflict 8). The client diffs `local` against `base` and flags the cards changed since the last accepted save ("This word isn't allowed in this game" for `PROFANITY`), leaves the server draft untouched and keeps `dirty`. Client-side hints (empty, 80 code points) use `TEXT_LIMITS` from contracts (conflict 5); the server stays the authority.
- **"Cards still to write".** The authoritative figure is `you.cardsLeft` (server, per LLD 1 section 9.5; the client never derives it, LLD 0 oq 5). For others, the figures come from `players[].progress` (#132: each writer's saved count and their own target, counts only, LLD 2 4.2), shown red only as "Name: 4 of 10 red"; the client never computes them from `writeCounts` and `cardsLeft`, because a late joiner's target differs. The screen writes red only, as built in 5.13 (#137): one red list whose heading reads "Red cards (6 of 10 written)" against `you.writeTarget` as typing feedback, and a header line "Still to go: 4 red" from `you.cardsLeft`. There is no green field, list, count or tab: a pack supplies the green deck, so `writeTarget.green` is 0 and is never read. Under the heading, two short muted lines explain the card types as built in #124, with `docs/gameplay.md` as the source for the types: "Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV"." and "Green cards are adjectives or adjective phrases from the pack. For example, "Sticky".". A game started before 5.11 still has a green target: the screen shows the unsupported state ("This game predates the card pack and can't be finished here. The host must end it.") rather than a green field (section 7.2). The line updates after each accepted save (the aggregate mirror changes only when counts change, LLD 1 section 4.1). **A full draft is not a finished one (as built in #124).** While Finish is available (`you.cardsLeft` is `{0, 0}`, nothing is dirty and no save is in flight), a plain paragraph (not a live region; the save state's `role="status"` and the late joiner banner's are left alone) says "All your cards are written. Saving doesn't finish writing: tap Finish writing when you're ready." It is absent while red cards remain, while a local edit is dirty or a save is in flight, and once the view is `ready`. Review ruling: the prompt follows Finish rather than `you.cardsLeft.red === 0` alone, so it cannot contradict a dirty local count. **Finish** is enabled only when `you.cardsLeft` is `{0, 0}`, nothing is dirty and no save is in flight; on tap the client flushes first, then sends `finishWriting`. After it, the view is `ready` and the player's own cards are not shown back (LLD 2 section 5.3).
- **Examples.** "Need ideas?" shows prompts from the bundled `prompts.ts` (about 30 red examples, shuffled locally; display only, no game state). The set is red-only as built in 5.13 (#137): a pack supplies every green card, so `pickPrompts` has no green pool and the module exports only `RED_PROMPTS`.

**As built in 5.7** (#51): when the game is already `gone` or `departed` at unmount, the draft store persists nothing on unmount and disposes with `persist: false`, so WC15's cleared mirror cannot be written back by a Write screen unmounting after the tombstone.

### 6.4 Offline, reconnect, multi-tab, multi-device

| Situation | Behavior |
|---|---|
| Offline open | Precached shell loads; Firestore cache paints the last view, chip "Saved copy", commands disabled until a server snapshot (WC14); History from cache; "Copy my link" works; drafts editable and mirrored locally |
| Offline command | Not queued across reloads. A tap while offline starts the retry loop; the UI says "Waiting for a connection. Not played yet." The loop lasts while the game session is held (the `/g/:id*` routes plus 30 s, section 3.1) and restarts on `online`; the same key and frozen `expectedVersion` make it safe. After that the intent is dropped, and the next tap uses a new key, as after a reload (5.2) |
| Reconnect | `online` triggers: poll, draft flush, intent resume, token refresh |
| Two tabs, same seat | One Firestore cache and listener fan-out via the multi-tab manager; each tab has its own selection (sessionStorage) and its own command client. Races end as `ALREADY_SUBMITTED` or `STALE`. Push registration and the `receipts` write are serialized with `navigator.locks` |
| Two devices, same seat (rejoin link) | Independent sessions on one uid and one view doc; both receive every snapshot; each registers its own `deviceId` for push (LLD 6, up to 5); a host reissue kills both (they land in `NeedsLink`); drafts converge via `draftSeq` and `merge3` |
| Host on several devices | Same as seat, default app |

**As built in 5.8** (#52): a reconnect (`online`) flushes a dirty, idle draft through the same debounced store and key, while `GameSession` polls and resumes an in-flight intent. The store's one-in-flight guard makes a second online event a no-op, and a failed flush keeps the mirror. `e2e/offline.spec.ts` proves the precached shell loads with the browser offline, the Firestore cache paints the last view with the chip and commands disabled until a server answer, reconnect enables them and flushes a dirty draft (a reload with the local mirror removed shows the server copy), a held command resumes on `online` and leaves one submission in the view, and two tabs on one seat converge on one submitted card with the loser's `ALREADY_SUBMITTED` info. The `navigator.locks` serialization is still M7.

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

The **round result** is not a turn: when `view.resolved > registry.lastSeenResolved` (and the round doc is loaded) a `ResultPanel` is shown as a non-modal **fixed bottom toast** over the next round screen (or inline inside `over`, which has no next screen), dismissible, and `lastSeenResolved` is updated on dismissal.

**As built (#129): why the game is paused.** `PauseReason` (`screens/roundUi.tsx`) renders from the view's `pause` alone (LLD 2 4.2): "Waiting for 1 more player" or "Waiting for {n} more players" (`pause.needOne`, `pause.needMany`), then the resume line for the cause: `too_few_active` "The game picks up again once enough players have joined and finished writing. The host can also end it.", `too_few_seated` "You can keep writing. Play starts once enough players have joined and everyone has finished. The host can also end it." on Write only, and on Ready (the player has finished writing), Paused and the Board (spectators, the unseated host, who write nothing): each screen passes `writer`, true on Write and false elsewhere (cross-step review of #129) "Play starts once enough players have joined and everyone has finished writing. The host can also end it." (`pause.resumeSeatedWatch`, review of #129); an unknown cause from a newer server gets the count and no resume line. In a PLAYING pause the seats with status `writing` are late joiners: when they cover `needed`, the count line becomes "Waiting for Sam to finish writing" ("Sam and Kim", "Sam, Kim and Lee"; `pause.waitingWriters` with `pause.namesTwo`/`pause.namesMany`), because recovery deals them in as soon as they are ready; otherwise the count stays and each is named ("Sam is still writing"). The viewer's own seat is never one of the writers named: a late joiner who is the only one still writing, when that covers `needed`, reads "Waiting for you to finish writing" (`pause.waitingYou`; the seat CLI's `--brief` says the same; cross-step review of #129). It is a plain paragraph, not a live region. Paused, the Board, Write and Ready render it; it shows nothing when `pause` is null. Paused adds the host's console link (table above). `round.paused` is "Game paused". No push is sent when a pause begins (LLD 1 8.1).

**As built (#132): per-player writing progress.** `screens/roundUi.tsx` gains `stillWriting(view, exclude?)`, the seats with non-null `players[].cardsLeft` in join order (on rev 6 exactly the seats with `progress`), and `WritingList`, one row per writer from `progress.line` "{name}: {saved} of {target} red", or `progress.left` "{name}: {red} red to go" from `cardsLeft` when `progress` is null. Write shows an "Others writing" heading and list (`write.othersTitle`) for every other writer, below the editor; Ready lists `stillWriting(view)` under "Still to write" instead of mapping `waitingOn`, which in PLAYING also holds submitters and the judge, so a late joiner no longer sees them as "0 red to go". `progress.line` and `progress.left` replace `ready.left`. Red only, since writing is red-only since 5.11; green counts stay in the view for pre-5.11 games but are not shown. A doc stored before rev 6 has no `progress`; the loose schema reads it as null, so both screens list the writers from `cardsLeft` as "Name: 6 red to go" until the next command that changes the aggregate rewrites the doc; Ready never says "Everyone else is ready." while a writer remains (review 4867879739). Board and the host console receive `progress` in the view but render nothing new. Tests: `Write.test.tsx` and `Ready.test.tsx` (#132 blocks), `viewSemantics.test.ts` W4.

**As built (#126): the leave notice.** When a player leaves or is removed mid-round, `GameBody` shows `DepartureNotice` (`screens/DepartureNotice.tsx`) under the command notice: one `Toast` per player whose `players[].departure.round` equals `view.round.number` (LLD 2 4.2), in `players[]` order, on every screen with an open round, for players, the host and spectators (the Board) alike. The viewer's own seat is skipped: an unseated host who removed or left their own seat mid-round stays on a live host view and gets no notice or announcement about themselves (review of #126, `departureNotice.test.tsx` W4). The copy is one of four keys in `i18n/en.ts`: `round.departed.left` "<name> left", `round.departed.leftWithdrawn` "<name> left; their card was withdrawn", `round.departed.removed` "<name> was removed", `round.departed.removedWithdrawn` "<name> was removed; their card was withdrawn"; the name comes from `players[]`, never card text or ids (§7.4). `game/departures.ts` is the pure selection, shared with `announce.ts`. A void keeps the round number, so the notice survives it; a new round number hides it. Dismiss adds the id to the registry's `seenDepartures` (`registry.markSeenDeparture`, which never creates a record), so a reload does not replay it; a spectator with no record dismisses for the session only. The notice is hidden until that registry read settles. `cleanupGame` deletes the record, and the seen ids with it (WC15). The toast is not a live region (`Toast announced`): the one `LiveRegion` says the line once (§9.2). The judge change itself shows through `round.judgeId`, and a void has no line of its own (as for `passJudging`). The seat CLI's `view --brief` prints the same line in the same words for the open round, skipping the seat's own (resolved, #131: `scripts/playtest-brief.ts`, B4).

**As built (#123):** a JUDGING non-judge is `judge_wait` and maps straight to `judgingWait`; `wait` stays for the SUBMITTING judge (`judgeWait`) and the no-round fallback (`judgingWait`), so `screenFor` still reads `isJudge` only for `wait`.

**As built in 5.6** (#50): `GameBody` mounts the result over `hand`, `submitted`, `judgeWait`, `judgeReveal`, `judgingWait`, `sitOut`, `paused` and `board`; `Over` mounts its own copy for the last resolved round. The result stays hidden until the registry read settles, shows a skeleton until `rounds/{resolved}` arrives, and writes `Services.registry.markSeenResolved` on Dismiss. A spectator with no registry record still sees it, but Dismissal updates no record and creates none.

**As built in the M5 playtest pass** (#115): the default is a fixed, viewport-bottom toast (`fixed inset-x-0 bottom-0 z-40`, `max-h-[min(45dvh,22rem)]` with the panel itself scrolling) rendered after the screen's `<main>`. The wrapper is `pointer-events-none` and the panel is `pointer-events-auto`, so only the panel blocks taps; the skeleton stays `pointer-events-none` because it has no controls. The bottom inset is the **measured** distance from the viewport edge to the confirm bar's top — its height plus the screen's bottom padding — because `GameBody` watches `[data-confirm-bar]` with a `ResizeObserver`, re-queries it on the screen key, and passes 0 when the screen has none; a wrapped confirm label or a slot status line cannot be covered. The layer's padding is `max(env(safe-area-inset-bottom), 12px, inset)`, which also holds a bar-less screen off the edge. The `max-h` cap is what keeps the toast clear of the green card. The winner line always shows; "Also played" and "Sat out" share one native `<details>` with a scroll-capped body, closed by default and closed again by a newer `resolved` through controlled state, not a remount, so focus is not dropped. Dismiss is a sticky footer of the scrolling panel, so opening the disclosure cannot push it below the fold. There is no timer and no auto-dismiss: the toast stays until Dismiss or a newer `resolved` replaces it. `Over` passes `variant="inline"` and keeps the full result in flow, with no disclosure. The toast is `role="region"` with the neutral label "Round result" (no card text or ids in an `aria-label`, §7.4) and is **not** an `aria-live` region: the one `LiveRegion` announces the new result (§9.2). Dismiss is the existing 44 px ghost button, a native `<button>` (Enter/Space activate it), and there is no global Escape handler, so it cannot compete with the native dialog cancel.

### 7.1a Table scene contract

The table is the live view of the game: seats around a shared table, the green card, a central pool of played cards. This section is the contract for every scene, every motion and every skip rule (#155, decisions #144, #145, #147). The visual reference is the screenshot in issue #53; where it and this section disagree, the LLD wins. Everything here derives from public fields of LLD 2 section 4.2, the #144 whitelist: `phase`, `round.number`, `round.green`, `round.submittedBy`, `round.reveal`, `round.judgeId`, `players[].score`, `players[].progress`, `players[].cardsLeft`, `players[].departure`, `players[].status`, `players[].joinOrder`, `players[].name`, `players[].id`, `resolved`, `target`, `waitingOn`, `pause`, `paused`, plus the viewer's own `you.hand`, `you.yourSubmission` and `you.turn`. This step adds exactly these named fields, all in LLD 2 section 4.2: `audience`, `round.phase`, `winnerId`, `version`, `players[].isHost`, `awards`; and one read outside the view, `rounds/{resolved}` (the `RoundDoc` of LLD 2 section 7, which exists only after `pickWinner`, so it carries no anonymity risk). A motion plan never reads another seat's hand, a draft, an owner of a pending card or any field outside this list. `players[].talk` (the table-talk bubble, #147) is not in the view yet: the server and web halves are 6.10 and 6.11, and until then the bubble falls back to public status. The scenes map onto the screens of section 7.2 and `screenFor` (7.1); they add no screen and no command.

#### Scenes

Scenes are layers over one base scene, not exclusive states. The base scene is exactly one of lobby (`phase` LOBBY), writing (`phase` WRITING), submitting or judging (`phase` PLAYING, by `round.phase`), or over (`phase` FINISHED or ENDED). Pause (`paused`), departure (a seat with `players[].departure`), spectator (`audience`) and result (`resolved` rose in this view) are layers drawn over whichever base scene applies. When one view carries both, the layer's motion plays first and the base scene's motion after it, in the step order of Timing.

#### Scene: lobby

Base scene, `phase` LOBBY. Seats appear in `joinOrder` as players join; each shows avatar, `players[].name`, the host marker and status text. The green and pool areas are empty. A new seat arrives with a 250 ms fade (no flight). Start and settings stay in the lobby screen of 7.2.

#### Scene: writing

Base scene, `phase` WRITING, or a late joiner in PLAYING with status `writing`. Each writing seat shows "writing N of 10" from `players[].progress` (saved over target, red counts only) and a meter. No cards are on the table. The viewer's own draft region is the writing screen of 7.2.

#### Scene: submitting

Base scene, `round.phase` SUBMITTING. The green card is face up in the centre, the judge seat wears the judge badge and shows "thinking", and each id in `round.submittedBy` has sent one face-down card to the central pool. The hand is shown only for the viewer's own `you.hand`; every other seat shows no hand at all, only its avatar, name and status.

#### Scene: judging

Base scene, `round.phase` JUDGING. The pool is rebuilt and its cards flip face up in `round.reveal` order (see Transitions). There is no seat link between a card and a seat: the pool has no seat slots and cards sit in reveal order only. The judge picks; non-judges read. Pending cards carry no owner for anyone, including the judge and the host (WC5).

#### Scene: result

A layer, drawn when `resolved` has risen. The winning card lifts and scores tick. The card is the one whose `submissionId` equals `winnerCardId` of `rounds/{resolved}`, taken from the previous view's `round.reveal`. The winning seat is the one seat, among seats present in both views, whose `players[].score` rose when `resolved` rose; scores can fall when a player leaves (their points leave with them, gameplay.md), so a fall is never read as a win. Before the round doc has loaded the lift is skipped (the score tick and the announcement still play); when there is no previous view (a reconnect or a cached snapshot) the end state is shown with no lift. FINISHED also carries `winnerId`.

#### Scene: pause

A layer, `paused` true. The table dims by an opacity change only, the queue finishes instantly, and the reason line comes from `pause` (section 7.2, #129). Seats keep their slots. Resuming plays the plan for the new view as usual.

#### Scene: departure

A layer. A seat whose `players[].departure` becomes non-null greys out in place and says "Left" or "Removed" (from `players[].status`) and, when `departure.withdrawn` is true, "card withdrawn"; the announcement copy is the `round.departed.*` keys of `game/departures.ts`. The seat keeps its slot (see Slots) until a late joiner displaces it. A withdrawn card leaves the pool, or the reveal, in the same view: it dissolves in place and never travels toward any seat. A departed viewer sees the Departed screen of 7.2 instead of the table.

#### Scene: over

Base scene, `phase` FINISHED or ENDED. On the view where `phase` becomes FINISHED the final `resolved` plan plays first (the last winner lift and score tick), then the table folds into the podium and the final scores from `players[].score`, `winnerId`, `awards` and `target`. ENDED has no winner and folds directly. After the fold no card motion plays.

#### Scene: spectator

A layer, `audience` spectator, or host outside LOBBY. The same table with a "Spectating" banner, no hand, and the privacy mask: public status only. A spectator or unseated host uses viewer slot 0 for layout. Spectating disabled shows the 7.2 copy, not a table.

#### Seat model

- **Avatar.** A deterministic sprite chosen from `players[].id` (never from the name or any private value), drawn from a curated palette where every foreground/background pair is contrast-checked at 4.5:1 for text and 3:1 for graphics (contrast verified in 6.2 by unit tests against the stylesheet, and by axe in 6.9; see As built, 6.2).
- **Seat contents.** Avatar, `players[].name`, `players[].score` and status text from `players[].status`. Colour and motion are never the only signal.
- **The #145 mask.** While writing a seat shows "writing N of 10" from `players[].progress`, never counts of other kinds; once it has played, a face-down card; the judge shows "thinking"; a departed seat is faded. There is no idle animation anywhere on the table: a seat moves only in a plan.
- **The #147 bubble.** A seat's bubble shows its public status text. Table talk (`players[].talk`) replaces it when 6.10 and 6.11 land, and it clears when the next round opens.
- **Judge.** A badge on the seat named by `round.judgeId`, with the text "Judge". The judge is not a different seat shape.
- **Host.** The host marker comes from `players[].isHost`.
- **Spectator banner.** "Spectating" under the header.
- **Privacy mask.** Seats show public status only: never a hand, a draft text, a card owner for a pending play, or a push or notification state.
- **Order.** Reading order is `players[]` order, which is `joinOrder`.

#### Slots

Slot identity is a pure function of the current view's `players[]`, so a live client and a reloaded one agree.

- **Assignment.** Take `players[]` in `joinOrder`. The first 10 take slots 0 to 9 in that order. Each later entry takes the slot of the departed holder with the lowest `departure.round` (a null round counts as 0; tie: lowest `joinOrder`) among holders not already displaced, and that holder is displaced. The join cap (seated at 10 or more is ROOM_FULL, LLD 1 `join` guard) guarantees such a holder exists whenever an eleventh or later entry exists. A displaced record stays in `players[]` but is excluded from the table; its score left with it (a leaver's points leave with them, gameplay.md), so nothing about it is drawn.
- **Limits, stated plainly.** The rule uses current data only. If a seat departs after a joiner took another departed seat's slot, a tie-break on current data can differ from what a live client first drew, and the displaced holder could change; this is rare (it needs two departures in the same round with all 10 slots used) and the table redraws from the current view. Lobby leavers are removed from `players[]`, so slots in the lobby follow the current list and later seats move up. If 6.2 finds these limits unacceptable, the alternative is a stable server-exposed `slot` field (an LLD 2 and LLD 1 change; not made here).
- **N.** N is the number of occupied slots: seated players plus departed seats not yet displaced. Occupied slots are exactly 0 to N-1. Displacement keeps N, a departure keeps N, a join raises N.
- **Late joiner.** A new late seat shows "dealt in next round" and receives no cards until the next round.
- **Layout.** Coordinates are percent of the table box, x to the right and y down. Every list below runs clockwise from the viewer: first the viewer, then left, top, right. The seat in slot s sits at list position (s - viewerSlot) mod N, so the viewer is always list position 0, and list position 0 has the maximum y of its list (ties allowed). A spectator or unseated host uses viewerSlot 0. A 6.2 unit test asserts the maximum-y, distinct-positions and in-bounds properties for every N from 3 to 10, both orientations and every viewerSlot.
- **N changes.** Slot identity never changes. Existing seats glide once, 250 ms, only when a join raises N (and, in the lobby only, when a leaver lowers it); a departure or a displacement never glides (the departed seat fades out and the joiner fades in at its slot). Reduced motion jumps.
- **3 seats:** (50,86) (14,30) (86,30)
- **4 seats:** (50,86) (12,50) (50,14) (88,50)
- **10 seats, landscape:** (50,84) (30,84) (10,84) (10,16) (30,16) (50,16) (70,16) (90,16) (90,84) (70,84)
- **10 seats, portrait (390x844):** (14,88) (14,69) (14,50) (14,31) (14,12) (86,12) (86,31) (86,50) (86,69) (86,88)
- **5 and 6 seats** (both orientations) sit on an ellipse: position k of N is x = round(50 - 38 sin(2 pi k / N)), y = round(50 + 36 cos(2 pi k / N)).
- **7 to 9 seats** take entries of the 10-seat list of the same orientation: position k of N is entry floor(10 k / N), so the viewer stays at entry 0.

#### As built in 6.2 (#158)

- **Where.** `apps/web/src/table/`. `slots.ts` is pure (`assignSlots`, `seatPositions`, `layoutFor`, `viewerSlotOf`, the seat and table box sizes). `selectTable.ts` is the only reader of the view under `table/` and returns a `TableModel` (base scene, active layers, seats in slot order with `played`, `viewerSlot`, `n`, judge, target, resolved, round number and phase); `guard.test.ts` fails if any other file there names a private field or imports the view contract, with a planted-read negative control. `sprite.ts` (`PALETTE`, `spriteFor(id)`), `Avatar.tsx` (inline `aria-hidden` SVG), `Seat.tsx`, `seatCaption.ts` (all copy through `t()`; 6.4 extends the writing case, 6.10 and 6.11 replace the line with table talk) and `TableScene.tsx`.
- **Mount.** `GameBody` wraps the live screens (lobby, write, ready, hand, submitted, judgeWait, judgeReveal, judgingWait, sitOut, paused, board, over) in `<TableScene>`; the loading skeleton, `departed`, `unknown` and a disabled spectator doc get no table. The scene root is a `div` grid, not a landmark, so each screen keeps its one `<main>`; `TableContext` (in `ui/`) makes `Screen` drop `min-h-dvh` inside it. `GameBody` always mounts `TableScene` (with `table` false for the loading skeleton, `departed`, `unknown` and a disabled spectator doc), whose wrappers become `display: contents` when there is no table, so the scene wrapper is one element across screen keys; a screen component of one type keeps its state and focus when only the table around it appears or goes (different screens still remount, as they are different components). DOM order is the reading order (header slot, felt, screen, "Spectating" banner, then the seats `<ol aria-label="Seats at the table">` (not "Players", which is the lobby roster's name and the e2e `expectPlayers` contract; seat nameplates use `data-seat-name`, not `data-name`)); the grid rows place them visually. The felt is `aria-hidden` with empty `data-area="green"` and `data-area="pool"` (6.5, 6.7). `data-layer="pause|departure|result"` are inert hidden elements with `data-active`; `result` is never active until 6.7.
- **Orientation rule and layout.** Seats always use the portrait coordinate lists, in a 40 rem (640 px) tall table box; the landscape lists above are kept as the contract (and tested) but unused by the shell. The seat is 92 by 120 px (border and padding, a three-badge column, name, score and a caption of up to three 13 px lines, summed in `SEAT_LINES_PX`) and at most 22% of the box wide (`min(5.75rem, 22%)`, one `seatWidthCss()` that `Seat` uses and the geometry test parses), so the 12% and 88% side seats of a 4-seat table fit a 360 px phone. CSS `orientation: landscape` moves the table into a 22.5 rem column to the right of the screen (`landscape:grid-cols-[minmax(0,1fr)_22.5rem]`, header and banner spanning both), so the screen's first block starts under the header. Why: at 1280x720 a table above the screen (even the 288 px landscape box tried first) put the green card under the #115 result toast. Measured in Chromium with the real `GameBody` and fixtures at 1280x720 (`MEASURED_1280x720` in `slots.ts`): header 68 px; with the table above, screen top 372 and green card 476 to 564, the toast (214 px tall) at 422 to 636; with the table beside, green card 172 to 260, clear of the toast, and the table 68 to 708 inside the 720 px viewport. At 390x844 the green card is 812 to 900 under a toast at 546 to 760 (uncovered, but only 32 px above the fold; 6.5 moves the green card onto the felt). The geometry test checks N 3 to 10 and every viewer slot for no overlap and nothing outside the box at box widths 390, 360, 768 and the 360 px column. The layout assumes phone and desktop viewports; a landscape phone is a known limit, for 6.12.
- **Seat.** Name, score ("Score {n}"), the status caption, "Judge", "Leader" (#159) and "Host" badges as text, stacked in a column beside a 24 px avatar so all three fit even at the 79 px seat of a 360 px phone, a ring and a hidden "(you)" for the viewer; a departed seat fades its avatar only, so its text keeps full contrast. There is no animation, idle or otherwise.
- **Slots.** Accepted limits unchanged: the pure function of current data is kept and no server `slot` field is added. The lowest-round tie-break is realised by a stable sort over holders in `joinOrder`. A lobby of 1 or 2 seats uses (50,86), or (50,86) then (50,14): an extension of the lists above, which start at 3.
- **Reduced motion.** `table/useReducedMotion.ts` is the only code that queries `(prefers-reduced-motion: reduce)` and, through `lib/reduceMotion.ts`, the only reader of `dc.reduceMotion`; it returns the OR. 6.6 and 6.7 call it. The Me control writes the key; it drives scripted motion only, since CSS motion already follows the media query through `motion-safe:`.
- **Contrast.** `table/sprite.test.ts` reads the stylesheet: seat text (`fg`, `muted`) is at least 4.5:1 on `--color-seat` in light and dark, every palette foreground is at least 4.5:1 on its background, and every palette background is at least 3:1 on the seat surface in both schemes. The system-dark block must equal the explicit dark block for the table tokens. Axe on computed colours runs once in `e2e/table-scene.spec.ts` (four seats, both viewports, both schemes); the walk across every phase and N is 6.9.
- **Not proven in 6.2.** Motion (6.6, 6.7); lobby, pause, departure and over scene detail and layer visuals (6.8); the full accessibility walk and axe at every N (6.9); the standings HUD (6.3, built in #159); the real-phone 10-seat fit and feel (6.12); table talk (6.10, 6.11). The geometry test is arithmetic on the constants, not a browser layout.

#### As built in 6.4 (#160)

- **Caption.** `seatCaption` reads `progress` alone while the base is `writing`: a writing seat says "Writing {saved} of {target}" from the **red** counts (green is 0 in a pack game), a seat with null `progress` (a rev-5 doc) says plain "Writing", and a `ready` seat says "Finished writing" with an `aria-hidden` check glyph before the text (the state is text, never the glyph or colour). `table.ready` is gone from the catalogue; new keys `table.writingCount`, `table.finished`, `table.meterName`. A late joiner (status `writing` in PLAYING) keeps "Dealt in next round" and no meter. Every seat, the viewer's included, shows the server's `progress`, never the local draft, so it lags typing by a save.
- **Meter.** `Seat` draws a `role="meter"` (`aria-valuemin` 0, `aria-valuemax` the red target, `aria-valuenow` the saved red count, name "{seat}: cards written") only on a `writing` seat with non-null `progress` in the writing base; absent when finished, departed, in other bases and for a late joiner. The caption and meter share one 39 px slot (`SEAT_LINES_PX.caption`): the caption clamps to two 13 px lines while a meter is shown, and `METER_PX` (6 px plus a 2 px gap) completes 26 + 6 + 2 = 34 px, so `SEAT_PX` and the 10-seat spacing are unchanged. No transition: the fill width jumps; motion is 6.6.
- **Unchanged.** "Others writing" (Write) and "Still to write" (Ready) keep their lists and the rev-5 "n red to go" fallback, beside the seat counts. The primer is the same props-free component, above the red list, now inside the scene. The meter fill uses the muted token with a muted border; axe on it runs at the slice gate (W10), not at the step gate.
- **Not proven in 6.4.** Meter motion (6.6); axe at every N and phase and the 4-seat 390x844 light and dark scan (W10, slice gate; 6.9 for the walk); phone feel and the real 10-seat fit (6.12); table talk replacing the caption (6.10, 6.11). W9 is arithmetic on the constants, not a browser layout.

#### Transitions

Every motion has a row. Reads names only fields of the whitelist above, as tokens and nothing else. A plan is computed from the previous and the new view and plays no motion the new view does not show.

| Motion | Trigger | Reads | Duration and easing |
|---|---|---|---|
| Green flip | `round.number` rises and `round.green` changes | `round.number`, `round.green` | 400 ms, ease-in-out |
| Deal | the viewer's hand gains cards | `you.hand` | 80 ms stagger, 240 ms flight, ease-out, capped at 7 cards |
| Seat to pool | `round.submittedBy` grows | `round.submittedBy`, `players[].joinOrder` | 60 ms stagger, 300 ms flight, ease-out; ids arriving in one diff fly in `joinOrder` |
| Pool rebuild | `round.phase` becomes JUDGING | `round.phase`, `round.reveal` | 0 ms: no motion, the pool is replaced |
| Reveal flip | `round.reveal` appears | `round.reveal` | 120 ms stagger, 300 ms each, ease-in-out, in `reveal` order |
| Winner lift | `resolved` rises | `resolved`, `round.reveal`, `rounds/{resolved}` | 500 ms, ease-out |
| Score tick | `players[].score` changes | `players[].score`, `resolved` | 250 ms |
| Writing meter | `players[].progress` grows | `players[].progress`, `players[].id` | 200 ms |
| Round-phase crossfade | `round.phase` changes | `round.phase`, `phase` | 250 ms crossfade |
| Scene change | `phase` changes | `phase` | 250 ms crossfade |
| Withdrawn card dissolve | a departure with `departure.withdrawn` and `round.submittedBy` or `round.reveal` shrinks | `players[].departure`, `round.submittedBy`, `round.reveal` | 250 ms fade in place, never toward a seat |
| Seat departure fade | `players[].departure` becomes non-null | `players[].departure`, `players[].status` | 250 ms fade |
| Lobby seat fade | `players[]` gains a seat in LOBBY | `players[].id`, `phase` | 250 ms fade |
| N glide | a join raises the occupied-slot count | `players[].joinOrder`, `players[].status` | 250 ms glide, ease-out |
| Pause dim | `paused` changes | `paused`, `pause` | 250 ms opacity |
| Over fold | `phase` becomes FINISHED or ENDED | `phase`, `winnerId`, `awards`, `players[].score`, `target` | 400 ms, after the final result plan |

**Anonymity (the pool).** Plays are anonymous. A face-down card flies from its seat to a seat-less central pool, in real submission order as far as it is observable (`round.submittedBy` is sorted by `joinOrder`, not by time, PJ6, so order is observable only across successive views; ids arriving in one diff fly in `joinOrder`). On the SUBMITTING to JUDGING transition the pool is rebuilt: face-down cards are interchangeable, so no node or key from the arrival is reused and no position carries over from arrival order. The reveal flips are keyed only by `submissionId`, in `reveal` order, with no seat link, so no seat is ever paired with a card before `pickWinner`. The #144 ruling that cards fly in from seats in real submission order while the reveal uses `revealOrder` is paired with a test in 6.7 that the two do not correlate (arrival order against reveal order). The dissolve of a withdrawn card is in place for the same reason: the pairing is derivable from the diff, so the animation must not draw it.

#### Timing

- **Ordering key.** The queue is ordered by the pair (`version`, `viewsRev`) lexicographically, the rule of section 4.2. A newer view finishes the current motion instantly (jump to its end state) and starts the plan for the new view. Never queue: no backlog, no replay of intermediate views. An equal pair re-applied (a command response and its snapshot at the same `version`) plays no plan, and a lower pair is dropped. A rebuild at the same `version` and a higher `viewsRev` is a new view whose plan is empty unless a field changed.
- **First view.** The first applied view and a cached "Saved copy" snapshot have no previous view, so `planMotion(null, view)` is empty: the end state is shown at once.
- **Parallel and sequence.** Within one step, motions run in parallel, each with its own stagger. A plan is its steps in this fixed order, in sequence: (1) departure (dissolve and fade, 250 ms), (2) scene (crossfades, glide and dim, 250 ms), (3) result (winner lift 500 ms then score tick 250 ms, 750 ms), (4) green flip (400 ms), (5) deal (6 x 80 + 240 = 720 ms at most), (6) seat to pool (8 x 60 + 300 = 780 ms at most), (7) reveal (8 x 120 + 300 = 1260 ms at most), (8) over fold (400 ms). A step lasts the longest of its motions (delay plus duration); a plan lasts the sum of its steps.
- **Cap.** If a plan lasts more than 1800 ms, every delay and duration in it is multiplied by 1800 / plan length, so the plan lasts exactly 1800 ms; otherwise nothing changes. The worst case, result plus green flip plus deal, lasts 750 + 400 + 720 = 1870 ms and compresses by 0.963. 6.6 tests this rule on `planMotion` output.
- **Easing.** Arrivals use ease-out, `cubic-bezier(.2,.7,.2,1)`; flips use ease-in-out.
- **Reads.** A plan is a pure function of two views and the round doc, so it is tested without a DOM (`planMotion`, 6.6).
- **Deviation from 9.1.** The 9.1 motion bullet's 120 to 200 ms applies to UI transitions (buttons, sheets, focus); the table scale in this section is deliberately longer, and 9.1 says so.

#### Skip

- **`prefers-reduced-motion`** and a per-device "Reduce motion" setting (in Me, stored locally) both finish every plan at once: the end state is shown with no flight, flip or stagger.
- **Tap or key.** A capture-phase `pointerdown` (and `keydown`) on the scene root, and on the confirm bar, finishes the queue and never calls `preventDefault`. The header is outside the scene root and does not skip.
- **Nothing moves under the finger.** The interactive hand and reveal cards are always in their final layout boxes; a flight is drawn on an `aria-hidden` visual layer. Finishing the queue on `pointerdown` therefore never moves a tap target, so the click lands on the card the user touched.
- **Nothing by motion alone.** No row of the transition table conveys state by motion alone. Under reduced motion the end state is shown plus the announcement below.

#### Accessibility

No-fallback: the table needs no canvas to be usable.

- **DOM first.** Seats, names, scores, the hand, the reveal and the controls are semantic HTML. Canvas or SVG is decorative and `aria-hidden`.
- **Keyboard order.** Header, standings, green card, pool or reveal, hand, confirm bar, seats last. Roving tabindex in hands and reveal lists (9.2).
- **Reading order.** Green card, then who has played (a list in `joinOrder`, never aligned with pool cards), then the reveal in `reveal` order, then the hand.
- **Announcements.** The table adds no copy of its own. The one polite line is the one of 9.2 as built in `game/announce.ts`, produced from the same previous and next views: each new leaver once, leave line first (`round.departed.*`); then "It's your turn." plus the screen's line when the viewer newly becomes waited on; then "Round N is in." for a new `resolved`. The parts are joined in that priority order in one line. Own actions, plain snapshots and the first view announce nothing. Motion never replaces or repeats the line, and the line never names an owner for a pending card.
- **Focus.** Motion never moves focus. Own-action screen changes follow the 9.2 rule; remote updates only announce.
- **Not proven here.** The axe and contrast walk (6.2, 6.9) and screen-reader behaviour (6.9).

### 7.2 Screen and flow inventory

Field names are LLD 2 section 4.2. The table scenes and their motions for these screens are section 7.1a; as built in 6.2 (#158) every live screen below except the loading skeleton, Departed, unknown and a disabled spectator doc renders inside `TableScene`, and Me gains a "Reduce motion" toggle beside the theme control (`dc.reduceMotion`, section 6.1). "Cmds" are client command types (LLD 5 section 2.4) or callables. Empty/loading/error states common to all game screens: loading = skeleton shaped like the screen until the first applied view; connection chip states `Saved copy`, `Offline`, `Reconnecting` (hidden when live); errors per section 9.5 appear as a toast, or inline for form fields.

| Screen | Shown when | View fields rendered | Cmds | Empty / loading / error specifics |
|---|---|---|---|---|
| Home | `/` | none (registry, `listGamesByHost`) | `joinGame`, `lobbyInfo` (optional), `listGamesByHost`, `hostProfile` | No games: join form and "Host a game" only. List skeleton. `RATE_LIMITED` shows countdown. Not-found copy is uniform for unknown, expired (72 h), full and finished codes |
| Join (invite) | `/g/:id`, no session | none (`lobbyInfo` result only) | `joinGame`, `lobbyInfo` | Name field with 24-code-point counter; `NAME_TAKEN`, `ROOM_FULL`, `CONTENT_REJECTED`, `WRONG_PHASE` inline; code and name sent together (LLD 5 section 7.3). A response naming a game this device already holds asks "Switch to this link?" before replacing the seat or host session (section 2.4); the question replaces the screen's content, so Home has one `main` and one heading while it is open. Transient failures retry with the same `idempotencyKey` from `dc.join.pending` (6.1), so a join that committed but whose response was lost is recovered even after the code expired; a replay answered `NOT_FOUND` (the seat was already signed in somewhere) deletes the pending key and shows the not-found copy with a pointer to the personal link. No "Watch" yet (see below) |
| Host sign-in / create | `/host` | none | email link, `hostProfile`, `listGamesByHost`, `createGame` | Sent-state with resend cooldown; paste-link path; create form (`hostName`, score target, profanity filter and the content pack: one named `radiogroup` ("Content pack") with Family selected by default, Adult offered only while the filter is off; turning the filter on with Adult chosen resets to Family, disables Adult and gives the one-line reason, wired with `aria-describedby`; the help line says the pack supplies the green cards, you write the red ones, and the pack is fixed when the game starts; `createGame` always sends `settings.pack`). A create rate limit shows the response's `retryAfterMs`, not a fixed minute; a definitive `invalid-argument` is not retryable; any host callable raises the outdated block (8.5). Show more ignores a second tap while a page loads. No sign-out button yet |
| Lobby (`lobby`) | `you.turn = lobby` | `players[]` (`name`, `status`, `isHost`), `target`, `targetFrozen`, `settings`, `you.roomCode` | host: `startGame`, `updateSettings` (target and profanity filter in LOBBY), `removePlayer` (confirm) | Fewer than 3 players: "Need {n} more to start" and Start is off. `startGame` `NOT_PLAYABLE` copy. Share sheet with room code (valid 72 h) and link (no expiry). Link to Me, where `leave` is. No variant or spectator toggles yet. The pack is one read-only line for every audience (no picker after create) and never changes after create; turning the filter on sends `{profanity: "on", pack: "family"}` in one patch |
| Writing (`write`) | `you.turn = write` (also late joiners in PLAYING) | `you.writeTarget` (red), `you.cardsLeft` (red), `draft` region, `players[].progress`, `waitingOn` | `saveDraft`, `finishWriting`, `leave` | Red-only: one red list, no green field/count/prompt; the pack supplies the green deck. A static primer sits above the red list (#150): "How a round works" (the judge flips a green adjective, everyone else plays the red noun that fits best, the judge picks a winner) and a labelled list of exactly three illustrative green/red pairings (Sticky: A melted popsicle; Overrated: The Mona Lisa; Dangerous: A slip 'n slide). It is static i18n copy in a props-free component that reads no view field, so it never shows a live green card, another seat's draft or a private field, and it adds no control or tab stop; it is absent on the pre-5.11 legacy path. It lives on this M5 Write screen today and a later scene step carries it forward (#150); the ten-red count and `docs/gameplay.md` are unchanged. Two muted lines explain the types with an example (red: a noun you write; green: an adjective or adjective phrase from the pack). A pre-5.11 game (`writeTarget.green > 0`) shows "This game predates the card pack and can't be finished here. The host must end it." and no editor. Empty lists show red examples. Save state "Saved / Saving / Not saved". A full draft while still writing shows a plain paragraph (only once Finish is available: clean, no save in flight) saying saving does not finish and naming Finish writing (#124). Late joiner banner: "You joined a game in progress. Write your cards, then you'll be dealt in next round" While `pause` is set (#129), the reason line and what happens next (below the late-joiner banner). "Others writing" (#132): one row per other seat with non-null `players[].cardsLeft` (with `progress`, or "n red to go" on a rev-5 doc), "Name: 4 of 10 red", the viewer excluded; absent when nobody else is writing. The standings strip ("You 0 of {target}") and the closed `Scores` disclosure sit in the table header (#142, #159); the strip has no round segment when `round === null` (the WRITING writer fixtures), but a late joiner's Writing view in PLAYING has a live round and shows "· Round {n}" |
| Ready (`ready`) | after `finishWriting`, or late joiner waiting | `players[].cardsLeft` and `players[].progress` (red counts only), `phase`, `pause` | `leave` | "Still to write": only seats with non-null `players[].cardsLeft` ("Name: 6 red to go" on a rev-5 doc without `progress`), red-only ("Name: 4 of 10 red", #132); in PLAYING the submitters and the judge in `waitingOn` are not listed; with no writer, "Everyone else is ready.". Copy differs: WRITING "Waiting for others to finish", PLAYING "You're in. You'll be dealt in at the next round". While `pause` is set (#129), the reason line and the watcher's resume line ("…everyone has finished writing", never "You can keep writing"). The standings strip ("You 0 of {target}") and the closed `Scores` disclosure sit in the table header (#142, #159); no round segment when `round === null`, but a late joiner's Ready view in PLAYING has a live round and shows "· Round {n}" |
| Hand (`hand`) | `you.turn = submit` | `round.green`, `round.number`, `round.judgeId`, `you.hand`, `round.expected`, `round.submittedBy`, `settings.variants`, `you.powerUsage` | `confirmSubmission` (`pitch?`, #151: the optional pitch field, shown only when `settings.variants.pitch` is on, sent only when non-blank); `writeIn` and `redraw` are M8 | Hand is 7 cards; skeleton of 7 slots; `NOT_IN_HAND`, `STALE`, `PAUSED`, `ALREADY_SUBMITTED` copy. Above the green card: the shared standings strip and closed `Scores` disclosure (in the table header, #159) from `players[]` (`name`, `score`, `joinOrder`), `target`, `resolved` and `round.number` (#142) |
| Submitted (`submitted`) | `you.turn = submitted` (a non-last submitter; the last submitter closes the round in the same command and sees `judgingWait`) | `you.yourSubmission`, `round.green`, progress list | none (read-only) | "You played X. Waiting for N more." Progress list from `expected` and `submittedBy`; the standings strip and closed `Scores` disclosure in the table header (#142, #159) |
| Judge waiting (`judgeWait`) | judge, SUBMITTING | `round.green`, `round.expected`, `round.submittedBy` | none (the host's `closeSubmissions` lives in the console, #114) | Progress only, plus the standings strip and closed `Scores` disclosure (#142) |
| Judging, judge (`judgeReveal`) | `you.turn = judge` | `round.reveal[]` (`submissionId`, `text`, `pitch`), `round.green`, `round.submittedBy` | `pickWinner`; host `passJudging` (5.7) | Cards in `reveal` order; selection survives refresh; `STALE`, `NOT_FOUND` copy; the standings strip and closed `Scores` disclosure in the table header (#142, #159) |
| Judging, non-judge (`judgingWait`) | `you.turn = judge_wait` | same `reveal[]` read-only, own card tagged "Yours" from `you.yourSubmission.cardId`; the judge's name from `players[]` | none | "Waiting on {name} to pick a winner"; "Waiting on the judge to pick a winner" when the judge's name is missing; the standings strip and closed `Scores` disclosure in the table header (#142, #159) |
| Round result (toast; inline on Over) | `resolved` advanced | `rounds/{resolved}`: `green`, `winnerId`, `winnerCardId`, `plays[]` (with owners), `absent`; names from `players[]` | `castVote` (variant, M8) | Fixed bottom slot, so the screen does not move; skeleton until the doc arrives (F6'); winner line always, the rest behind one native disclosure; redacted text shown as "[card removed]" |
| Sit out (`sitOut`) | `you.turn = sit_out` | `round.green`, progress | none | "You're sitting this round out and will be dealt in next round"; the standings strip and closed `Scores` disclosure in the table header (#142, #159) |
| Paused (`paused`) | `you.turn = paused`, `paused` | same as the underlying phase, `players[]`, `pause` | `leave`; host `endGame` is on the host console | "Game paused", then the reason from `pause` (#129): "Waiting for 1 more player" / "Waiting for {n} more players" (separate keys), or "Waiting for Sam to finish writing" when the seats with status `writing` cover `needed` (otherwise one "{name} is still writing" line each, after the count), what happens next ("The game picks up again once enough players have joined and finished writing. The host can also end it."), and for the host a link "End the game from the host console" to `/g/:id/host` (a link, not a button: no End game here). Invite share and Me. `round.judgeId` may be `null` (LLD 2 4.2), in which case no judge is named, and the reason line never assumes a judge; the standings strip and closed `Scores` disclosure in the table header (#142, #159) |
| Over (`over`) | FINISHED / ENDED | `winnerId`, `players[].score`, `awards`, `phase` | `castVote` (M8); host `endGame`/`deleteGame` (5.7) | ENDED: "The host ended this game"; podium card texts come from round docs; History link built in 5.7. The final list stays open with no disclosure and "{n} rounds played" (#142) |
| Board (spectator, unseated host after the lobby) | `audience` spectator, or host outside LOBBY | `LiveViewBase` only | spectator `castVote` (if `vote`; M8) | "Spectating" header; no hand; in LOBBY one read-only "Content pack: …" line (5.13). Disabled spectating: "Spectating isn't available". When paused, "Game paused" and the reason line from `pause` (#129); a WRITING pause gets the seat-neutral resume line, never "keep writing". The strip has no seat, so it reads "First to {target} points · Round {n}" (no round when `round` is null); the full list is open with the rows sorted and leaders marked, then "{n} rounds played" from `resolved` (#142) |
| History | `/g/:id/history` | round docs, `players[]`, `awards`, `you.myVotes` | `castVote` | Empty: "No rounds yet"; own card has no vote button (server also rejects `own_card`) |
| Host console | `/g/:id/host` | `host` (`roomCode`, `playability`, `writeCountsOverride`), `players[]`, `round`, `settings`, `phase` | `updateSettings`, `removePlayer`, `removeCard`, `closeSubmissions`, `passJudging`, `endGame`; `reissueRejoinLink`, `deleteGame` | See 7.5; a "Back to the game" link to `/g/:id` under the heading is the first tab stop (#122) |
| Departed | `DepartedView` | `reason` | none (Watch is unowned) | "You left" / "The host removed you" / "This game has ended for you"; Home only. Watch and Join remain unowned |
| Gone | own view doc missing from server | none | none | "This game was deleted"; registry entry removed; `clearGameLocal` and the cache clear run (WC15); no share or Me link |
| Me | `/g/:id/me` | own `players[]` name, own link from IDB | `leave`; `registerPush`, `unregisterPush` (M7) | A seat: copy personal link (or "ask the host to reissue" when none is stored), Leave (confirm). The copy uses the shared control (#121): "Copied" then back, or "Couldn't copy" until the next attempt, with the link itself never shown. A host: **no personal link** (a host has none), a note to sign in to get back, and Leave with a confirm saying they cannot sit down again (conflict 9). A host with no seat has no Leave. Notification status and diagnostics are later. Leave sends the command only; the local cleanup of WC15 is 5.7. A seated player also sees the standings strip ("You {score} of {target}") from `players[]` and `target`, with no list (#142) |
| Blocked / Update | `CLIENT_OUTDATED`, unknown schema, App Check probe | none | none | Full-screen with Reload / Retry |

**As built in 5.4** (#48): Home, Host, Join, Lobby, Me, NeedsLink, the switch question, the share and save-your-link sheets, and `screenFor`. A host who leaves the seat while the game is still in LOBBY keeps the lobby and its host controls, with no seat, "You" marker or Me link. At that point every later `screenFor` key was a placeholder ("The game has started"); Departed and Gone remain placeholders until 5.7. **No step owns yet:** "Watch" (on Join and Departed) and host sign-out (`signOutEverywhere` is parsed, nothing calls it). The Board was built in 5.6. A device that left or was removed shows the departed placeholder; reopened cold it can land on `NeedsLink` (conflict 24), and it can still join again from Home by room code, which asks before replacing the held seat (section 2.4).

**As built in 5.5** (#49): **Writing** and **Ready** render from the view. Writing shows the late-joiner banner only in PLAYING, per-colour local counts against `you.writeTarget`, the `you.cardsLeft` pill, red/green tabs, rows with `TEXT_LIMITS` counters, lazy examples, `Saved` / `Saving...` / `Not saved`, a rejection alert under the flagged rows, and Finish gated on `you.cardsLeft {0,0}`, nothing dirty and no save in flight; the "My seat" link stays, so `leave` is still reachable. Ready shows counts and `waitingOn` with the exact WRITING ("Waiting for others to finish") and PLAYING ("You're in. You'll be dealt in at the next round") copy, and never shows draft text.

**As built in 5.6** (#50): **Hand** renders the round number, judge, green card and progress, the hand as one `radiogroup` of `Card`s with no owner, and a confirm bar that reads `Play "X"` only once a card is selected; no redraw or write-in control (the pitch field came in #151, below). **Submitted** shows only `you.yourSubmission`, the wait and progress, with no notification prompt. **Judge waiting** names the judge, the green card and the played count, with no early-reveal button. **Judge reveal** maps `round.reveal` in array order by `submissionId`, shows pitch only when the variant is on, and confirms one `pickWinner`; no `passJudging`. **Judging wait** is the same reveal read-only, with "Yours" from `you.yourSubmission.cardId` and none for a non-submitter. **Sit out** and **Paused** use the exact copy in the table; Paused offers the existing share sheet and the Me link, never End game. The **Board** renders for spectators and unseated hosts after the lobby with the header "Spectating", the green card when a round exists, judge/progress, scores sorted by score then join order, and the result toast; it has no hand, reveal, vote, host-console link or Me link, and a disabled spectator doc reads "Spectating isn't available". **Over** shows the winner, final scores, FINISHED or ENDED copy, People's Choice when `awards` is present, and podium texts from the all-rounds docs; it has no History link and no end/delete/castVote button. Deferred and untouched: 5.7's Host console, History, Departed, Gone, `clearGameLocal`, close/pass/end/delete controls; 5.8's axe, contrast/token audit, focus, motion and offline pass; M8's write-in, redraw, real voting and a real podium. No notification prompt is shown on Submitted (M7).

**As built in #151** (the pitch field): **Hand** shows one text input, labelled "Pitch it (optional)", above the confirm bar only when `settings.variants.pitch` is on (it is on for new games; a stored pitch-off game shows nothing). It has the hint "Don't say whose card it is" and a live counter "{n} of 140 characters" that counts `[...text.normalize("NFC").trim().replace(/\s+/gu, " ")].length` (the server's `clean`) against `TEXT_LIMITS.pitch` (no `maxLength`, so a paste is counted, not truncated; open question 5). A blank or whitespace-only field sends `{cardId}` with no `pitch` key; otherwise `{cardId, pitch}` trimmed. Over 140 code points puts the input in `aria-invalid` and the counter in the error colour and disables the confirm button, so nothing is sent; the server `CONTENT_REJECTED` `TOO_LONG` and profanity paths are unchanged and still render through the existing reject copy. The field is a plain 44 px input outside any live region, disabled while a send is locked, held in component state (not persisted) and cleared when the round number changes. The judge screens are unchanged and already show `card.pitch` when the variant is on. Tests: `screens/rounds.test.tsx` ("Hand pitch field", H1 to H7); the contract fixtures have every variant on, so the variant-off case overrides the view. Not proven here: real-device touch targets and keyboard behaviour; the host switch for the variant (the unfiled M6 host pitch-switch step, per the #151 owner ruling) and a judge-rationale idea are out of scope.

**As built in 5.7** (#51): **History** follows the existing all-rounds query and renders every round doc (green, winner, plays with owners, absent, `[card removed]` for a redacted text), says "No rounds yet" when empty, and offers a host a remove-card control on resolved plays. **Departed** shows the left/removed/ended copy (an unknown reason is the ended copy) and Home only; **Gone** says "This game was deleted" with Home, and neither offers Watch, share or Me. **Over** links to History. **Judge waiting** now offers "Reveal what's in". **Host console** is linked from the lobby and from the shared round header (`GameStatus`) for a host, including an unseated host; a seated host (`view.audience === "player" && view.you.isHost`) reaches the same route, and every other principal redirects to `/g/:id`. 5.8 (#52) then added axe, focus/live-region, contrast/tokens, the service worker, offline/multi-tab, skeletons and the formal size re-proof.

**As built in 5.13** (#137): the **create form** gains the content pack as one named `radiogroup` of native radios ("Content pack": Family checked by default, Adult offered only with the profanity filter off). Turning the filter on with Adult chosen resets the pick to Family, disables Adult and shows "The adult pack needs the profanity filter off."; the reason and the help line "The pack supplies the green cards; you write the red ones. The pack is fixed when the game starts." describe the group through `aria-describedby`. `createGame` always sends `settings.pack`. The **Lobby** and the **console's lobby settings** show the pack as one read-only line, with no picker; an unknown pack id reads "Unknown pack", never Family. Turning the filter on there sends `{profanity: "on", pack: "family"}` in one patch, so the line and the dealt pack agree with the create-time rule. A lobby spectator sees the same line on the **Board**; later phases do not repeat it. **Writing** is red-only and replaces the 5.5 tab UI: one red list and count ("Red cards (n of 10 written)"), "Still to go: n red", the two type lines with examples (as built in #124), red-only examples, no green field, count or prompt, the same late-joiner, empty, rejection and save-state handling, and Finish still gated on `you.cardsLeft {0,0}`, nothing dirty and no save in flight. A pre-5.11 game (`writeTarget.green > 0`) shows the unsupported state ("This game predates the card pack and can't be finished here. The host must end it.") and no editor: there is no migration, staging is the only environment affected, and Functions must deploy before Hosting so an old response never reaches this screen. **Ready** drops green ("Name: 4 red to go"). The console's playability line calls both figures supply: "62 red cards in play", "48 green cards from the pack", never "written". No screen labels a pack card as built-in. **As built in #124**: the static green line became two type lines with examples ("Red cards are nouns you write: a person, place, thing, event or idea. For example, "The DMV"." and "Green cards are adjectives or adjective phrases from the pack. For example, "Sticky"."), and a full draft while `you.status` is `writing` shows "All your cards are written. Saving doesn't finish writing: tap Finish writing when you're ready." as a plain paragraph, shown only while Finish is available (clean, no save in flight). `viewSemantics.test.ts` pins the lobby and writing `status`/`cardsLeft` values as contract, not bugs.

**As built in #142**: every live player screen — Hand, Submitted, Judge waiting, Judge reveal, Judging (non-judge), Sit out, Paused, Writing and Ready — carries one shared `Standings` block (`screens/standings.tsx`) under its header. The block reads only `players[].name`, `players[].score`, `players[].joinOrder`, `target`, `resolved`, `round.number` and the viewer's own id from `players[]` (LLD 2 section 4.2); it computes a sort and a top score and nothing else, and it is never a live region (section 9.2). The strip reads "You {score} of {target}" for a seated viewer and "First to {target} points" where there is no seat (a spectator or the unseated host, ruling 1); the " · Round {n}" segment appears exactly when `round !== null`: Writing and Ready show no round segment when `round === null` (the WRITING fixtures), while a late joiner's Writing or Ready view in PLAYING carries a live round and does show "· Round {n}" (ruling 3; `standings.test.tsx` pins the Ready case). Rows sort by score descending then `joinOrder` ascending (a stable sort alone is not enough: the rendered order is pinned against a reversed fixture); every top score is marked "Leader" in text and by `data-leader`, and nobody is a leader while the top score is 0. A native `<details>` with a 44 px `<summary>` reading "Scores" is closed by default on the player screens; the Board and Over render the same rows with no summary, open, followed by "{n} rounds played" from `resolved` (singular "1 round played", ruling 2). **Me** shows the strip alone for a seated player (points and target, no list); a host with no seat gets nothing. No screen renders the rows twice: the old `Scores` export is gone. Tests: `screens/standings.test.tsx` renders the nine fixtures through `GameBody`, the Board and Over, and a seated and unseated Me, pins the strip, the sort and tie-break, the leaders, the closed and open forms, the absence of `aria-live`/`status`/`alert`/`log`, a real route announcement followed by changed-score pushes that add none, and an allowlist source-read guard over the block; `Ready.test.tsx` and `resultPanel.test.tsx` moved their list and disclosure selectors into the result panel or the still-writing list; `rounds.test.tsx` did not change, because the Board's list stays open. The keyboard claim (Tab to the summary, Enter opens, Space closes, focus stays) and the summary's real 44 px height (`boundingBox().height`) are Playwright assertions added to `e2e/full-game.spec.ts` with this step and proven only at the batch PR's slice gate; happy-dom proves structure, not real activation or layout.

**As built (6.3, #159)**: the standings moved out of the screens into the table scene's header slot. `GameBody` mounts one `Standings` as `TableScene`'s `header` for every live view that has a table (the lobby included, which had none), so a screen no longer renders its own block and the eleven per-screen mounts are gone; `Standings` is mounted only in `Game.tsx` and `Me.tsx` (a grep test pins it), and `Me`, which sits outside `TableScene`, keeps its strip with no list. Loading, a departed viewer, an unknown view and a Board with `spectatorUnavailable` and no view have no live record and render no standings, before or after. The header is the closed disclosure everywhere except the Board and Over, which keep the open list. Because the header now precedes the screen's `<h1>`, the open list's "Scores" title renders as a non-heading label (`title="label"`, `data-scores-title`) so no heading precedes the `<h1>` or skips a level; the `<ol>` keeps `aria-label="Scores"`, and `Me` and the default stay a heading. The leader rule moved to the pure `game/leaders.ts` (`topScore`, `isLeader`: the top score, never at 0, every tie marked) and is shared with the seat plates: `selectTable` sets `SeatModel.leader` from `players[].score` alone (no new view field) and the plate shows the `standings.leader` text ("Leader") in its badge row beside the judge and host badges, so the block and the plates always agree. Tests: `table/header.test.tsx` drives every scene through `GameBody` (one mount, strip, round segment, sort and tie, leader text on plates at N=10 with a long name, privacy markers absent from the header and plates, DOM order header, felt, main, banner, seats, the summary toggled by click with focus kept, no live-region role and an unchanged route region on a score push); `game/leaders.test.ts` and `selectTable.test.ts` pin the rule; `standings.test.tsx` already rendered through `GameBody` and its block-level assertions stay. Keyboard order: the header is first in the tab order, before the screen, as section 7.2 states; `e2e/full-game.spec.ts` was retargeted to walk back to the summary by Shift+Tab from "My seat" and is proven only at the batch slice gate. Layout of an expanded disclosure against the #115 confirm-bar inset and 360 px width, axe and heading order are likewise slice-gate checks; 10-seat phone density is 6.12.

### 7.3 Wireframes

`docs/mockups/game-ui.html` renders the whole inventory above as static proposals (light and dark, with a per-screen preview mode); it is a design aid, not production code, and this section remains the specification.

Phone width, one-handed layout: primary actions in the bottom third inside the confirm bar.

The standings block (as built in #142) is the same shape on every live screen: a one-line strip, then (on the player screens) a closed native `<details>` whose `<summary>` reads "Scores" and is at least 44 px tall. The Board and Over keep the list open with no summary. The figures below show the strip as `You {score} of {target} · Round {n}` and the `> Scores` summary on the same line only for the drawing; in the built UI they are two rows.

**Hand (non-judge, SUBMITTING, pitch variant on).** A selected card is raised and outlined; a second tap on the confirm bar sends.

```
+--------------------------------------+
| Round 4 - Judge: Maya      [Saved copy]|   <- connection chip only when not live
+--------------------------------------+
| You 2 of 6 · Round 4      > Scores    |   standings strip (#142), closed disclosure below
+--------------------------------------+
|  [ GREEN ]  Sticky                    |   green card (adjective), always on top
+--------------------------------------+
| Played: Sam  Ana   Waiting: You  Lee  |   progress (expected/submittedBy)
+--------------------------------------+
| Your hand (7)                         |
| +----------------+ +----------------+ |
| | The DMV        | |[x] Pizza       | |   role="radio", aria-checked
| | [RED]          | | [RED]  selected| |
| +----------------+ +----------------+ |
| +----------------+ +----------------+ |
| | Tax Day        | | My first car   | |
| +----------------+ +----------------+ |
|  ... 3 more (scroll)                  |
+--------------------------------------+
| Pitch it (optional)  [___________]    |
| Don't say whose card it is  0 of 140  |
| [ Play "Pizza"              ]         |   confirm bar, base 68 px, safe-area padded
| Redraw hand (once)                    |
+--------------------------------------+
```

**Judging reveal (judge).** Order is exactly `round.reveal`, never re-sorted; no owner information anywhere on screen.

```
+--------------------------------------+
| Judging - Round 4                     |
| You 2 of 6 · Round 4      > Scores    |   standings strip, closed disclosure
|  [ GREEN ]  Sticky                    |
+--------------------------------------+
| 5 cards in. Pick your favorite.       |
| ( ) Pizza                             |
| (o) The DMV                           |   selected (local only)
|     "ask anyone"                      |   pitch, if variant on
| ( ) Tax Day                           |
| ( ) My first car                      |
| ( ) The Moon                          |
+--------------------------------------+
| Played: Sam, Ana, Lee, Kit, Jo        |   separate panel, joinOrder, not tied to cards
| [ Pick "The DMV" as the winner ]      |
+--------------------------------------+
```

**Waiting states.**

```
 Submitted (non-judge)              Judge waiting (SUBMITTING)
+------------------------------+   +------------------------------+
| You played: Pizza            |   | You're judging "Sticky"      |
| Waiting for 2 more           |   | 3 of 5 have played           |
|  [x] Sam   [x] Ana           |   |  [x] Sam [x] Ana [x] Lee     |
|  [ ] Lee   [ ] Kit           |   |  [ ] Kit [ ] Jo              |
| We'll tell you when it's     |   | (the host can reveal early)  |
| your turn to look.           |   |                              |
+------------------------------+   +------------------------------+
```

Both waiting screens carry the shared strip and the closed `Scores` disclosure above their first line; the Board and Over show the same rows open, followed by the rounds played.

**Writing form.**

```
+--------------------------------------+
| Write your cards   Still to go: 4 red |
| You 0 of 6                 > Scores    |   strip with no round before round 1 (#142)
| [ Red cards (6/10) ]                   |   one list; no green tab (the pack supplies green)
| Red: a noun you write, e.g. "The DMV". |   two type lines (docs/gameplay.md)
| Green: an adjective or phrase from the pack. |
| 1 [ My first car              ] x     |
| 2 [ The DMV                   ] x     |
| ...                                   |
| + [ Add a card                  ] 80  |   Enter adds a row
| Need ideas? [Show examples]           |
| Saved 12:04                           |   Saved / Saving... / Not saved
| All cards written. Saving doesn't     |   full draft while writing: not finished
| finish writing: tap Finish writing.   |
| [ Finish writing ]  (disabled until 0 to go) |
+--------------------------------------+
```

As built in 5.13 (#137): this is the writing screen; the row heading is "Red cards (n of 10 written)" and the pill is "Still to go: n red". As built in #124: two type lines with examples replace the static green line, and a full draft while writing shows the prompt above Finish. **As built (#150):** the writing primer, see the Writing row in 7.2.

**Round result toast.** Fixed to the bottom edge over the next round screen, above the confirm bar and clear of the green card; the wrapper is `pointer-events-none` and only the panel takes taps. As built in the M5 playtest pass (#115).

```
+--------------------------------------+
|  ... the next round screen, uncovered at the top ...
|                                      |
+--------------------------------------+  <- fixed layer starts here
| Round 4: "Sticky"                    |
| Winner: Ana  with  "The DMV"         |
| > More from this round               |   one native <details>, closed by default
| [ Dismiss ]                          |
+--------------------------------------+
| Confirm bar (unchanged, not covered) |   44 px button + safe-area padding
+--------------------------------------+
```

Opening the disclosure shows "Also played" and "Sat out" in a capped, scrolling body. On **Over** the same result stays inline and fully open above the final scores, with no disclosure and no fixed slot, because there is no next screen to cover.

**Host console.**

```
+--------------------------------------+
| Host - Room KQBD (works 72 h)  [Share]|
| Invite link (never expires)   [Copy]  |
+--------------------------------------+
| Players (5)                           |
| Ana (you)                             |
| Sam    [Reissue link] [Remove]        |
| Lee    [Reissue link] [Remove]        |
+--------------------------------------+
| Round: waiting on Kit, Jo             |
| [Reveal what's in] [Pass judging]     |
+--------------------------------------+
| Settings (lobby): Target [6]  Filter [on]|
| Variants: Pitch  Write-in  Redraw  Vote |
| Spectators: [on]  may vote [on]       |
+--------------------------------------+
| [End game]        [Delete game...]    |
+--------------------------------------+
```

### 7.4 Interaction details

- **Pick-then-confirm (C1).** Select = local. Confirm = one command with a frozen `expectedVersion`. After `ok:true` the new view is applied and focus moves to its heading: `turn = submitted` for an earlier submitter, or `judge_wait` (the judging-wait heading) for the last player, who closes the round in the same command (LLD 1 8.2 slot 4), so only earlier submitters see `turn = submitted`. Between tap and response the confirm bar shows "Sending" and the slot is locked; there is no fake "submitted".
- **Judge reveal and E10.** The list is rendered by mapping `round.reveal` in array order, keyed by `submissionId`. A refresh, reconnect or a command by another player cannot reorder it because the order comes from the view (PJ6). The client has no sort, shuffle or random call anywhere on this path; a lint rule bans `sort`/`Math.random` in `screens/Game/Reveal*.tsx` and `ui/RevealList.tsx`. Entrance animation staggers in array order and is disabled under reduced motion.
- **Anonymity-preserving UI (WC5).** No owner is shown for a pending card to anyone, including the judge and the host. A non-judge's own card is tagged "Yours" using `you.yourSubmission.cardId` (their own knowledge, PJ4). The "who has played" list is a separate panel in `joinOrder` as delivered, never adjacent to or aligned with cards. Owners appear only from `rounds/{n}` after resolution. Card text and ids never appear in the document title, `aria-label`s on shared surfaces, URLs, logs or notification copy. If `reveal` shrinks or `submittedBy` loses a name mid-judging (a withdrawn card, LLD 2 oq 8) the client shows the neutral toast "A card was withdrawn". **As built (#126):** when the shrink comes from a leave or removal, the leave notice (§7.1) names the leaver and says their card was withdrawn; it restates `submittedBy` and `status`, which were already public, and never names a card.
- **What the host sees.** The same board as a seated player plus the console; the console lists `players[]` and the live round's `waitingOn`, never owners or hands. `removeCard` is offered only for cards shown to the table (the current green card, cards in `reveal`, and plays or the green card in resolved round docs; LLD 2 oq 4, gameplay.md); never for hands, pools or drafts, which the host cannot see. A `NOT_PLAYABLE/below_minimum` refusal explains that removing it would leave too few cards to keep playing and points the host to "End game" as the way out. **As built in 5.7** (#51): the console's lobby settings are the existing score target and profanity controls only; after the lobby the target is shown frozen and no settings remain. History offers the same confirmed remove-card control on a live resolved play while the game is in LOBBY, WRITING or PLAYING, and no control on a redacted play.
- **Host controls.** `Reveal what's in` (host console only; the judge has no early reveal, #114), `Pass judging` (confirm: "The next player judges using the same cards. If they played a card, it returns to their hand."), `Remove player` (confirm), `Reissue link` (confirm: "The old link stops working. You'll get the new link to send. You'll be able to see it, so only do this for someone who asked." per LLD 4 oq 4), `End game` (confirm), `Delete game` (typed confirmation of the room code; copy: "Permanently removes the game and its history for everyone. Backups may keep it for up to 14 days." LLD 3 oq 11). **As built (#123):** `Pass judging` is shown to the host whenever a round is open, including when the host is also the judge, which is the documented way out of an idle judge (gameplay.md "Stalled judge"); the component test proves the control is shown and sends one stale-checked `passJudging`. A nudge and "show how long the round has waited" are deferred to #139. **As built in 5.7** (#51): the reissue dialog closes onto a sheet with the new link and Copy, and a failed reissue says "Couldn't confirm. Reissue again." without replaying it; Delete sends one `deleteGame` under one key, treats `NOT_FOUND` as success and shows "Deleting the game..." until the view doc disappears. **As built in #121**: the new-link Copy is the shared control; it flips to "Copied" or "Couldn't copy" and announces once through the console's region, and the new link stays visible and selectable on failure.
- **Spectators-off copy.** The host settings toggle reads "Spectators: off. People can't watch live, but finished rounds stay readable to anyone who has the game link." Resolved rounds are readable by anyone holding the game id (gameplay.md); the UI never promises privacy it cannot give.
- **Settings in LOBBY** send complete `variants` and `spectators` objects in `updateSettings.patch` (LLD 5 section 2.4). The pack is chosen only on the create form (5.13, #137): Family, or Adult only while the profanity filter is off, frozen when the game starts. The lobby shows it as one read-only line for every audience, with no control; the wire accepts `updateSettings.patch.pack` in LOBBY (5.12, #136), and the client uses it only to keep the create-time promise: turning the filter on sends `{profanity: "on", pack: "family"}` in one patch, so an Adult game cannot keep dealing the adult pack with the filter on. After the lobby only `profanity` is editable; `target` shows `targetFrozen` and the pack line is unchanged.
- **Create game.** Host name + optional settings (score target, profanity filter and the content pack; one idempotency key per intent); success navigates to `/g/{gameId}` and opens the share sheet with the room code, link and `navigator.share` when available. `createGame` always sends `settings.pack` (`family` by default). The host seat is a normal `player` view (`you.turn = lobby`).
- **Removed, left, late joiner, spectator** follow `DepartedView` and sections 3.2 and 7.2; a host who left their seat in LOBBY keeps the lobby and its host controls (Start, target, profanity filter, Remove), with no seat, no "You" marker and no Me link; after the lobby they see the Board plus console and no "sit down" button (conflict 9).

**Pack picker (as built in 5.13, #137).** The create form alone offers the pack, as one named `radiogroup` ("Content pack") of native radios with 44 px rows: Family checked by default, Adult offered only while the profanity filter is off. Turning the filter on with Adult selected resets the pick to Family, disables Adult and shows "The adult pack needs the profanity filter off."; the reason and the help line "The pack supplies the green cards; you write the red ones. The pack is fixed when the game starts." are the group's `aria-describedby`, so AT hears why Adult is unavailable. The pick is a settings field on the wire (LLD 5 3.1; built in 5.12, #136: `createGame.settings.pack`, projected as `view.settings.pack`), always sent at create and frozen when play starts. The lobby and the console's lobby settings show one read-only line and no control; an unknown id reads "Unknown pack". Their profanity toggle turns the filter on with `{profanity: "on", pack: "family"}` in one patch, the same reset as create. A lobby spectator sees the line on the Board. The profanity filter gates the offer and the dealt pack, not the cards, and the server does not reject `adult` with `profanity: "on"`. Writing is red-only: there is no green tab or field, two muted type lines with examples explain red and green (#124), and the examples are red-only; a pre-5.11 game with a green target shows the unsupported state and the host must end it.

### 7.5 Host console as built in 5.7 (#51)

`/g/:id/host` is a lazy chunk (`screens/HostConsole.tsx`). It renders for a host session (`session.kind === "host"`) or a seated host (`view.audience === "player" && view.you.isHost`); every other principal redirects to `/g/:id`. The lobby and the shared `GameStatus` header link it for a host, including an unseated host after the lobby.

**Back link (as built in the M5 playtest pass, #122).** The live console's header stacks a real wouter `Link` to `/g/:id` reading "Back to the game" (`me.back`, the same key as Me and History) under the `<h1>` in a left column; the ghost Share button sits top-right on the heading's line. The link is the first tab stop after the heading. It is a link, not `history.back()`, so a reload or a bookmarked console URL still gets back. The loading skeleton and the redirect states keep no link: they are brief, and the redirects leave the console. The other screens needed no change: Lobby and `GameStatus` link *into* the console, and Me, History, Board, HostHome and HostFinish already have return links.

- **Players.** `players[]` in join order, never hands. Each other player has Reissue link (confirm, then the returned URL in a copy sheet; never a stored old secret) and Remove (confirm). Remove uses the command client's `host` slot, so its spinner and `NOT_FOUND` recovery are the same as the lobby: "That player is no longer in the game." Reissue is a one-shot callable (`commands/host.ts`) with its own in-flight state and no slot or automatic retry; only an unknown transport outcome says "Couldn't confirm. Reissue again.", and a `NOT_FOUND` uses the player copy.
- **Round.** The green card and `round.reveal` cards, with a remove control on each; never hands, pools or drafts. `waitingOn` names are read from the view. "Reveal what's in" is shown only while submissions are still open (`round.reveal === null`), sends `closeSubmissions` with the tap-time `expectedVersion` and is disabled with nothing played; `NOT_PLAYABLE/no_submissions` shows its copy. It is the only early reveal, so a host who is also the judge finds it here, not on Judge waiting (#114). "Pass judging" confirms and sends one `passJudging`; the next judge sees the remaining `reveal` cards in the same order. A host who is also the judge keeps the same "Pass judging" control (#123).
- **Settings.** In LOBBY only, the score target and profanity filter send `updateSettings`, exactly as the lobby does, and the pack shows as one read-only line (create-only since 5.13, #137); turning the filter on also resets it to Family in the same patch. There are no variant or spectator toggles. After the lobby the target reads frozen and no settings remain. The playability line calls both figures supply ("62 red cards in play", "48 green cards from the pack"), never "written".
- **End and delete.** End game confirms and sends `endGame`. Delete requires typing the canonical room code (case-insensitive, trimmed); the button is disabled until it matches. `commands/host.ts` mints one idempotency key, retries transport failures with that key, and maps a repeat `NOT_FOUND` to success (API15). The screen keeps "Deleting the game..." until the session reaches `gone`. A definitive rejection is shown and no second key is minted.
- **Reissue.** `commands/host.ts` sends `reissueRejoinLink` exactly once: the call rotates a secret, so an unknown outcome is not replayed. A thrown transport error shows "Couldn't confirm. Reissue again."; a `NOT_FOUND` uses the player copy, not the card copy.
- **Cleanup.** `GameSession` runs `session/cleanup.ts` once after a `departed`/`gone` transition or a revoked seat (`needsLink`/`revoked`) disposes the session. For leave, removal and Gone it clears the four `dc.*` key families for that game, the seat secret, the remembered-game entry, a guarded sign-out of the named game app, then its Firestore cache. For a revoked seat it clears the key families, then reads the stored seat: absent or equal to this tab’s secret means the full cleanup (seat, remembered game, guarded sign-out, cache); a different secret means another tab stored a reissue, so it forgets only this tab’s old secret (`forgetSecret`) and skips the remembered-game delete, named-app sign-out and cache clear. A terminal Gone/Departed screen never renders a lingering share or save-link sheet. Host sign-out remains unowned.

## 8. Notifications, install onboarding, service worker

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

- **When to ask.** Never on load and never from a non-gesture. The browser prompt is preceded by an in-app card ("Get a ping when it's your turn, including when it's time to write your cards", Turn on / Not now) shown (1) on the Lobby or Writing screen right after join or create, and (2) once more the first time the viewer reaches `submitted` or `ready`. Because pushes cover the writing phase, the card also appears on the Writing screen of a late joiner who has not decided. "Not now" suppresses the card for 14 days (`dc/meta`); the bell chip in the header is always available.
- **Registration.** On `granted`: `getToken(messaging, { vapidKey: VITE_FCM_VAPID_KEY, serviceWorkerRegistration })` where the registration is our `/sw.js`, then `registerPush({v, gameId, fcmToken, deviceId})` through the game app, **only** when the token differs from the last registered hash or 7 days have passed since the last registration (the `push_uid` bucket is 20 per hour, LLD 6 oq 5). Registration runs once per game the seat belongs to; `messaging` is initialized once on the default app (the token is per browser, the call is per seat). Under `navigator.locks`.
- **Off.** Turning notifications off for this device calls `unregisterPush` for each game and sets `notif.off.{gameId}`; a `denied` observation on open also calls `unregisterPush`. Reissue/removal needs nothing client-side (LLD 6 section 2.4).
- **iOS flow (16.4+).** A 4-step sheet, shown from the chip when `ios_needs_install`: (1) **Copy your personal link** (Safari storage is separate from the installed app, so the install starts with no session), (2) Share, Add to Home Screen, (3) open the app from the Home Screen and **paste the link** on Home ("Paste a link"), (4) tap "Turn on notifications". Before step 1 the sheet checks `status` once more; on iOS below 16.4 it says push is unavailable and that the game still shows "your turn" on open. Whether Safari seeds the installed app's start URL is unverified (conflict 4).
- **Android and desktop.** Capture `beforeinstallprompt` into `uiStore`; the "Install app" menu item calls `prompt()`. Installing is optional for push there.

### 8.2 Fallbacks and the "not reaching you" signal (C4)

| Status | UI |
|---|---|
| `registered` | Bell chip filled |
| `permission_default`, `permission_denied`, `unsupported`, `ios_needs_install`, `registration_failed` | Persistent, dismissible-per-session banner on Lobby, Writing and Hand with the specific fix (per-platform re-enable text for `denied`) |
| any | **Your-turn indicators that need no push (C4):** an in-page banner on open and on every transition into a waited-on state when `view.waitingOn` includes `you.playerId` ("It's your turn: pick a red card" / "Time to judge" / "Time to write your cards" / "The game is back on. It's your turn" after a resume); the rule is phase-independent, so it covers WRITING (turn `write`, still unfinished), SUBMITTING, JUDGING and resume-after-pause; document title `(1) Your turn - Deep Cuts` (generic text, no card content) and a favicon dot; `navigator.setAppBadge(1)` when waited on and visible, cleared when acted on; `aria-live="polite"` announcement |

- **Phase coverage (U1).** LLD 2 section 4.4 already maps WRITING-phase unfinished writers to `you.turn = write` and a paused-then-resumed game back to the underlying turn, so no new `YouTurn` value is needed; the client keys the banner, title and badge on `waitingOn` alone. Pushes follow the LLD 6 triggers (writing started, new round, all submitted, new judge, resume, result, game over, and host-ended game, kind `game_ended`; result and game-end pushes also reach late joiners still writing, K-D); the screen copy is generic and carries no card text or names. The client renders no notification copy of its own: the worker shows the server's `title`/`body` (LLD 6 `COPY`, "The host ended the game." for `game_ended`), so a new kind needs no client change beyond the generic fallback for an unknown `v`.
- **Badge from the worker.** On a displayed push, the worker records a receipt `{gameId, kind, at, seen:false}` and calls `setAppBadge(unseenGames)`; the page marks a game's receipts `seen` once a **server-confirmed** view for it is applied and clears the badge when none remain.
- **"Not reaching you" heuristic** (LLD 6 section 6, interpreted in conflict 3): at the **first server snapshot of a page load**, if `waitingOn` now includes me, `registry.lastWaitingOnMe` was false and `lastSeenAt` is set, and there is **no** receipt for this game with `at > lastSeenAt`, count one missed notice; two consecutive misses show "Turn alerts don't seem to be reaching this device" with a button running `unregisterPush`, `deleteToken`, `getToken`, `registerPush`. Live transitions while the app is open never count. It only ever shows a hint.

### 8.3 Service worker (`src/sw/sw.ts`, `injectManifest`)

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

**As built in 5.8** (#52): the worker is a plain precache with native Cache Storage (no Workbox runtime), the navigation fallback denies `^/__/`, and `SKIP_WAITING` activates. It has **no push or notification-click listener**, no `firebase-messaging-sw.js` and no receipt code: M7 adds push, notification click, receipts and the badge. `register.ts` hand-rolls registration and the update/`controllerchange` reload, so `workbox-window` stays out of the entry. The offline e2e found two install bugs the build string test could not: the plugin put the same icon in the precache twice (`cache.addAll` rejects a duplicate), fixed with `includeManifestIcons: false` plus a `Set`; and the preview's `Vary: Origin` made a strict cache match miss every asset after reload, fixed with `ignoreVary` on both matches.

- **Strategy.** Precache the app shell only. No runtime caching of Firebase traffic (Firestore uses its own transport; callables are POSTs; auth and App Check endpoints must stay live). No `firebase/messaging` in the worker.
- **`onPush`.** Parse `event.data.json()`; use `payload.data ?? payload` (conflict 2). If `v !== "1"` show the generic fallback and set `url = "/"` (LLD 6 section 2.1). Always call `showNotification(title, { body, tag: data.tag /* g-{gameId} */, renotify: true, data: { url, gameId, kind }, icon, badge })`; **never skip it** (iOS revokes permission otherwise). If a visible, focused window for the same game exists, pass `silent: true`, post `{type: "push", kind}` to it and close the notification after 4 s. Write the receipt and update the badge in the same `waitUntil`.
- **Collapse.** `tag = g-{gameId}` with `renotify` means a newer notice for a game replaces the older one and still alerts; the server's `Topic` header handles undelivered messages (LLD 6 section 3.4). Nothing client-side is needed beyond honoring `tag`.
- **`onClick`.** Close; `clients.matchAll({ type: "window", includeUncontrolled: true })`; if a client exists, `focus()` it and `postMessage({ type: "navigate", url })` (router navigates in place); else `clients.openWindow(new URL(data.url, self.location.origin).href)`. The URL is relative `/g/{gameId}` with no fragment (LLD 6 NT1).

### 8.4 Update flow

`virtual:pwa-register` `registerSW({ onNeedRefresh, onOfflineReady })` surfaces an "Update available - Reload" banner; accepting posts `SKIP_WAITING` and reloads. Drafts and selections are already persisted, so a reload loses nothing. `registration.update()` runs on `visibilitychange` to visible, at most hourly. Hosting serves `/sw.js`, `index.html` and the manifest with `no-cache` (LLD 0 section 4).

**As built in 5.8** (#52): the banner reads the version store; a waiting worker raises Update available, Reload posts `SKIP_WAITING` and reloads once on `controllerchange`; the soft gate asks `registration.update()` and dismisses per version.

### 8.5 Version gates (LLD 5 section 2.6)

| Signal | UI |
|---|---|
| `HttpsError` `failed-precondition` with `details.reason === "CLIENT_OUTDATED"` | Full-screen "Update required", stops all calls, runs `registration.update()` and `updateSW(true)`; if the page is still outdated after reload, unregister workers, clear `caches`, reload. Raised by every callable, including the host's `hostProfile`, `listGamesByHost` and `createGame` (5.4) |
| `ViewDoc.schema > VIEW_SCHEMA` (read from the raw envelope before any parse, section 4.1) | Same screen |
| Response `sv > CONTRACT_V` | Non-blocking "New version available" banner and `registration.update()` |
| Unknown enum value (accepted by the loose schema) or other loose parse failure | "Update needed" banner on the affected screen, last good view kept |

**As built in 5.8** (#52): the Reload button runs `reloadForOutdated` (asks the registration to update, sets the short-lived `dc.outdatedReloadAt` marker, reloads). If the same block recurs inside that 60 s window, `recoverOutdated` runs on mount: it unregisters every registration, deletes the origin caches, consumes the marker and reloads once more. A third load shows the block again instead of looping. `app/outdatedRecovery.test.tsx` covers both paths. The real browser teardown is not e2e-observed because a still-outdated page needs a raised `MIN_V` build; the #53 manual script and the M5 exit demo own that check, as they do for the blocked screen itself.

## 9. UX and design system basics

### 9.1 Tokens (Tailwind 4 `@theme`, `styles/index.css`)

| Token | Value | Notes |
|---|---|---|
| Spacing | 4 px base (`--spacing: 0.25rem`); screen gutter 16 px; card gap 12 px | |
| Type scale | 14 / 16 / 18 / 20 / 24 / 32 px; body 16 px; card text 18 px (`text-lg`), line-height 1.35; 22 px for the green card | No text below 14 px; zoom to 200% must not clip |
| Red card | fill `#B3261E`, text `#FFFFFF`, contrast about 6.5:1 | Noun card; flat top with rounded corners (the green card is arched), "RED" label chip |
| Green card | fill `#1B6B3A`, text `#FFFFFF`, contrast about 6.5:1 | Adjective card; arch top (26px top corners, 12px bottom), "GREEN" label chip |
| Surface/text (light) | bg `#FAFAF7`, text `#1A1A1A` (about 16:1), muted `#5C5C57` (about 6:1) | |
| Surface/text (dark) | bg `#121212`, text `#F2F2EE` (about 16:1), muted `#B4B4AE` | Cards keep the same fills in dark mode |
| Seat surface | `--color-seat` `#FFFFFF` light / `#1E1E1E` dark | 6.2 (#158); text on it is at least 4.5:1, avatar backgrounds at least 3:1 |
| Felt | `--color-felt` `#2F6B4A` / `#235238`, edge `--color-felt-edge` `#143626` / `#0B2016` | decorative, `aria-hidden`; carries no text in 6.2 |
| Focus ring | 3 px, `#2457D6` light / `#8AB4FF` dark, offset 2 px | at least 3:1 against adjacent colors |

- **Color is never the only signal.** Red and green cards also differ by shape, the "RED"/"GREEN" chip text and an icon, so red-green color blindness cannot swap them. A unit test computes WCAG contrast for every text/background pair of the token table and fails below 4.5:1 (text) or 3:1 (UI); Playwright axe covers the rest.
- **Dark mode.** `prefers-color-scheme` by default; `data-theme="light|dark"` on `<html>` overrides (stored in `dc.theme`); `color-scheme` and two `theme-color` metas are set accordingly.
- **Card component. As built in 5.6** (#50): `<Card kind="red|green" interactive selected disabled you>` renders a red flat-topped rounded card or a green arch (26px top and 12px bottom corners at every width), both with a `RED`/`GREEN` chip and a kind glyph, minimum height 88 px, text that wraps with `overflow-wrap: anywhere` and never truncates (80 code points fits). Selected is raised with a 3 px outline and a check glyph; `you` adds the "Yours" chip. `interactive` renders the full-width `<button role="radio" aria-checked>` used in hands and judge reveals; a result or podium card is a static element with no radio role. Props take plain strings and a `submissionId` used only as a DOM key, never an owner; the component has no knowledge of ownership. The card fills are tokens in `styles/index.css`; the 5.8 (#52) contrast, token, focus and motion audit covers them. **As built in #113**: the green top radius is a bounded `rounded-t-[26px]`, not `rounded-t-full`, which grew with the card's height and clipped padded content at narrow widths; `data-shape="pill"` stays as a DOM hook. Class assertions in `Card.test.tsx` pin it (happy-dom loads no CSS); rendered pixels at 320px, 200% zoom and the light theme are not proven here.
- **Motion.** UI transitions 120 to 200 ms; the table scene motions use the longer scale and caps of section 7.1a (green flip 400 ms, reveal flips 300 ms, winner lift 500 ms, one plan capped at 1.8 s), a deliberate amendment from #155. All only via `motion-safe:`; under `prefers-reduced-motion` every transition and stagger is removed and nothing depends on animation to convey state.

**As built in 5.8** (#52): `styles/tokens.test.ts` parses the stylesheet's light and dark values and asserts every text/background pair at 4.5:1 and the focus ring on the page surface at 3:1; `styles/motion.test.ts` fails any `animate-*`/`transition-*` utility without `motion-safe:`. The three-state System / Light / Dark control on Me writes `dc.theme`, sets or removes `data-theme` on `<html>`, and keeps both `theme-color` metas in step; CSS owns `color-scheme`. Axe is the only proof of computed colours.
- **Touch and layout.** Minimum target 44x44 CSS px, 8 px between targets; primary actions in a bottom bar padded with `max(env(safe-area-inset-bottom), 12px)`; `viewport-fit=cover`; `h-dvh` shells; no hover-only affordances; content max width 640 px centered on desktop. The thumb zone holds Confirm, Pick, Reveal, Finish; destructive host actions are behind confirm sheets away from the bar.

### 9.2 Accessibility requirements

- **Focus on screen change.** When the viewer's own action changes the screen (confirm, pick, finish), focus moves (built in 5.8, #52) to the new screen's `<h1 tabindex="-1">`. When a **remote** update changes the screen, focus does not move; a polite live region announces it ("It's your turn" plus the screen's line); 5.8 (#52) wired that announcement. Dialogs use `<dialog>` with native focus trap and return focus to the trigger.
- **Live regions.** `LiveRegion` (`aria-live="polite"`, `role="status"`) is mounted once in the game route shells that carry one — `Game` (covering `GameBody` and `GameSheets`) and `MeLive` — and once inside an open `Dialog`, as built in 5.8 (#52) and moved out of `GameBody` in #121; the host console has no route-shell region, because its only copy controls live in dialogs that own theirs (#124 cross-step review). `Toast` keeps its own region for local toasts, except with `announced` (#126's leave notice), whose line the route's `LiveRegion` already says. The shell or dialog owns the announcement state through `useAnnouncer` and provides it through `AnnounceContext`; `GameBody` and the shared `CopyButton` announce through `useAnnounce`, and a control outside a provider still works with a no-op. `useAnnouncer` registers its writer on a module-level active-sink stack and `announce` writes to the top one, so a route-level announcement while a dialog is open lands in the dialog's region; opening a dialog also clears the route shell's own region (through `ClearContext`), so only the active surface carries text. `useAnnouncer` clears the region and writes the line on the next tick, so a repeat of the same line is still a DOM change. The mounted region announces a remote transition into a waited-on state ("It's your turn" plus the screen's line) once, a new `resolved` once, and (#126) each player who leaves the open round once, for every live audience, the leave line first; own actions and the first view never announce, and errors that block use `role="alert"`. `game/announce.ts` is the pure copy; `game/Game.test.tsx` covers the announcement and `focus.test.tsx` covers focus only. **As built in #142** (placed in the table header by #159, which keeps it non-live: a header is not a live region and the block adds none): the standings block is a region-less read (`data-standings`), never `aria-live`, `role="status"`, `role="alert"` or `role="log"`, so a pushed score changes its rows and adds no announcement; on the game route a silent snapshot clears the route region rather than keeping stale text, and `MeLive` renders the strip without a per-view writer, so it announces nothing there either. **As built in the M5 playtest pass** (#115): the result toast is `role="region"` with the neutral label "Round result" and is deliberately **not** a second `aria-live` region, so a remote `resolved` produces exactly one announcement ("Round N is in.") from the existing `LiveRegion`; a new `resolved` replaces the toast and closes its disclosure. Dismiss is a native 44 px `<button>` (Enter/Space activate it); there is no global Escape listener, and appearing never moves focus. **As built in #121**: the five copy controls use one `CopyButton` with a stable `aria-label` (the base label) and three stacked labels in one grid cell, so the width cannot change; the visible label flips to "Copied" for about two seconds after success, or to "Couldn't copy" on failure and stays there until the next attempt, while the button remains enabled and retryable. The result is announced once through the active surface's region — the route shell, or the open dialog ("Copied", or the neutral "Try again."); the personal link stays hidden, and the room code, invite link and host's new link stay visible and selectable. Risk (WCAG 2.5.3, Label in Name): the visible "Copied"/"Couldn't copy" is not contained in the stable accessible name; the live region carries the result, axe does not check 2.5.3, and the next playtest table is the human check.
- **Table scenes (#155).** Section 7.1a owns the keyboard order, reading order, live-region copy and the rule that motion never moves focus; the two rules above apply to it unchanged.
- **Focus as built in 5.8** (#52): `Title` is `<h1 tabindex="-1">`; `GameState.cause` distinguishes an own command result from a remote snapshot; `GameBody` moves focus only for an own screen change and never on first mount. `game/focus.ts` holds the pure rule.
- **Semantics.** Hands and reveal lists are `radiogroup`s with roving tabindex, arrow-key navigation and Space/Enter select; confirm bars are real buttons with the full action text as the name; progress lists are `<ul>` with "played"/"waiting" text, not icons alone; the connection chip has a text label. As built in 5.13 (#137): the create form's pack picker is one named `radiogroup` ("Content pack") of native radios, each a 44 px `min-h-11` label row, with no duplicated fieldset name; with the profanity filter on, Adult is disabled and the group's `aria-describedby` carries the reason ("The adult pack needs the profanity filter off.") and the help line, so AT learns the option exists and why it is unavailable. The writing rows keep accessible names ("Red card 1", "Remove red card 1") in the one red list, which explains the two card types in two muted lines.
- **Legibility.** User zoom is never disabled; card text is at least 18 px; contrast per section 9.1; the document `lang` is `en`.
- **Verification.** `axe` runs in Playwright on every screen of the inventory (section 11.3); component tests assert roles and names.

### 9.3 Internationalization stance

English only in v1, but no hard-coded strings: all copy lives in `i18n/en.ts` (`as const` object of keys to strings with `{param}` placeholders), accessed through `t("key", params)` whose key and params are type-checked; counts use `plural(n, { one, other })` over `Intl.PluralRules`; numbers and dates use `Intl`. Lint: `react/jsx-no-literals` (text children) plus `no-restricted-syntax` on JSX literal values for `aria-label`, `title`, `placeholder` and `alt`. Server-owned copy (notification title/body, LLD 6) is not translated by the client. Adding a locale later means a second catalog and a `lang` switch.

### 9.4 Typed error copy (WC13)

`commands/errorCopy.ts` holds a table over `ErrorCode` of `@dc/contracts`, with per-`detail` entries typed from `DETAIL_BY_CODE`, so adding a code or detail is a compile error until copy exists. A test also iterates both tables at runtime. `errorCopy(reason, detail?, context?: "join" | "removeCard" | "removePlayer" | "reissue")` returns a message key; an unknown reason is the generic error, an unknown detail its code's copy. Codes with only detail rows below also have a bare fallback (`CONTENT_REJECTED` "That text can't be used. Change it and try again.", `NOT_PLAYABLE` "That can't be done right now."), and a bare `NOT_FOUND` with no context is the pick, vote and remove card copy.

Of the recovery column the command client (5.3) does: the re-sync (`NOT_AUTHORIZED` and `WRONG_PHASE` without a detail; `NOT_FOUND` from `pickWinner`, `castVote`, `removeCard`, `removePlayer`), the seat's `NOT_AUTHORIZED` (`seat_revoked` straight to `NeedsLink`, no detail probes) and the `RATE_LIMITED` slot lock. The rest belongs to whoever renders the screen: field focus, navigation and hiding or highlighting controls to the screen that sends the command (#48 to #50), selection to #50, and clearing the seat registry entry and cache of a revoked seat (WC15) to #51. **As built in 5.7** (#51): leave, removal and Gone clear those entries and the cache. **As built in 5.8** (#52): a revoked seat records the player's own name into the session state on every applied view, then `markNeedsLink(gameId, "revoked")` triggers the revoked WC15 branch: the key families are cleared, and the stored seat is compared with this tab's secret. If it is absent or equal, the full cleanup runs; if it holds a reissued secret, only this tab's old secret is forgotten and the newer secret, shared named app and cache are left for the tab that holds the reissue. NeedsLink shows "You were playing as X" after the registry entry is gone, and a transient probe failure clears nothing. Host sign-out is still unowned.

| Code (detail) | User text | Recovery |
|---|---|---|
| `NOT_AUTHORIZED` | "You can't do that in this game." | Re-sync (no detail means an ordinary role rejection; revoked seats carry `seat_revoked`) |
| `NOT_AUTHORIZED` (`sitting_out`) | "You're sitting this round out. You'll be dealt in next round." | None |
| `NOT_AUTHORIZED` (`own_card`) | "You can't vote for your own card." | None |
| `NOT_AUTHORIZED` (`seat_revoked`) | "Your link was replaced. Ask the host for the new one." | `NeedsLink` directly, no probe; seat registry entry and cache cleared |
| `WRONG_PHASE` | "That isn't available right now. The game has moved on." | Re-sync view |
| `WRONG_PHASE` (`finished`) | "You've already finished writing." | None |
| `STALE` | "The round changed while you were choosing. Take another look." | Keep selection if still valid, re-render |
| `NOT_IN_HAND` | "That card isn't in your hand any more." | Clear selection |
| `ALREADY_SUBMITTED` | "You've already played a card this round." | Info; view shows it |
| `ROOM_FULL` | "This game is full." | Back to Home |
| `ROOM_FULL` (`join_cap`) | "This game can't take any more joins." | Back to Home |
| `NAME_TAKEN` | "Someone here already has that name. Try another." | Focus name field |
| `CONTENT_REJECTED` (`EMPTY`) | "Write something first." | Focus field |
| `CONTENT_REJECTED` (`TOO_LONG`) | "That's too long. Trim it down." | Focus field |
| `CONTENT_REJECTED` (`INVALID_CHARS`) | "That has characters we can't use." | Focus field |
| `CONTENT_REJECTED` (`PROFANITY`) | "This word isn't allowed in this game." | Flag the changed cards (6.3) |
| `PAUSED` | "The game is paused until more players join." (#129: no "third player"; the count is on the paused screens) | Show invite share |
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

Gates and failures: `CLIENT_OUTDATED` "Update required" (reload); `unauthenticated` "Please sign in again" (refresh once, then `NeedsLink` or sign-in); `invalid-argument` (shape) "Something went wrong in the app. Reload and try again" (client bug, no retry); `aborted`/`unavailable`/`deadline-exceeded` "Still trying..." then "Couldn't confirm. Tap to retry."; `internal` on a command "Couldn't confirm. Tap to retry." (the outcome is unknown); offline "Waiting for a connection. Not played yet." (screens pick among the three from the slot state and `conn`); `resource-exhausted` "This game has reached its limit."; App Check probe failure "We couldn't verify this browser."

## 10. Performance and resilience

### 10.1 Budgets and splitting

| Budget | Limit (gzip) | Enforced by |
|---|---|---|
| Entry for `/g/:id` (HTML + CSS + JS needed for first paint) | 300 KB | `scripts/check-web-size.ts` in `verify` (LLD 0 section 8) |
| Any lazy chunk | 60 KB | same |
| Service worker | 40 KB | same |
| CSS | 20 KB | same |

**As built in 6.2** (#158): the table scene added about 2.6 KB gzip to the entry script and 0.1 KB to the stylesheet (index script 244.2 to 246.9 KB, CSS 4.7 to 4.8 KB), well inside the 300 KB and 20 KB budgets; the sprites are procedural SVG, so no image assets.

`check-web-size.ts` (built in #14) takes a KB as 1000 bytes and measures level-9 gzip. Entry is `index.html` plus every script, modulepreload and stylesheet it references; a lazy chunk is any other `.js` file; the service worker is `sw.js` (skipped while none exists); CSS is checked per file; a missing `dist/index.html` or a referenced file that is absent is a failure. Until the `/g/:id` route exists the entry is the placeholder shell, so the 300 KB budget is re-proven in 5.1 and 5.8. With the data layer (5.2, #46) the entry measures 256.4 KB. Two web-only changes keep it there; without them it was 306.0 KB:

- **`re2js` is stubbed.** `vite.config.ts` aliases `re2js` to `apps/web/re2js-stub.js`, whose `RE2JS.compile` throws. In `@firebase/firestore` 4.20.0 the browser build imports it in `dist/common-*.esm.js` (`RE2JS.compile`, used only by the pipeline expressions `like`, `regex_contains` and `regex_match`, reached only through `isPipeline` branches), plus bare `import 're2js'` lines in `index.esm.js` and `pipelines.esm.js`; no other installed package imports it. This app runs no pipelines. **Risk on a Firebase upgrade:** a version that uses `re2js` elsewhere would throw at run time, not at build time, so re-check the import sites on every upgrade. `scripts/web-build.test.ts` fails if the alias stops applying (the library back in the bundle).
- **No popup or redirect resolver.** Auth is created by `authOf` (section 3.1) instead of `getAuth`.

Checked once with a throwaway page in headless Chrome against the emulators (#46), using the real `authOf`, persistence, server read and alias: anonymous sign-in, the session restored after a reload, the cached snapshot painted, a document listener, a rounds query and server reads, with no stub error. The 5.4 end-to-end flow (#48) then ran the app itself through email-link and custom-token sign-in, the view listener, the persistent cache across reloads and a second tab, and the lobby's commands, against the emulators in chromium, with no console error or warning. Production, staging and other browsers are unproven. With the 5.4 screens the entry measured 272.0 KB. With the 5.5 screens it measured 266.1 KB gzip of JS. **As built in 5.6** (#50) the staging build's entry — `index.html` plus the entry JS, the modulepreloaded `kit` chunk and the stylesheet, measured by `scripts/check-web-size.ts` at level-9 gzip — is **283.4 KB** after the review fixes (283.2 KB at the step's first build), inside the 300 KB budget. **As built in 5.7** (#51) it is **285.7 KB**, with `HostConsole` and `History` as lazy chunks at 3.3 KB and 1.1 KB gzip; no dependency was added and the Board is not split. The writing prompts remain a separate lazy chunk (0.8 KB gzip). **Re-proved in 5.8** (#52) at **288.1 KB**, with `sw.js` at **0.7 KB** gzip (13 precache entries), CSS at **3.9 KB**, the writing prompts at 0.8 KB, `HostConsole` 3.3 KB, `History` 1.1 KB, `HostHome` 2.2 KB, `emailLink` 0.5 KB and `HostFinish` 0.8 KB; `retryPolicy`/`kit`/`index` are reached from the entry. The worker is hand-registered, so `workbox-window` never enters the bundle. The M5 playtest pass (#115) added no dependency and moved the result into the fixed toast described in §7.1; the entry was not re-measured in that step.

Lazy chunks: `messaging` (loaded when notifications are enabled), Host console, History, Settings editors, writing prompts (a 0.8 KB gzip chunk dynamically imported from Write; V6 asserts it is absent from the entry and under 60 KB), sign-in (email-link helpers; as built in 5.4 the two host screens are lazy chunks, while the Firebase email-link functions they call sit in the entry through `app/live.ts`). Firebase is imported by function only (`firebase/app`, `auth`, `firestore`, `functions`, `app-check`, `messaging`); no Analytics, Storage, Database or compat packages (lint bans `firebase/compat`). Contracts are imported through the package index so zod tree-shakes to the schemas used. Images are SVG or small PNG; fonts are the system stack (no web font blocking render).

### 10.2 Firestore persistence decision

Persistent local cache with `persistentMultipleTabManager()`, per app. Implications:

- **Stale views.** A cached view can be days old. It paints immediately but is flagged `confirmed = false` and never enables commands (WC14); `expectedVersion` still guards the five round commands even if a stale tab slips through.
- **Anonymity.** The cache holds only documents this viewer was allowed to read (own view doc, shared spectator doc, round docs), all already redacted, so it exposes nothing new on the device. On a shared device it would expose the previous player's hand, so "Leave this device", removal (tombstone applied) and `signOut` call `terminate(db)` then `clearIndexedDbPersistence(db)` and `clearGameLocal(gameId)` (the `dc.draft`, `dc.votes`, `dc.sel` and `dc.intent` keys); the Gone screen does the same. **As built in 5.7** (#51): `session/cleanup.ts` does the four key families, the seat secret, the registry entry, a guarded sign-out of the named game app, and the named game app's cache, after the session is final (dispose, then terminate, then clear). The default app is not cleared or signed out because its cache covers every game a host hosts; host sign-out is still unowned.
- **Rounds.** Round docs are immutable apart from `redacted` rewrites; the History listener syncs deltas (section 4.1), so the cache never keeps a removed card's text once the client connects.
- **Fallback.** If persistence cannot start (private mode, quota), the SDK falls back to memory cache and the app proceeds without the "Saved copy" paint.

### 10.3 Resilience

- **Error boundaries.** One at the app root (reload screen with "Copy diagnostics"), one per route, and one around each game screen so a rendering bug in `JudgeReveal` cannot blank the whole app; boundaries log nothing (no card text); the diagnostics string holds app version, `CONTRACT_V`, last `sv`, last error codes and no identifiers or text.
- **Flaky networks.** All calls use the retry layer (5.2); listeners re-attach with backoff; the connection chip shows `Saved copy`, `Offline` or `Reconnecting`, and nothing when live or before the first view (the mockup's "Live" chip is a design aid only).
- **Loading skeletons** match each screen's layout (hand: seven card slots; reveal: n bars; progress list), shown until the first applied view or round doc, with a 10 s escape to a retry card. The skeletons and retry card for the entry and writing screens are built with those screens (5.4 to 5.5). **As built in 5.8** (#52): a round screen whose round region has not arrived renders a shaped skeleton through the existing `Loading` escape card (hand: seven slots; reveal, judge-wait, submitted and sit-out: three progress bars) instead of `null`. The result toast keeps its own skeleton in the same fixed bottom slot (M5 playtest pass, #115), so the doc arriving cannot move the screen; on `Over` the skeleton is inline with the rest of the result.
- **Analytics.** None (section 1). Errors are visible to us only through server metrics (`dc_client_outdated_total`, `dc_api_invalid_total`, `dc_appcheck_denied_total`, LLD 5 section 9). No card text, names, secrets or ids leave the device other than in the calls that need them.

## 11. Testing

### 11.1 Component tests (`bun test apps/web/src`, LLD 0 section 6)

- Runner: `bun test` with `--preload apps/web/test/setup.ts` (happy-dom global registration), `@testing-library/react`, `@testing-library/user-event`. Vite-only imports (`virtual:pwa-register`, `import.meta.env`) go through `src/firebase/config.ts` and a small `test/fakes` so tests need no Vite. Conflict 10 covers the CI wiring.
- **Fixture strategy.** The Projector's golden tests (LLD 2 section 11.5) export each `(state, viewer)` cell as a committed `ViewDoc` at `packages/contracts/fixtures/views/{state}__{viewer}.json` (43 cells, cell name with `/` → `__`; regenerated by `bun run fixtures:views`, which CI runs immediately before `git diff --exit-code`; a change to a golden still needs its `PROJECTOR_REV` bump). These are view-region docs only (no `draft`/`draftSeq`; the Store writes the draft region on a draft save, the web reads it from its own `ViewDoc`, and the tests that need it compose it in 5.5), so the files hold `players[].name` but no standalone `RoundDoc` (5.5/5.6 export round fixtures if their tests need them). The loader (`apps/web/test/fixtures.ts`, built in 5.2) reads them raw (`raw`) or parsed with `ViewDocLooseSchema` (`parsed`), so a schema drift fails there. `test/fakes/fakeGameDeps.ts` drives a real `GameSession` with a manual clock, recorded listeners and a scripted `command` transport (5.3: each call is recorded and answered by the test). As built in #31: `packages/contracts/test/views-fixtures.test.ts` parses all 43 files with the loose schema, and the exporter is test-side code in `privacy-test/`.

| Test | Assertion |
|---|---|
| Coverage | Every `YouTurn` value and every `audience` appears in at least one fixture; `screenFor` maps every fixture to a screen; no fixture maps to `unknown` |
| Render per fixture | Each screen renders without error or console output; roles and names present |
| Reveal order (E10) | For JUDGING fixtures the DOM order of `[data-card]` equals `round.reveal` order; re-render and reorder the unrelated `players[]` keeps it |
| Anonymity DOM | No element contains both a reveal card and any `players[].name`; no owner text in JUDGING/SUBMITTING fixtures; title contains no card text |
| Reducer | `applyViewDoc` is monotonic in `(version, viewsRev)` lexicographically: ignores a lower pair, accepts an equal pair, accepts the same `version` with a higher `viewsRev` (rebuild) and then discards a cached snapshot at that `version` with the lower `viewsRev`; ignores lower `draftSeq`; flags `schema > VIEW_SCHEMA`; handles `view: null` |
| Command result | `applyCommandResult` accepts `response.view` when `view.version >= current`, ignores a lower one, never reads `response.version` for ordering (replay with `version < view.version` still applies the view), and leaves `draftRegion` and `viewsRev` unchanged |
| Envelope and enums | A raw doc with `schema = VIEW_SCHEMA + 1` (and otherwise unparseable fields) blocks with the update screen without calling the parser; a doc with an unknown `you.turn`, `phase`, `status` or `audience` string parses with the loose schema and shows "Update needed" (`screenFor` returns `unknown`), keeping the app running; any other loose parse failure shows the same banner and keeps the last view |
| Revoked seat | With a fake Auth whose `onIdTokenChanged` error callback is never called: a forced `getIdToken(true)` rejecting with `auth/user-token-expired` (on visible, `online`, listener `permission-denied`) goes to `NeedsLink`; a network error does not; a command answered `NOT_AUTHORIZED/seat_revoked` goes to `NeedsLink` |
| Join key | The join `idempotencyKey` is written only to `sessionStorage`, reused on a retry (also after a reload of the tab), deleted once the session and secret are persisted, and appears in no `localStorage`, IndexedDB, `console` or diagnostics string |
| Command client | Fake transport: transient errors reuse the key and frozen `expectedVersion`; schedule is 0.5/1/2/4/8 s with jitter (fake timers); `ok:false` never retries; `RATE_LIMITED` locks the slot; `CLIENT_OUTDATED` blocks; second tap on a slot is a no-op |
| STALE | After the STALE reply: selection retained when the card still exists, cleared when it has gone, toast shown, no resend |
| Drafts | `merge3` properties (idempotent, commutative on disjoint edits, honors remote deletions); debounce 1.5 s; one in flight; flush on hidden; Finish gating on `you.cardsLeft` |
| Draft own echo ([A]->[B]->[C]) | One card typed `A`, save of `[A]` in flight; card edited to `B`; the listener delivers the echo `[A]` (`draftSeq = s`) before the response; card edited to `C`; response `s` arrives; next save. The editor never shows `A` again, the final server draft is exactly `[C]` (not `[C, A]` or `[B, A]`), and no merge runs for the echo. Variant with a genuine remote edit buffered during the flight (`draftSeq` above and below `s`) keeps both sides' cards |
| Pack picker (5.13) | `HostHome.test.tsx`: Family is checked by default in one named `radiogroup` (no duplicate fieldset name); the help line says the pack supplies green and the player writes red; with the filter on Adult is disabled, the reason shows and `aria-describedby` names both paragraphs; with it off both are offered and only the help describes the group; choosing Adult then turning the filter on resets to Family, disables Adult and still creates; `createGame` always sends `settings.pack` (`family` default, `adult` when chosen); the rows are 44 px and native radios |
| Pack read-only (5.13) | `Lobby.test.tsx`, `HostConsole.test.tsx` and `rounds.test.tsx`: one "Content pack: Family" line for a player, a host, the console's lobby settings and a lobby spectator on the Board, with no radio, picker or select; turning the filter on sends `{profanity: "on", pack: "family"}` in one patch; an unknown id reads "Unknown pack" |
| Red-only writing (5.13) | `Write.test.tsx`: no `tablist`, `tab` or `tabpanel`; no green label, field or count; the red count tracks `you.writeTarget` and "Still to go" tracks `you.cardsLeft.red`; examples are red prompts; empty, late-joiner and profanity-row copy survive; a composed green draft never renders; a pre-pack view (`writeTarget.green 3`) shows the unsupported state with no textbox or Finish; Finish is still gated on `{0,0}`, clean and no save |
| Writing primer (#150) | `Write.test.tsx` "Writing primer (#150)": heading, three round lines and exactly three pairs render (P1); the primer precedes the red list (P2); no button, link, input or tab stop in it (P3); a PLAYING late joiner's live green text never appears and the primer text is identical with and without it (P4). `writingPrimer.test.tsx`: the component source reads no game state, view, round, draft, `@dc/engine` or `@dc/contracts` (P5); the `write.primer*` catalogue has exactly three non-empty pairs and no value mentions pack, family, adult or deck (P6) |
| Writing copy and full draft (#124) | `Write.test.tsx`: both type lines render with their examples (and neither in the pre-pack state); a full draft while `status` is `writing` shows the prompt naming Finish writing, as a `<p>` outside every `[role="status"]`/`[aria-live]` region; the prompt follows Finish, so it is absent with cards left, while a local edit is dirty, and when `ready` |
| Writing scene seats (#160) | `seatCaption.test.ts`: count from `progress` red, finished copy, late joiner and null fallback (W1). `TableScene.test.tsx` "writing scene seats (#160)": the meter's role, bounds, value and name, and its absence on finished, departed, late-joiner and other bases (W2); counts only, no `cardsLeft` or hand text (W3); a rev-5 doc with no `progress` (W7); the late joiner scene (W6); primer before the red list (W8); finished seat and Ready in the scene (W5). `Write.test.tsx` (W4): own draft is the only draft text. `slots.test.ts` (W9): caption plus meter fit the 39 px slot. W10 (axe, no horizontal scroll at 390x844) is the slice gate's e2e |
| Writing progress (#132) | `Write.test.tsx`: "Others writing" lists every other writer's "Name: n of m red", not the viewer or a ready seat, absent when nobody else writes, "n red to go" rows for a rev-5 doc; `Ready.test.tsx`: only writing seats, never a PLAYING submitter, "Everyone else is ready." only with no writer (a rev-5 doc lists its writers as "n red to go"); `viewSemantics.test.ts` W4: `progress` is non-null exactly when `cardsLeft` is and agrees with it |
| View semantics (#124) | `viewSemantics.test.ts`: LOBBY seats are `writing` with `turn` `lobby` and null `writeTarget`/`cardsLeft` for every seat; `cardsLeft` is non-null exactly while writing against a target (writer, ready, active, late joiner), including `{0,0}` for a full draft; a finished writer is `ready` with null counts while the phase is still WRITING |
| Ready and console copy (5.13) | `Ready.test.tsx` and `HostConsole.test.tsx`: Ready counts read "Name: 4 of 10 red" (#132; was "Name: 4 red to go") with no green; the console's playability line is supply wording ("62 red cards in play"), and a composed 6-player pack game's 150-red reserve reads "150 red cards in play", never written |
| Copy feedback (#121) | `ui/CopyButton.test.tsx`: success (one copy, visible "Copied", revert, stable name, one announcement), failure ("Couldn't copy", persists, retryable), the three labels in one grid cell with inactive ones `invisible`, timer cleanup, and two overlapping copies where the latest result wins. `Sheets.test.tsx`, `Me.test.tsx`, `HostConsole.test.tsx` and `Game.test.tsx` cover the five call sites, the hidden personal link, the visible new link on failure, the dialog's own region, a repeated copy still changing the region, and exactly one explicit `[aria-live="polite"].sr-only` region on the route shells that carry one (`Game`, `MeLive`), plus one inside an open `Dialog`; the console has none at rest and announces inside its dialogs, and a route-level announcement while a dialog is open lands in the dialog's region |
| Prompt set (5.13) | `prompts.test.ts`: only `RED_PROMPTS` is exported and `pickPrompts` returns three distinct red prompts with an injected picker |
| Error copy | Every `ERROR_CODES` entry and every `DETAIL_BY_CODE` pair has copy; every key in `en.ts` is used; lint finds no literal UI strings |
| Notification status | Table over (iOS or not) x (standalone) x (PushManager) x (permission) gives the expected `NotifStatus`; the permission request is only reachable from a click handler (M7) |
| Theme and gates | `dc.theme` System / Light / Dark, `data-theme` and the two metas; soft `sv` once per higher version and a dismissal; worker update store; own-change focus and the one live region |
| Fragment | `#k=` captured, rejoin called, fragment stripped only after a definitive result; transient failure keeps it; the secret appears in no `history.state`, `console`, storage key or URL after redeem |
| Tokens | WCAG contrast of every token pair meets 4.5:1 / 3:1 (`styles/tokens.test.ts`); no motion utility lacks `motion-safe:` (`styles/motion.test.ts`) |
| Local cleanup (WC15) | Seed `dc.draft.g`, `dc.votes.g`, `dc.sel.g.*`, `dc.intent.g.*` (and another game's keys); leave, removal and Gone each remove exactly game g's keys and the cache, not the other game's |
| Notification coverage | Fixtures for WRITING (`write`, unfinished), resumed-after-pause and judge-changed show the your-turn banner, title and badge; finishing writing clears them |
| Text limits | Counters and hints read `TEXT_LIMITS`; no numeric literal 24/80/140 in `src` |
| Error copy (revoked) | `NOT_AUTHORIZED/seat_revoked` goes straight to `NeedsLink`; no detail triggers the token probe |
| Isolation | Static test: `apps/web/src` imports only `@dc/contracts` among workspace packages, no `@dc/engine` (LLD 0 P5) |

**As built in 5.5** (#49): `drafts/merge.test.ts` covers D1 (the key cases, mirroring the Engine `clean()`) and D2 (`fast-check` properties: no duplicate key, idempotent, disjoint edits commute as sets, local order survives). `drafts/draftStore.test.ts` covers D3 (own echo before and after the response, and the count-changing save with no `draftSeq`), D4 (buffered remote snapshots above and below the in-flight `s`, latest wins, no save when the merge leaves `local === base`), D5/D7 (boot merge and the mirror shape, throttle, restore and finish clear), D6 (1.5 s debounce, one in flight, one more queued, flush, dispose), D8 (PROFANITY row flags only, other details form-level) and D9 (Finish gating, flush then finish, a rejected finish keeps the mirror). `screens/Write.test.tsx` and `screens/Ready.test.tsx` cover W1, W2, W4 and W5; `Game.test.tsx` covers W3. Draft regions are composed in the tests (no new view fixtures).

**As built in 5.6** (#50): `screens/rounds.test.tsx` renders all 43 committed fixtures through `GameBody` and asserts each `screenFor` screen with no console output, then covers Hand (R2), Submitted (R3), Judge waiting (R4), the judge and non-judge reveals (R5/R6, reveal order and the anonymity DOM), Sit out and Paused (R7), the Board spread (R8) and Over (R12). `ui/Card.test.tsx` covers the structural Card (R9). `screens/selection.test.tsx` covers the `dc.sel.*` key, restore and clear rules (R10), and the Hand tests cover STALE keeping or clearing the selection without a resend. `screens/resultPanel.test.tsx` covers the skeleton, winner/also-played/absent copy, `[card removed]`, Dismiss writing the registry and the no-tab-flag rule (R11). The M5 playtest pass (#115) extends it: the wrapper is `fixed` and `pointer-events-none` (the panel is `pointer-events-auto`) and a sibling after `<main>`, the skeleton takes no taps, and the layer's inset comes from the measured `[data-confirm-bar]` height plus the screen's bottom padding (0 with no bar); a `ResizeObserver` stub covers the `GameBody` wiring and its re-query on a screen with no bar; a ten-fake-minute advance leaves the toast up, and a matched control (same session, result already seen) has the same positive-delay raw-`setTimeout` schedule and fake-clock counts, so the toast adds no timer; the winner line shows while one native, closed-by-default disclosure holds the rest behind a capped scroll and closes again for a newer `resolved` in the same element (state reset during render, so no old-open frame and no focus drop); Dismiss is a native 44 px `<button>` in a sticky footer; `Game.test.tsx` pins exactly one `[aria-live]` message for a remote `resolved` and that `[data-result]` is not live; both mounts use the neutral label "Round result". `GameSession.test.tsx` T17 covers the all-rounds query (R13): once, keyed by `round`, last good map on a parse failure, query errors tolerated, no per-round read, dispose detaches. Round docs are composed by `test/fixtures.ts` `roundDoc(n, over?)`; no new committed fixtures. **#129:** `screens/rounds.test.tsx` covers the pause reason on Paused (count singular and plural, the resume copy, the late-joiner writers line after the count, the writers named instead of the count when they cover `needed`, Share and Me), the host's console link and no End game button (none for a non-host), the reason on the Board for spectators and the unseated host (who needs 2: their seat has left too), a WRITING-paused Board with no "keep writing", nothing when not paused, and that no catalogue string says "a third player"; `Write.test.tsx` and `Ready.test.tsx` cover the WRITING reason line. **#126:** `screens/departureNotice.test.tsx` covers the leave notice (the four variants, once, by name, another round's or a pre-play departure not shown, one `[aria-live]`, Dismiss writing `seenDepartures` and a remount not replaying it, the spectator Board, no card or player ids in the text or labels); `game/announce.test.ts` covers the one announcement per departure for the player, host and spectator audiences; `session/registry.test.ts` covers `markSeenDeparture`.

**As built in 5.7** (#51): `screens/HostConsole.test.tsx` covers H1 to H8 (seated and unseated host, the non-host redirect, room code/players/waitingOn/playability, lobby settings only, remove player and reissue, early reveal in the console (and none on JudgeWait, #114), pass, end, typed delete, remove card and the below-minimum copy); `screens/History.test.tsx` covers H9 (one query, "No rounds yet", every round field, `[card removed]`, host-only remove, the Over link); `routes.test.tsx`, `Game.test.tsx` and `Lobby.test.tsx` cover the links and redirects; `session/cleanup.test.ts`, `lib/storage.test.ts` and `GameSession.test.tsx` cover C1 (the four key families, one game only, a failing registry step, the departed/gone transition, cached absence and plain dispose); `commands/host.test.ts` and the contracts/callable T1 cover C2 (lenient parsing, one delete key, `NOT_FOUND` success, one-shot reissue and its copies). The local cleanup row and the error-copy table now have their 5.7 assertions.

**As built in 5.13** (#137): `HostHome.test.tsx` covers the picker (Family default, the profanity gate, the Adult-to-Family reset and its disabled reason, the exact `createGame.settings.pack`, 44 px radiogroup rows); `Lobby.test.tsx`, `HostConsole.test.tsx` and `rounds.test.tsx` cover the read-only pack line for each audience (including a lobby spectator on the Board), the console's lobby settings and the filter-on `{profanity, pack}` patch; `Write.test.tsx` covers the red-only screen (no tab or green element, red counts and pill, red examples, empty/late-joiner/profanity copy, Finish gating, a composed green draft that never renders, and the pre-pack unsupported state built from the unmodified golden); `HostConsole.test.tsx` also composes a 6-player pack-game playability (150 red / 120 green) so the reserve cannot be reported as written; `Ready.test.tsx` covers the red-only counts; and the new `i18n/prompts.test.ts` covers the red-only prompt set. The golden `writing__player-writer.json` is unchanged: `Write.test.tsx` composes its green-0 views and draft regions in the test, as 5.5 did.

**As built in #121**: `ui/CopyButton.test.tsx` covers C1–C4 (success, failure, the shared grid cell and stable name, and timer cleanup) and two overlapping copies where the latest result wins; `ui/Sheets.test.tsx` covers the room code, invite link and save-link call sites and the dialog's own region, including a repeated copy that still changes it; `screens/Me.test.tsx` covers the personal link on success and failure and the one explicit Me region; `screens/HostConsole.test.tsx` covers the new-link copy on success and failure in the dialog's region and that the console has no route-shell region at rest; `screens/Game.test.tsx` covers a share-sheet copy announcing in the dialog's region rather than the route's, a repeat still changing it, and the one explicit region on a non-`GameBody` route state. `Dialog` owns a region inside the modal, clears the route shell's own region when it opens, and puts its writer on top of the active-sink stack, so a route-level announcement while it is open lands in the modal and only the active surface carries text. The three existing `GameBody` region tests now render `Game`, and the console's `role="status"` assertions use `getAllByRole` because the region is present. The new control adds no dependency and no motion utility.

### 11.2 End to end (Playwright, `e2e/`, emulators, `vite preview` built with `--mode emulator` (`.env.emulator`), LLD 0 section 6)

Multiple browser contexts play one game against the Node bundle with `PUSH_SENDER=fake` (LLD 6 section 4.5) and the emulator clock.

**As built in 5.4** (#48): `bun run test:e2e`; `playwright.config.ts` runs chromium desktop (1280) and Pixel 7, one worker, no retries, against `vite preview` on `127.0.0.1:5002`. Every context aborts requests that leave the machine and fails the test on one (Firestore's own `cleardot.gif` connectivity check is aborted without failing) and on an uncaught page error; each test starts from an empty Firestore. The host signs in with the link read from the Auth emulator's `oobCodes`. Specs: `smoke` (the build reaches the emulators), `join` (E1), `membership` (remove, leave, start), `return` (reload, second tab, personal link opened and pasted, switch question), `draft` (5.5: two devices on one seat converge on a draft and a reload restores it). Of the table below only E1 is complete; `return` covers parts of E4 (reload) and E5 (second device by link, fragment stripped), not "Saved copy", the stalled stream or reissue. **As built in 5.5** (#49): E2 is partial. `draft.spec.ts` writes two cards on one device, opens the same seat on a second device by `#k` link, converges an edit back to the first and restores the draft across a reload; `membership.spec.ts` now asserts the write screen after Start. Offline typing and the offline flush, and the second-tab draft race, remain 5.8 (#52). The emulator clock and `PUSH_SENDER` are not used yet.

**As built in 5.6** (#50): `e2e/full-game.spec.ts` is E3's main path. A host and two joiners (three seated), target 2, each write ten red and two green, Start, then at least two rounds with the judge changing, the result toast each round and FINISHED/Over on all three devices. Each round screen carries `data-round` (the round number only, never card text or ids); the spec asserts it increments by one per round and that exactly the non-judges played. It runs `test.slow()` in both the desktop and Pixel 7 projects. E3 still leaves to 5.7 (#51): reveal order across a reload and a `passJudging` change of judge mid-round. The spec does not assert the anonymity DOM (the component tests do) or exercise a real People's Choice vote (M8; the component test composes `finished__player` with awards).

**As built in 5.7** (#51): `e2e/host-console.spec.ts` covers E-1 to E-4 on both projects: a stalled judge is passed by the host and the next judge picks, with the remaining cards in the same order after the new judge's own card returns to their hand (E3/E6/E10); a reissue sends the old `#k` device to `NeedsLink` and the console shows the new link (E5); a mid-game removal clears that device's four key families and leaves another game's alone (E7/WC15); and a typed delete sends every open device to Gone and removes the host's registry entry (conflict 23's open-tab half, WC15). The E5 spec sends a command (`leave`) from the reissued seat rather than relying on a reload: the Auth emulator grants a refresh even after `revokeRefreshTokens`, so a reload can keep the old session on its cached lobby, while the stale `ep` claim is deterministically refused `NOT_AUTHORIZED/seat_revoked` on the next command (section 3.3). The spec is `test.slow()` and polls deletion for up to 60 s; it asserts only screens and keys, not collection emptiness (integration owns that). Reveal order across a reload and E9's offline half remain unproven.

**As built in 5.8** (#52): `e2e/a11y.spec.ts` walks the reachable inventory — including Write, Ready, Switch seat, Sit out, the result toast and History from Over — and scans every screen in light and dark with `@axe-core/playwright`, failing on serious or critical (including `color-contrast`) at both the 1280 and Pixel 7 projects, with reduced motion. `e2e/offline.spec.ts` covers E9 (offline shell, cached view, disabled commands, a dirty draft flushed on reconnect, a command held across the offline window and resumed on `online`, one submission in the view) and E11 (two tabs, one seat, one submitted card, and the loser's `ALREADY_SUBMITTED` info). The helper sets `data-theme` around each scan. The two unreachable screens are named under "Not proven here". The M5 playtest pass (#115) adds the result-toast geometry to that walk: at the 1280 and Pixel 7 projects, on a result page that shows a `[data-confirm-bar]`, the checks run in both themes — with the page scrolled to the top and the green card asserted in the viewport, then to the bottom where the sticky bar sits on the viewport edge, Dismiss is at least 44 px tall and the toast's box intersects neither the bar nor the green card — and after opening the disclosure Dismiss is still in the viewport and clicks, leaving the `[data-screen]` box as it was under that scheme. The `data-theme` reset sits in a `finally`, so a failure cannot leave the rest of the walk dark. The e2e observes the draft and the submission count but does not read the view `version`; the one-bump rule is unit-tested in `commands/client.test.tsx` and `viewReducer.test.ts`, not observed through Playwright.

**As built in 5.13** (#137): the writing helpers in `e2e/support/game.ts`, `e2e/full-game.spec.ts`, `e2e/offline.spec.ts` and `e2e/a11y.spec.ts` write ten red cards and click no green tab (`writeCards` also asserts no tab exists); `e2e/draft.spec.ts`'s "Still to go" assertions are red-only. The specs still reach Hand/Over and the axe walk the same way; none of them asserts the pack picker through Playwright, and the create form's radiogroup/axe proof is the component test plus the slice gate's `a11y` walk of the host page.

| # | Scenario | Key assertions |
|---|---|---|
| E1 | Host signs in (emulator oobCode), creates game, 3 players join by code and invite | Join in under 10 s with no account; room code and link work; name conflicts show copy |
| E2 | Write cards (offline typing, reload mid-draft, second tab) | Draft restored; counters from `you.cardsLeft`; Finish gated; `ready` screen |
| E3 | Play a full round to a winner and to FINISHED | Hand, submitted, judge reveal, result toast, over/history; reveal order stable across reload and `passJudging`; no owners before result |
| E4 | Return after reload / closing the browser | Same screen and hand; cached paint then confirmed; "Saved copy" chip offline; with the listener's stream stalled, a poll returns the server's newer version (section 4.3) |
| E5 | Rejoin on a second device via `#k` link | Fragment stripped after redeem; both devices live; host reissue sends the first to `NeedsLink`; old link shows invalid-link copy |
| E6 | STALE | Judge selects a card, host passes judging, judge confirms: `STALE` toast, selection cleared, no state change |
| E7 | Removed player | Local draft, votes, selection and intent keys cleared; tombstone screen, "Watch" fallback to spectator doc; spectator-disabled message |
| E8 | Push denied and unsupported | Context with notifications denied: banner copy, your-turn banner on open, title and badge set; no `registerPush` call; CDP `ServiceWorker.deliverPushMessage` shows a notification with `tag`, click opens `/g/{id}` |
| E9 | Offline and reconnect | `context.setOffline(true)`: shell loads, commands wait, draft edits kept; back online: poll, flush, retry with the same key (one version bump) |
| E10 | Outdated client | Server `MIN_V` raised in a test build: hard block screen, reload recovers |
| E11 | Two tabs, one seat | Double submit yields `ALREADY_SUBMITTED` info and one submission |
| E12 | Second game on one browser | Joining game B leaves game A and the host session signed in (named apps) |

### 11.3 Accessibility, visual, device matrix

- **Axe.** `@axe-core/playwright` runs on each reachable screen of section 7.2 in light and dark, at 390 px and 1280 px, failing on any serious or critical violation (including `color-contrast`), with reduced motion. As built in 5.8 (#52) the matrix lives in `e2e/a11y.spec.ts`; component tests add role and name assertions (happy-dom cannot compute contrast). The "Update required" and "Update needed" screens remain unreachable (see "Not proven here"). #121 adds no e2e change: the existing personal-link helper (`e2e/support/game.ts`) finds the stable "Copy personal link" name, and the slice-gate axe walk covers the Me control and the screens it scans. The share-sheet, save-link and host new-link controls are covered by component tests and the next playtest, not by axe.
- **Visual regression stance.** No pixel-diff gate in v1 (font and engine variance cost more than they catch at this size). Playwright saves screenshots of the six wireframed screens at three viewports as CI artifacts for human review on each PR; revisit `toHaveScreenshot` for the Card component only if styling regressions appear.
- **Device matrix.**

| Tier | Targets | Gate |
|---|---|---|
| PR gate (LLD 0 e2e) | Chromium desktop 1280, Chromium mobile emulation (Pixel 7 profile) | Every PR |
| Nightly | WebKit with iPhone 14 profile, Firefox desktop | Non-blocking (conflict 10) |
| Manual before launch and after any worker change | The LLD 6 section 10.4 checklist: Android Chrome (installed and tab), iOS 16.4+ Safari tab and installed PWA, desktop Chrome/Firefox/Safari | Release checklist |

## 12. Invariants

### 12.1 HLD C1 to C4

| Inv | Mechanism | Tests |
|---|---|---|
| **C1** The client never computes outcomes | Imports only `@dc/contracts`; turn, counts, playability and awards arrive in `GameView` (`you.turn`, `cardsLeft`, `host.playability`); `screenFor` only maps enums to screens; no optimistic game state (WC2) | Isolation test; render-per-fixture; command client tests |
| **C2** Correct after being closed for days | Boot reads one view doc (and at most one round doc); no dependency on prior snapshots; poll on open and focus | E4; reducer tests; cached-boot confirmation test |
| **C3** Every command carries an idempotency key; retries are safe | One UUIDv4 per intent, reused for transport retries (WC3); `expectedVersion` frozen; ledger and `fp` on the server | Command client tests; E9 |
| **C4** Degrades without push | Section 8.2: banners, your-turn banner on open, title and badge, `NotifStatus` UI, no feature requires push | Notification status tests; E8 |

### 12.2 New invariants (WC)

| # | Invariant | Mechanism and tests |
|---|---|---|
| **WC1** | The applied view's `(version, viewsRev)` pair never decreases lexicographically (command results: `view.version` never decreases) and the draft region's `draftSeq` never decreases; unknown `schema` blocks, checked on the raw envelope before parsing | `applyViewDoc`, `applyCommandResult`; reducer, command-result and envelope tests |
| **WC2** | UI game state is derived only from the latest applied `GameView` plus local-only state; a command's effect appears only after a view is applied (no optimistic update) | Single writer `GameSession.apply`; E3, command tests |
| **WC3** | One idempotency key per user intent, reused for every retry of that intent; `expectedVersion` for the five required commands equals `view.version` at tap time and is not recomputed | `Intent`; command tests |
| **WC4** | An unknown outcome is never shown as success | "Not confirmed yet" state; E9 |
| **WC5** | Reveal cards are rendered in `round.reveal` order, keyed by `submissionId`, with no owner shown before the round doc; no card text, name or id appears in the title, URL, logs, notification copy or analytics (none exists) | Reveal-order and anonymity DOM tests; lint (no `console`, no `sort` on reveal paths) |
| **WC6** | The rejoin secret is never in a URL after redeem, a log, route state, a worker message or a notification; stored only in IndexedDB `seats`. The pending join `idempotencyKey` lives only in `sessionStorage` until the join response is persisted, then is deleted, and is never logged | Fragment tests; join-key test; E5 |
| **WC7** | A seat or spectator session lives only in its game's named app and the host session only in the default app; actions on one game never change another's session | E12 |
| **WC8** | The unconfirmed selection is keyed by `(gameId, round.number)` and discarded when either changes; it is never sent to the server | Selection tests |
| **WC9** | At most one `saveDraft` in flight; edits are flushed on blur, hide and before `finishWriting`; remote drafts merge three-way, the snapshot of the client's own in-flight save is recognized as its echo (never merged as a remote edit), and an older `draftSeq` never overwrites a newer one | Draft tests, [A]->[B]->[C] echo test; E2 |
| **WC10** | The push permission prompt is never requested on load or without a user gesture; every `NotifStatus` has visible UI and a working non-push signal | Status tests; E8 |
| **WC11** | `CLIENT_OUTDATED` and `ViewDoc.schema > VIEW_SCHEMA` hard-block; `sv` above ours soft-warns; unknown enum values parse under the loose schema and hit a default branch ("Update needed"), never a crash | Reducer, envelope-and-enums and gate tests; E10 |
| **WC12** | Remote screen changes never move focus and are announced in a polite live region; interactive targets are at least 44x44 CSS px; no literal UI strings in components | Component tests; axe; lint |
| **WC13** | Every `ErrorCode` and `detail` has user copy (compile time and runtime) | Error-copy tests |
| **WC14** | Cached snapshots enable no commands until a server-confirmed snapshot or poll applies; no mutation is queued across page loads | Cached-boot test; E4, E9 |
| **WC15** | Leave, removal, sign-out and deletion clear the game app's Firestore cache, seat secret, registry entry and the game's `localStorage`/`sessionStorage` keys (`dc.draft.{gameId}`, `dc.votes.{gameId}`, `dc.sel.{gameId}.*`, `dc.intent.{gameId}.*`) | Leave test seeds all four key families and asserts none remain after leave, removal and Gone; E7 |
| **WC16** | The entry bundle for `/g/:id` is at most 300 KB gzip and no chunk imports a second Firebase product set eagerly | Size check in CI |

**As built in 5.6** (#50): the WC5 anonymity checks now run over every reveal card in the component tests, the WC8 selection key/restore/clear rules have their own test and the STALE keep/clear case is covered in the Hand tests, and the WC11 tolerant all-rounds parse (last good map, `Update needed`, query errors tolerated) is covered by the T17 GameSession test. WC10 still adds no permission request; Submitted has no notification prompt.

**As built in 5.7** (#51): WC15 is implemented for leave, removal, Gone and (5.8) a revoked seat, which captures the name first. WC11's soft-`sv` banner store and WC12's own-change focus and mounted live region are built and tested in 5.8. `clearGameLocal` removes only one game's four key families; `session/cleanup.ts` then removes the seat secret and registry entry, signs the named game app out, and clears its cache, each step guarded, only after the session is final. The fired transitions are component- and GameSession-tested, and the two-game boundary plus the removed device's keys are e2e-tested. Host sign-out (`signOutEverywhere`) is still not built. WC13 gains the reissue-specific `NOT_FOUND` copy.

## Open questions / conflicts

1. **Service worker name and location (LLD 6 section 2.1, LLD 0 section 4). RESOLVED by LLD 6 (C-SW).** The single worker is `/sw.js` (scope `/`, no-cache already declared), which handles raw `push` and is passed to `getToken` as `serviceWorkerRegistration`; no Firebase SDK, config or `/firebase-messaging-sw.js` exists. This LLD already uses `/sw.js` throughout.
2. **Raw push payload shape.** The worker assumes FCM delivers the data-only message as JSON either as `{data: {...}}` or flat and reads `payload.data ?? payload`. To verify on staging with the first real push (LLD 6 device checklist 1 to 4). Also unverified: that `Topic` is honored through FCM (LLD 6 oq 10).
3. **"No receipt within the preceding 15 minutes" (LLD 6 section 6) is ambiguous. L7's rule is authoritative; LLD 6 aligns to it.** A turn that began two days ago has no receipt in the 15 minutes before the open. The rule is: no receipt for the game with `at > lastSeenAt` (the last time this device saw the game), evaluated only at the first server snapshot of a page load, two consecutive misses, live transitions never counted. LLD 6 section 6 is edited to say the same instead of a fixed 15-minute window. WRITING and resume-after-pause waits count like any other newly waited-on transition.
4. **iOS storage isolation.** Safari and the installed PWA do not share storage, and the host email link opens in Safari (LLD 4 oq 10). Resolved with "Copy your link, install, paste on Home" and the paste-sign-in-link path for hosts. Unverified: whether Add to Home Screen seeds the PWA with the current URL (which would carry `#k`); needs a device test, and the paste path stays regardless.
5. **UI limits are not exported by contracts. RESOLVED by the LLD 5 editor (item 12).** `@dc/contracts` exports `TEXT_LIMITS = {name: 24, card: 80, pitch: 140}` (code points); the client imports it for every counter and client-side hint and keeps no mirrored constants. A test asserts the counters read `TEXT_LIMITS`.
6. **Revoked seat has no `detail` (LLD 4 ID3, LLD 5 section 5).** `assertSeatLive` failures are an undifferentiated `NOT_AUTHORIZED`; the client probes with `getIdToken(true)` (3.3). **RESOLVED by the LLD 5 editor:** `DETAIL_BY_CODE.NOT_AUTHORIZED` gains `seat_revoked`; copy and recovery are in section 9.4. The `getIdToken(true)` probe remains only as a fallback.
7. **Functions web SDK reports a failed fetch as `internal`**, so LLD 5's "one retry on `internal`" would give up quickly on a flaky connection. The client checks `navigator.onLine` and treats an offline `internal` as transient (5.2). To confirm with an emulator test that blocks the network; if `unavailable` is reported instead, the special case goes away. Read in the source of `@firebase/functions` 0.14.0 (#47): a thrown `fetch` becomes status 0, which maps to `internal`. Read, not observed, so this stays open.
8. **`CONTENT_REJECTED` on `saveDraft` does not identify the card.** The client flags cards changed since the last accepted save (6.3). A cleaner contract would be an optional `rejection.index` (requires an LLD 5 schema change and an Engine detail); not requested for v1.
9. **Host who left their seat cannot sit again (LLD 4 oq 7).** No "sit down" action is offered; such a host sees the Board plus console. A host `takeSeat` command would change that.
10. **LLD 0 test and CI wiring. Partly resolved (issue #13).** Done: `test:web` exists and runs under happy-dom (via `@happy-dom/global-registrator`, preloaded from `apps/web/test/setup.ts`), the root `test` does not include `apps/web/src`, and a leak-guard test proves the DOM is absent there; the CI step for `test:web` is #16. **Further resolved (issue #45, 5.1):** `wouter` is added (exact-pinned). Playwright is deferred: `@playwright/test`, `@axe-core/playwright` and the real `test:e2e` move from 5.1 to 5.4 (#48), the first step with screens to drive; nothing in 5.1 needs a browser. `@testing-library/user-event` still waits for the first interaction test. **Further resolved (issue #14):** `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `react`, `react-dom`, `firebase`, `@testing-library/react` and `@testing-library/dom` are added (exact-pinned) with a minimal DOM render test, and `scripts/check-web-size.ts` exists. **Resolved (issue #48)** for Playwright: `@playwright/test` is added, `test:e2e` is real and runs in the CI `emulator` job. `@testing-library/user-event` was not needed (`fireEvent` covers the interaction tests). **Resolved (issue #52)** for the PWA and axe dependencies: `vite-plugin-pwa@2.0.0` is in `apps/web` and `@axe-core/playwright@4.14.1` at the root, both exact-pinned with `bun.lock` committed. The registration is hand-rolled, so the plugin's `workbox-window` is not a direct dependency and never enters the entry. Playwright installs only chromium in LLD 0 (the Pixel profile is Chromium, but WebKit and Firefox need `playwright install` for the nightly job).
11. **Fixture export. RESOLVED by #31.** `packages/contracts/fixtures/views/*.json` holds the 43 golden cells as committed `ViewDoc`s (view region only; no draft), exported by the engine's test-side `bun run fixtures:views` and parsed with `ViewDocLooseSchema` in `packages/contracts/test/views-fixtures.test.ts`. The coupling is the files, not an import: contracts still imports no engine (LLD 0 P5). CI `verify` regenerates them immediately before `git diff --exit-code`, so a golden that is not re-exported fails.
12. **Hosting headers. Partly resolved (issue #14).** Done: `firebase.json` serves `Referrer-Policy: no-referrer` on `**` (and `index.html` carries the same as a meta tag), plus the no-cache and immutable cache headers; asserted under the Hosting emulator by `bun run test:hosting`. `/__/` needs no exclusion from the SPA rewrite: on the Hosting emulator a `**` rewrite does not swallow `/__/firebase/init.json` (Firebase documents `/__/*` as a reserved namespace that is served before rewrites, <https://firebase.google.com/docs/hosting/reserved-urls>); live Hosting is confirmed in #17. The worker's navigation route still needs its denylist `^/__/` (section 8.3), because the worker sits in front of Hosting. Still open: a CSP (reCAPTCHA Enterprise, Firebase endpoints, `wss`/long-poll, inline style from Tailwind) is not specified anywhere; propose Report-Only first, once there is something to measure (#17, M5).
13. **Firestore cache clearing on sign-out** is a client duty LLD 4 does not mention ("Leave this device"); added in 3.3 and WC15.
14. **Idempotency key persistence.** LLD 5 section 6.3 says memory plus `sessionStorage`; kept. `sessionStorage` does not survive an installed-app relaunch, so an unresolved intent after a kill is simply re-done with a new key; the ledger and `expectedVersion` make that safe, and WC4 prevents a false "submitted". As built (#47) the stored key is written and removed but **nothing reads it**, and keys are never reused from it: it names a slot, not a request, so a payload-free command such as `closeSubmissions` in a later round would replay an old key and be reported as a success that did not happen.
15. **`lobbyInfo` is optional for the join form (LLD 5 section 7.3).** The client submits code and name together to `joinGame`; `lobbyInfo` is used only for the invite screen's "is it still joinable" hint.
16. **A game removed from storage by the host (`deleteGame`)** shows as "missing view doc from server". A brand-new install that never had a doc and a deleted game look identical; the client treats the first server-confirmed absence after having seen the doc, or any absence for a game in the registry, as `Gone`, and otherwise as `Invite`.
17. **Per-seat push registration cost.** Registration is per `(uid, gameId)` (LLD 6), so a phone in many games registers once per game; the `push_uid` bucket is per uid so this does not collide, but the work runs under `navigator.locks` to avoid bursts.
18. **Late-join and phase hints on the invite screen.** `lobbyInfo` returns no phase (ID14), so the "game in progress" message appears only after joining (late-joiner banner), not before.
19. **Spectators off and history.** Resolved rounds stay readable to anyone with the game id; host copy says so (section 7.4).
20. **`YouTurn` coverage for U1.** No gap found: LLD 2 section 4.4 covers WRITING (`write`) and resume (underlying turn). If LLD 2 later adds a distinct resume or waiting-in-WRITING value, it is an LLD 2 change, not made here.
21. **Loose schemas and unknown enum values. RESOLVED by LLD 5 section 2.5** (loose-schema rule: every enum position is `z.string()` in the loose variant via `en()`). `makeViewSchemas("loose")` must accept any string in enum positions (`phase`, `status`, `turn`, `audience`, `reason`, and similar), for example `z.union([z.enum(TUPLE), z.string()])`, while the strict server schemas stay closed; otherwise an additive enum member fails the parse instead of reaching the client's default branch (section 4.1). The client additionally treats any loose parse failure as "Update needed" and checks the envelope `schema` before parsing, so the hard block does not depend on the literal in the schema.
22. **Command responses carry no `viewsRev`. RESOLVED by LLD 2 section 8.4** (a command response carries only `version`; a stale same-version snapshot arriving after it is followed by the rebuilt snapshot the same transaction wrote, so the doc converges). The response `view` is a bare `GameView` projected by the deployed projector, so `applyCommandResult` orders it by `view.version` only and keeps the stored `viewsRev` (section 4.2). A rebuilt snapshot at the same `version` is still accepted afterwards; the worst case is one redundant re-render.
23. **A deleted game is only "Gone" for an already open tab.** An open listener sees the view doc go missing (`gone`). A seat that reopens after the delete cascade is denied instead (rules read `seats/{uid}`, and its Auth user is deleted), so it lands in `NeedsLink` (revoked); a spectator is denied too. This also narrows conflict 16. **As built in 5.7** (#51): a missing server view marks the session `gone`, disposes it, and runs WC15 cleanup; the open-tab half is e2e-tested. The cold-reopen path stays `NeedsLink`; no later step owns a change.
24. **Removal race on a cold reopen.** The seat probe can answer before the tombstone view arrives, showing "link replaced" instead of "removed". Accepted for v1.

## Interfaces to other LLDs

| LLD | This LLD provides | This LLD expects |
|---|---|---|
| 0 Platform | `apps/web` layout, Vite modes and env consumption, `vite-plugin-pwa` config, `scripts/check-web-size.ts`, Playwright specs in `e2e/`, `test:web` invocation, preview-channel behavior (staging debug App Check token) | Hosting headers per conflict 12 (`Referrer-Policy`, no-cache for `/sw.js`; built in #14), the `**` SPA rewrite (`/__/` is reserved and wins, conflict 12); CI step for web tests and optional WebKit/Firefox nightly; App Check debug token plumbing; `web` imports only `@dc/contracts` (P5) |
| 1 Engine | Nothing (never imported). Renders `Rejection` codes and `detail` strings as copy; sends the 15 client commands unchanged | `ErrorCode`/`detail` stay inside `DETAIL_BY_CODE`; `TEXT_LIMITS` exported via contracts (conflict 5, resolved); `saveDraft` rejection semantics (conflict 8) |
| 2 Projector | Consumption rules: own `views/{uid}` or `views/spectator`, `rounds` by `round`, `(version, viewsRev)` and `draftSeq` ordering, `resolved` handshake, `DepartedView` and spectator fallback, default branches for enums, cache and anonymity handling | `GameView` fields exactly as LLD 2 section 4.2; `viewsRev` in the `ViewDoc` envelope (K-F); `you.turn` and `cardsLeft` as the only derived UI inputs; golden fixtures exported (conflict 11); `reveal` order stable (PJ6) |
| 3 Store | Single-document listeners only, no `list` on views; treats a missing own view doc as deleted; `permission-denied` on the spectator doc as unavailable; serialized `saveDraft`; `deleteGame` `NOT_FOUND` as success | Rules as in LLD 3 section 3; round-doc `redacted` rewrites visible to a collection listener; draft region and `draftSeq` as in LLD 2 section 8.4 |
| 4 Identity | Named-app-per-game session handling, host in the default app, fragment capture and strip, stored secret and "Copy my link", silent `rejoin`, sign-out and cache clearing, paste-link recovery, App Check on every app | `rejoin`, `joinGame`, `spectate`, `reissueRejoinLink`, `hostProfile` as in LLD 4/5; `Referrer-Policy`; `NOT_AUTHORIZED` detail `seat_revoked` (conflict 6, resolved) |
| 5 Command API | Typed `call()` from `CALLABLES`, `v` on every request, `sv`/`VIEW_SCHEMA`/`CLIENT_OUTDATED` handling, key generation and retry table, `expectedVersion = view.version`, serialized and debounced `saveDraft`, loose view schemas, error copy per code | Contracts exports (`ERROR_CODES`, `DETAIL_BY_CODE`, `TEXT_LIMITS`, enum tuples, loose schemas that accept unknown enum strings (conflict 21), fixtures); `joinGame` replay by idempotency key independent of the room code (K-C); behavior of `internal` for network failures (conflict 7) |
| 6 Notifications | Permission and install onboarding, `getToken` with our worker registration, `registerPush`/`unregisterPush` cadence (token change or 7 days, `deviceId`), always-show push handler, `tag`/`renotify`, click routing to `/g/{id}`, receipts and the "not reaching you" hint, badge | Payload shape per LLD 6 section 3.4 (verify raw form, conflict 2); worker location decision (conflict 1); `VITE_FCM_VAPID_KEY` in env files |
