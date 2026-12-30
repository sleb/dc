# apps/web

The Deep Cuts client: React 19, Vite 8, Tailwind 4, the Firebase web SDK. Design is LLD 7 (`docs/lld/07-web-client.md`). Built: the app shell (5.1: routing, session resolution, the `#k=` rejoin boot), the data layer (5.2: view and round listeners, polling, the version rule, probes, the connection chip), the command layer (5.3: `session.send`, retries, typed error copy), the entry screens (5.4: Home, host sign-in and create, join, lobby, my seat, the recovery and switch-seat screens), Writing, Ready and draft sync (5.5), the round screens, read-only Board, result toast and Over (5.6), the host console, History, Departed, Gone and WC15 cleanup (5.7), the accessibility pass, theme override, service worker, offline/multi-tab proofs and size re-proof (5.8), and the M10 bookmark controls on writing rows, hand cards and round-result played cards with the shared lazy saves listener and seat leave warning (10.6).

Table motion (6.6, #163) lives in `src/motion/`: `plan.ts` (pure `planMotion` and `capPlan`), `queue.ts`, `stage.ts` (Web Animations on an injected `animate`) and `useMotion.ts` (the driver and skip handlers); its guard tests keep it to the public view fields (LLD 7 section 7.1a).

## Commands (from the repo root)

| Command | What it does |
|---|---|
| `bun run build:web` | `vite build --mode staging` into `apps/web/dist`. Pass another mode with `bun run --cwd apps/web build --mode <mode>`. |
| `bun scripts/check-web-size.ts` | Gzip budgets on `apps/web/dist` (run `build:web` first). |
| `bun run test:web` | Component tests under happy-dom and Testing Library, in their own process. |
| `bun run test:hosting` | Builds in `emulator` mode and runs `hosting-test/` against the Hosting emulator (port 5002). |
| `bun run test:e2e` | Builds the functions and an `emulator`-mode app and runs the Playwright specs in `e2e/` (LLD 7 section 11.2). Needs `bunx playwright install chromium` once. |

## Run it locally

```sh
bun run emulators:start                       # Auth, Firestore and Functions emulators
bun run --cwd apps/web build --mode emulator
bun run --cwd apps/web vite preview --mode emulator --host 127.0.0.1 --port 5002 --strictPort
bun run emulators:stop                        # when done
```

Open `http://127.0.0.1:5002` (the `APP_ORIGIN` the emulator's invite and rejoin links use). The host's sign-in link is not emailed: read it from `http://127.0.0.1:9099/emulator/v1/projects/demo-deepcuts/oobCodes`. With the harness running, `bunx playwright test` runs the specs against an app you have already built (it starts its own preview, so stop yours first).

## Env modes

Public config is committed as Vite `.env.<mode>` files in this directory and read with `vite build --mode <mode>`.

| File | `VITE_APP_ENV` | Notes |
|---|---|---|
| `.env.staging` | `staging` | Real staging Firebase web config and reCAPTCHA Enterprise site key (public by design). The API key is restricted to the client services by `scripts/provision-staging.sh apikey` (V15). |
| `.env.emulator` | `emulator` | Project `demo-deepcuts` with placeholder keys. The app is pointed at the Auth, Firestore and Functions emulators and sends an unsigned App Check token (`firebase/emulator.ts`); no other build holds either. |
| `.env.production` | `production` | Not created yet (M9). `vite build --mode production` fails (no `VITE_APP_ENV`) until it exists. |

`firebase/config.ts` `readConfig` validates the keys and names a missing one.

## App Check debug token

For preview builds only, set `VITE_APPCHECK_DEBUG_TOKEN` in the build environment (never in a file). It is used only by `staging` builds. `vite build` in any other mode (production, emulator) fails if the variable is non-empty, so the token cannot ship in those bundles. Never paste a token value into docs, issues or commits.

## Module map

| Dir | What |
|---|---|
| `src/app` | `App` (error boundary, router, hard-block screen), `routes.tsx` (the route table), `BlockedScreen`, `NotFound`, `blocked.ts`, `services` (what the screens do outside React), `live` (its real binding), `version` (soft `sv`/worker-update store) and `UpdateBanner` |
| `src/session` | `boot` (capture `#k=`, pasted links), `resolve` (LLD 7 section 3.2 order), `redeem`, `join`, `seatName`, `emailLink`, `registry`, `seatProbe`, `sessionStore`, `live` (the real wiring), `cleanup` (WC15: keys, seat, registry, cache) |
| `src/game` | `GameSession` (one open game: listeners, poll, backoff, probes, holds, `useGame`, `followAllRounds`, the final cleanup), `viewReducer` (pure, including the own/remote `cause`), `screenFor` (view to screen), `announce` (the live-region copy), `departures` (the open round's leave notices, #126), `focus` (own-change focus), `rounds`, `live` (the real wiring) |
| `src/commands` | `client` (`GameSession.send`, `retry`, `commands`), `intent` (slots), `retry` (the retry loop), `errorCopy` (typed rejection copy), `host` (`deleteGame`'s one-key retry and one-shot `reissueRejoinLink`) (LLD 7 sections 5, 7.5 and 9.4) |
| `src/drafts` | `merge` (`mergeKey`, `merge3`), `draftStore` (1.5 s debounce, one save in flight, own echo, buffered remote snapshots, the `dc.draft.{gameId}` mirror, `CONTENT_REJECTED` flags, Finish gating), `live` (the real clock and `localStorage` binding) (LLD 7 sections 6.1 and 6.3) |
| `src/firebase` | `config`, `appcheck`, `apps` (default and per-game apps), `persistence` (the only `initializeFirestore`), `auth` (`authOf`; `getAuth` is lint-banned), `emulator` (emulator build only), `serverRead` (the server round trip), `callable` (the only callable transport) |
| `src/ui` | `ConnectionChip`, `kit` (buttons, fields, dialogs, skeleton), `Sheets` (share, save your link; lazy chunk also carrying bookmark controls and `useSavedCards`), `Card` (red/green structural card), `Toast`, `LiveRegion` (mounted once in `GameBody`) |
| `src/lib`, `src/i18n` | store helper, the open sheet, IndexedDB and guarded storage, the theme store/apply (`lib/theme`), message catalog and `t()`, and the lazy writing examples (`i18n/prompts`) |
| `src/bookmarks` | `model` (saves path and `cardsOf`-aligned `SavesDoc` parse), `state` (one shared lazy saves listener per session with error retry/backoff, `saveCard` auth/seat recovery policy, pending/rejection state, `useSavedCards`), `Bookmark` (44 px `aria-pressed` control with focus-keeping `aria-disabled` pending; all lazy via `Sheets`, never imported by entry screens) |
| `src/screens` | one file per screen (`data-screen` attributes), `Game` (by session status, then `screenFor`), `commandUi` (slot state and refusals), `roundUi` (shared green card, judge, progress, scores), `ResultPanel`, `DepartureNotice` (the leave notice, #126), `selection` (WC8 `dc.sel.*`) |

Convention: an effectful function takes its dependencies last (`fn(args, deps = realDeps())`); only `realDeps()`, `session/live.ts`, `game/live.ts`, `drafts/live.ts` (window timers and `localStorage`) and `app/live.ts` touch `window`, `indexedDB` or Firebase. Tests use the fakes in `test/fakes/` (view fixtures through `test/fixtures.ts`) and never import a live SDK path. Module state (`sessionStore`) is shared by every test file in the process: reset it in `beforeEach`.

## Layout notes

- `re2js-stub.js` replaces `re2js` in the bundle through the alias in `vite.config.ts` (entry budget). Re-check it on a Firebase upgrade: LLD 7 section 10.1.
- The writing prompts are a dynamic import from `screens/Write`, so they are a lazy chunk; `scripts/web-build.test.ts` V6 fails if they, bookmark copy/control or the saves-path marker move into the entry or exceed 60 KB gzip (LLD 7 section 10.1).
- The clean staging build measures 299,893 B entry gzip of the 300 KB budget (107 B headroom); `sw.js` is ~1.1 KB gzip and entry CSS 7,287 B. `Sheets` (11,143 B), `HostConsole` (3,567 B), `History` (1,157 B), `Home` (1,184 B), `HostHome` (2,565 B), `PastGames` (1,106 B), `Me` (3,184 B), `HostFinish` (897 B), `emailLink` (458 B), the writing prompts (522 B) and `lazyCopy` (3,624 B) are lazy chunks, all under 60 KB gzip. `bun run build:web && bun scripts/check-web-size.ts` is the check (LLD 7 section 10.1).
- The worker is `/sw.js` from `src/sw/sw.ts` (vite-plugin-pwa `injectManifest`); `src/sw/register.ts` hand-rolls registration and the update flow, so `workbox-window` stays out of the entry. It has no push code (M7).
- `tsconfig.json` covers `src` (no Node or Bun types), `tsconfig.test.json` the tests and `test/`, `tsconfig.node.json` only `vite.config.ts`.
- `test/setup.ts` registers happy-dom and is preloaded by `test:web` only (the root `test` process must stay DOM-free; a leak guard enforces it).
