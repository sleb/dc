# Deep Cuts

A Bun workspace: a pure game engine, shared contracts, Firebase Cloud Functions and a React web app. Design lives in `docs/` (start with `docs/lld/00-platform-build-deploy.md` for the build, lint and deploy rules; `docs/documentation.md` says which document owns what).

## Prerequisites

- [Bun](https://bun.sh), the version in `.bun-version`
- `firebase-tools` 15.37.0 (a devDependency, run as `bunx firebase` or through the scripts; Java 21 or newer for the Firestore emulator; developed with a newer JDK, CI pins temurin 21)
- `betterleaks` 1.10.1 and `actionlint` 1.7.12 for the secret scan and the workflow lint (`brew install betterleaks actionlint`, or `scripts/install-betterleaks.sh <dir>`); `jq` for the preview step
- Chromium for the end-to-end suite: `bunx playwright install chromium` (once per Playwright version)
- Node 22 and npm (the Functions runtime; `.tool-versions` pins Node 22 for mise and asdf; `build:functions` runs `npm install` in `functions/dist`; developed with Node 22.23 and npm 10.9)

## Setup and checks

```sh
bun install --frozen-lockfile   # exact versions from bun.lock
bun run lint                    # ESLint, warnings are errors
bun run typecheck               # tsc for every package, every test config and every standalone test root (lint-test, rules-test, scripts, hosting-test, privacy-test)
bun run test                    # engine and contracts, functions unit and script tests, the lint-policy tests and the projector privacy proof; files run in parallel, one worker per core, slowest first
bun run test:privacy            # the projector privacy proof alone (also in `test`, but not in `test:changed`)
BASE=<sha> bun run test:changed  # only the test files affected by changes since <sha>, same paths and runner as `test`
BASE=<sha> bun run test:changed:web  # the web half of the same selection, under happy-dom
bun run test:policy             # policy tests that read repo files from disk; --changed cannot select them
BASE=<sha> bun run gate:step    # the step gate: test:changed + test:policy + typecheck + lint + the secret scan
bun run gate:pr                 # the slice/PR gate: the full suite, every emulator suite, e2e, builds, size, fixtures and the secret scan
bun run test -- --update-timings  # rewrite test-timings.json (the order of that run); needed when a test file is added, removed or renamed (that run still reports the policy test red, since it reads the old file; the next run is green)
bun test lint-test              # just the lint and compiler policy tests (they prove each lint and tsconfig rule fires); also part of `test` and `test:policy`
bun run test:web                # web tests under happy-dom, in a separate process
bun run fixtures:views          # re-export the 43 committed view fixtures (LLD 7 section 11.1); CI runs it before git diff --exit-code
bun run test:rules              # Firestore emulator; the LLD 3 section 3.3 rules matrix against firestore.rules
bun run test:integration        # rebuild the bundle, run the Auth, Firestore and Functions emulators against it (ping, Admin write/read, and #33/#34/#36's 18 LLD 3 section 10.3 store suites in functions/test-integration/store through the emulator-only storeHarness (fresh lobbies come from the real createGame); the slowest gate, 300 s per-test timeouts)
bun run emulators:start         # persistent harness for step-level integration checks; builds the bundle, starts Auth, Firestore and Functions once
bun run emulators:rebuild       # after a functions/ change, rebuild the bundle under the running harness and wait for the emulator reload
bun scripts/emulators.ts exec -- bun test functions/test-integration/store/create.test.ts --timeout 30000  # one file against the running harness
bun run emulators:stop          # stop the harness; run the isolated test:integration:logs without it at the slice gate
bun run test:hosting            # build apps/web in emulator mode, serve it on the Hosting emulator, assert headers, cache and the SPA rewrite
bun run test:integration:logs   # test:integration plus the P19 log-sentinel harness (what CI runs)
bun scripts/scan-secrets.ts     # P13 secret scan over the source tree (betterleaks 1.10.1; scripts/install-betterleaks.sh installs it)
bash scripts/check-bundle-no-bun.sh   # after build:functions: the bundle loads under Node with Bun off PATH
actionlint                      # lint .github/workflows (1.7.12)
bun run test:e2e                # Playwright (chromium desktop and Pixel 7) against the Auth, Firestore and Functions emulators and vite preview of an emulator-mode build; local runs all specs, E2E_SHARD=<i>/3 runs one of the 3 duration-grouped CI shards from e2e/shards.json; CI warns over the 8-minute (480 s) budget
FC_SEED=<n> bun run test        # replay a failed property test; the seed is printed on failure
FC_NUM_RUNS=2000 bun run test   # more fast-check runs (CI default 200; the anonymity suite's random run is 40 unless this is set)
bun test privacy-test/anonymity.test.ts privacy-test/mutants.test.ts   # the M2 exit demo: the anonymity suite on the real projector, and its 14 leaky mutants killed
bun run build:functions         # bundle functions into functions/dist and check the bundle (see functions/README.md)
bun run build:web               # vite build --mode staging into apps/web/dist (see apps/web/README.md)
bun scripts/check-web-size.ts   # gzip budgets for the built apps/web/dist (run build:web first)
bun scripts/ops-apply.ts --project <id>   # apply and verify the ops/ tree (metrics, dashboard, alert policies; LLD 0 section 9, P20)
```

### Gate levels

The full suite is a slice/PR gate, not a per-commit gate. Run the narrowest level that proves the change. Where a test belongs is `docs/testing.md`.

| Level | When | What runs |
|---|---|---|
| Red/green | every TDD cycle | the test file(s) the plan names, for example `bun test functions/src/api/ip.test.ts` or `bun test packages/engine/test/... -t "<name>"` |
| Step | before a step report, and after its review fixes | `BASE=<step-base> bun run gate:step`, plus the conditional checks below |
| Slice / PR | once, after the cross-step review and its fixes | `bun run gate:pr` |
| Release | before a release tag (M9 step 9.5) | `bun run gate:pr`, plus the random arm the other levels skip: `FC_SEED=<recorded> FC_NUM_RUNS=2000 bun run test:privacy`; record the seed and scenario count |

`gate:step` runs the unconditional step gate (`test:changed`, `test:policy`, `typecheck`, `lint`, `scan-secrets`); the conditional checks below stay plan-driven and are not part of the script. `gate:pr` is the whole slice row in order: `test`, `test:web`, `test:compat`, `test:rules`, `test:integration:logs`, `test:hosting`, `test:e2e`, then `build:web`, `fixtures:views`, `check-web-size` and `scan-secrets` (the builds come last because the emulator suites overwrite `apps/web/dist`).

`--changed` follows the import graph, so it misses policy tests that read `package.json`, `test-timings.json`, `firebase.json`, `firestore.indexes.json`, the LLDs or the skills from disk; `test:policy` runs those roots every step.

Conditional step checks:

- `apps/web` changed: `BASE=<step-base> bun run test:changed:web`
- `firestore.rules` or `rules-test` changed: `bun run test:rules`
- `privacy-test`, `packages/engine/test/support`, `packages/engine/src/project` or `packages/contracts` changed: `bun run test:privacy`
- a test file was added, removed or renamed: `bun run test -- --update-timings`
- the projector's committed views changed: `bun run fixtures:views && git diff --exit-code`
- `functions/src`, `functions/test-integration`, `firestore.rules` or `firebase.json` changed: `bun scripts/emulators.ts exec -- bun test --changed=<step-base> functions/test-integration --timeout 30000`

If a step's acceptance is an emulator behaviour, start the persistent harness once (`bun run emulators:start` with Node 22 on `PATH`), rebuild after a functions change (`bun run emulators:rebuild`), and run one red and one green file with `bun scripts/emulators.ts exec -- bun test <file> --timeout 30000`. Stop it before the slice gate (`bun run emulators:stop`); the isolated `test:integration:logs` remains the authoritative run. The harness state and log live in `functions/dist/` and are not committed.

Dependencies are the latest stable at the time they were added, exact-pinned (`bunfig.toml` sets `exact = true`); `bun.lock` is committed.

## Layout

| Path | Package | Role |
|---|---|---|
| `packages/contracts` | `@dc/contracts` | zod schemas and types (ids, limits, error codes, settings pieces, the strict command envelope and `toEngineCommand`, the strict and loose `GameView`, `ViewDoc` and `RoundDoc` schemas with their enum tuples; callable schemas come with M4); depends only on zod, imports no other workspace package |
| `packages/engine` | `@dc/engine` | pure game core (rules and `decide` in `src/`, the view projector in `src/project/`: `project`, `fanOut` with skip-unchanged and the 512 KiB cap, `toRoundDoc`, `PROJECTOR_REV`); depends only on `@dc/contracts` |
| `functions` | `@dc/functions` | Cloud Functions; `functions/scripts` builds the deployable bundle (see `functions/README.md`) |
| `apps/web` | `@dc/web` | React client (Vite, Tailwind 4); imports only `@dc/contracts` (see `apps/web/README.md`) |
| `lint-test` | | tests for the lint and compiler policy |
| `scripts` | | environment provisioning and verification, the secret scan, the log-sentinel harness, `check-web-size.ts`, the workflow policy test, the skill-layout check and the documentation reference check (see `scripts/README.md`) |
| `.github/workflows` | | `ci.yml`: verify, emulator, preview, deploy-staging, check-tag and a guarded deploy-prod stub (LLD 0 section 8) |
| `hosting-test` | | bun tests that run against the Hosting emulator (`bun run test:hosting`) |
| `e2e` | | Playwright specs (`bun run test:e2e`; `playwright.config.ts` at the root), the seeded setup helper `e2e/support/seed.ts`, and the duration-grouped shard manifest `e2e/shards.json` |
| `privacy-test` | | the Projector's privacy proof (LLD 2 section 11): oracle, non-interference and the 14 mutants; own `tsconfig.json`, run by `bun run test:privacy` (and by `bun run test`) |

The Projector's privacy proof is `privacy-test/` (LLD 2 section 11): a forbidden-values oracle, a non-interference test, fourteen leaky mutants that must each be killed by named detectors alone, and type-level guards (`types.test-d.ts`, run by `bun run typecheck`). `anonymity.test.ts` is the entry point. **The proof is partial**: write-in, redraw and vote behaviour is checked on states a test-side injector models, not on real commands (those arrive in M8), and the `draftSeq` clause and `removeCard` round-doc redaction are proved against the real Store by #33 (`functions/test-integration/store/`), not here; LLD 2 section 11.7 lists what is built, modelled and deferred. Cost: after the test-bloat trim, `anonymity.test.ts` about 48 s and `mutants.test.ts` about 25 s on the dev box (down from about 88 s and 30 s; LLD 2 section 11.1 has the history and the 4-core figures); the 150-step fallback cap of the plan was not needed (games end at about 130 steps, so the 400-step cap is never reached): the scenario count was cut instead (40 fixed-seed, plus a random arm that only runs when `FC_SEED` or `FC_NUM_RUNS` is set).

The dependency direction and the lint rules that enforce it are in LLD 0 sections 3 and 5.
