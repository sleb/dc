# apps/web

The Deep Cuts client: React 19, Vite 8, Tailwind 4, the Firebase web SDK. Design is LLD 7 (`docs/lld/07-web-client.md`). Built: the app shell (5.1: routing, session resolution, the `#k=` rejoin boot), the data layer (5.2: view and round listeners, polling, the version rule, probes, the connection chip) and the command layer (5.3: `session.send`, retries, typed error copy). Screens are placeholders until 5.4.

## Commands (from the repo root)

| Command | What it does |
|---|---|
| `bun run build:web` | `vite build --mode staging` into `apps/web/dist`. Pass another mode with `bun run --cwd apps/web build --mode <mode>`. |
| `bun scripts/check-web-size.ts` | Gzip budgets on `apps/web/dist` (run `build:web` first). |
| `bun run test:web` | Component tests under happy-dom and Testing Library, in their own process. |
| `bun run test:hosting` | Builds in `emulator` mode and runs `hosting-test/` against the Hosting emulator (port 5002). |

## Env modes

Public config is committed as Vite `.env.<mode>` files in this directory and read with `vite build --mode <mode>`.

| File | `VITE_APP_ENV` | Notes |
|---|---|---|
| `.env.staging` | `staging` | Real staging Firebase web config and reCAPTCHA Enterprise site key (public by design). The API key is restricted to the client services by `scripts/provision-staging.sh apikey` (V15). |
| `.env.emulator` | `emulator` | Project `demo-deepcuts` with placeholder keys. App Check is skipped. |
| `.env.production` | `production` | Not created yet (M8). `vite build --mode production` fails (no `VITE_APP_ENV`) until it exists. |

`firebase/config.ts` `readConfig` validates the keys and names a missing one.

## App Check debug token

For preview builds only, set `VITE_APPCHECK_DEBUG_TOKEN` in the build environment (never in a file). It is used only by `staging` builds. `vite build` in any other mode (production, emulator) fails if the variable is non-empty, so the token cannot ship in those bundles. Never paste a token value into docs, issues or commits.

## Module map

| Dir | What |
|---|---|
| `src/app` | `App` (error boundary, router, hard-block screen), `routes.tsx` (the route table), `BlockedScreen`, `NotFound`, `blocked.ts` |
| `src/session` | `boot` (capture `#k=`), `resolve` (LLD 7 section 3.2 order), `redeem`, `registry`, `seatProbe`, `sessionStore`, `live` (the real wiring) |
| `src/game` | `GameSession` (one open game: listeners, poll, backoff, probes, holds, `useGame`), `viewReducer` (pure), `rounds`, `live` (the real wiring) |
| `src/commands` | `client` (`GameSession.send`, `retry`, `commands`), `intent` (slots), `retry` (the retry loop), `errorCopy` (typed rejection copy) (LLD 7 sections 5 and 9.4) |
| `src/firebase` | `config`, `appcheck`, `apps` (default and per-game apps), `persistence` (the only `initializeFirestore`), `auth` (`authOf`; `getAuth` is lint-banned), `serverRead` (the server round trip), `callable` (the only callable transport) |
| `src/ui` | `ConnectionChip` |
| `src/lib`, `src/i18n`, `src/screens` | store helper, IndexedDB and guarded storage, message catalog and `t()`, placeholder screens (`data-screen` attributes) |

Convention: an effectful function takes its dependencies last (`fn(args, deps = realDeps())`); only `realDeps()`, `session/live.ts` and `game/live.ts` touch `window`, `indexedDB` or Firebase. Tests use the fakes in `test/fakes/` (view fixtures through `test/fixtures.ts`) and never import a live SDK path. Module state (`sessionStore`) is shared by every test file in the process: reset it in `beforeEach`.

## Layout notes

- `re2js-stub.js` replaces `re2js` in the bundle through the alias in `vite.config.ts` (entry budget). Re-check it on a Firebase upgrade: LLD 7 section 10.1.
- `tsconfig.json` covers `src` (no Node or Bun types), `tsconfig.test.json` the tests and `test/`, `tsconfig.node.json` only `vite.config.ts`.
- `test/setup.ts` registers happy-dom and is preloaded by `test:web` only (the root `test` process must stay DOM-free; a leak guard enforces it).
