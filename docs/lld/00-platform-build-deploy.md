# Deep Cuts: LLD 0, Platform, Build & Deploy

Status: Built: repository, bundling, lint, tests, secrets, CI to staging and PR previews, observability tooling and the staging deploy (sections 1–9, 11). Designed only: the production project, deploy and release run (sections 1, 2, 7, 8, 10) (M9); notification and sweep functions, their parameters and log events (sections 4, 7, 9) (M7).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) and [tech-stack.md](../tech-stack.md) (main source). Covers Firebase projects, Bun monorepo, bundling, lint/TS, CI/CD, emulator tests, config/secrets, observability, first staging deploy. No game logic/data model/rules content/UI. "Must" statements are testable, labeled P1 onward.

## 1. Environments

|Env|Firebase project|Backend|Web|Deployed by|
|---|---|---|---|---|
|local|`demo-deepcuts` (emulators only)|Emulator Suite, Functions emulator on Node bundle|`vite dev`/`vite preview`|developer|
|PR preview|`deepcuts-staging`|Staging functions, Firestore and Auth (shared)|Hosting preview channel `pr-{n}`, 7-day expiry|CI on pull request|
|staging|`deepcuts-staging`|Staging|Live channel|CI on push to `main`|
|prod|`deepcuts-prod`|Prod|Live channel|CI on tag `v*.*.*`. **Not built (M9).** |

- P1. Every emulator run uses `demo-` project id prefix so tests cannot reach a real project. Test scripts must unset `GOOGLE_APPLICATION_CREDENTIALS` and fail if set.
- P2. Real project ids appear only in `.firebaserc`, committed per-env web config files, `functions/.env.<projectId>` filenames (section 7), and CI's explicit `--project` flags. Function code reads `process.env.GCLOUD_PROJECT`, never a literal.
- Region: Firestore `nam5`; functions `us-central1` (co-located; set once in `setGlobalOptions`). Both are fixed here; neither can change cheaply.

## 2. Firebase project setup

Once per project (`deepcuts-staging`, `deepcuts-prod`), by hand in console or `gcloud`; section 11 sequences it; CI creates nothing.

**Not built (M9).** Only `deepcuts-staging` exists; the prod project, its setup and `.env.production` are design.

|Item|Setting|
|---|---|
|Plan|Blaze. Budget alerts at 50/90/100% of $10/month (staging), $25/month (prod), emailed to owner. Alerts do not cap.|
|Default GCP resource location|`us-central` (implicit from Firestore `nam5`); satisfies Cloud Scheduler.|
| Firestore | Native, `nam5`. |
|Auth providers|Email link (passwordless) and Anonymous only. Authorized domains: `web.app`, `firebaseapp.com`, plus custom domain once it exists.|
|Identity Platform|Upgrade Firebase Auth to Identity Platform (LLD 4 section 13; first 50,000 MAU free for Tier 1 Email/Anonymous; anonymous excluded with auto-cleanup, issue #9). Auto-cleanup (30 days inactive), App Check enforcement for Auth; prerequisite for `beforeEmailSent` (LLD 5 8.1).|
|Hosting|Default site. SPA rewrite/headers from `firebase.json`.|
|App Check|reCAPTCHA Enterprise for web. Enforcement ON for Firestore; per callable in code (`enforceAppCheck: true`). One debug token per project for CI smoke (section 8).|
|Web app|One registered web app; config object public, committed (section 7).|
|Secret Manager|API enabled; secrets section 7.|
|APIs|Besides section 11: `fcm.googleapis.com`, `fcmregistrations.googleapis.com` (LLD 6 push), `identitytoolkit.googleapis.com`.|
|Error Reporting, Logging, Monitoring|On by default; section 9.|

**Firestore**

- TTL on `expiresAt` for seven groups (LLD 3 sections 2, 4): `idem` (`games/*/idem`, `hosts/*/idem`, 7 days), `outbox` (14), `notifLog` (30), `rateLimits` (two windows), `deletions` (7 days after completion), `joinIdem` (top-level join idempotency by key hash, 7 days; LLD 4), `claims` (top-level claim ticket hashes, 7 days; LLD 8).
- In `firestore.indexes.json` `fieldOverrides` (`"ttl": true`), applied by `firebase deploy --only firestore`; `firebase-tools` 15.37.0 accepts (decision #5: manual disable + redeploy returns `CREATING` then `ACTIVE`).
- Rules/indexes from repo, never console; `provision-staging.sh` sets no TTL.

**IAM.** Three service accounts per project, least privilege, no keys.

|Account|Purpose|Roles|
|---|---|---|
| `fn-runtime@{project}.iam.gserviceaccount.com` | Runtime identity for all functions (`serviceAccount` in `setGlobalOptions`) | Roles listed below. |
| `ci-deployer@{project}.iam.gserviceaccount.com` | GitHub Actions via Workload Identity Federation | Roles listed below. |
|Default compute SA|Unused by our code; `Editor` removed. 2nd gen builds run as it, so it keeps build roles; `ci-deployer` must act as it. Holds Eventarc receiver/Cloud Run invoker; triggers run as `fn-runtime`, so whether still needed is unverified|`roles/storage.objectViewer`, `roles/artifactregistry.writer`, `roles/logging.logWriter` (build), `roles/run.invoker`, `roles/eventarc.eventReceiver`; `ci-deployer` has `roles/iam.serviceAccountUser` on it|
|`service-<PROJECT_NUMBER>@gcp-sa-pubsub.iam.gserviceaccount.com`|Eventarc/PubSub delivery agent for retry-enabled triggers; deploy needs it to mint tokens; owner must grant it (`ci-deployer` cannot change project IAM)|`roles/iam.serviceAccountTokenCreator` (project-level)|

**`fn-runtime@{project}.iam.gserviceaccount.com`**

- `roles/datastore.user`
- `roles/firebaseauth.admin` (create/delete seat users, revoke tokens)
- `roles/firebasecloudmessaging.admin`
- `roles/secretmanager.secretAccessor`
- `roles/logging.logWriter`
- `roles/cloudtrace.agent`
- `roles/run.invoker`
- `roles/eventarc.eventReceiver` (retry-enabled `identityOutbox`/`deletionRunner` set `serviceAccount: fn-runtime`; without them creation denied `eventarc.events.receiveEvent`)
- `roles/iam.serviceAccountTokenCreator` **on itself**

**`ci-deployer@{project}.iam.gserviceaccount.com`**

- `roles/firebase.admin`
- `roles/cloudfunctions.developer`
- `roles/cloudscheduler.admin`
- `roles/artifactregistry.writer`
- `roles/serviceusage.serviceUsageConsumer`
- `roles/iam.serviceAccountUser` on `fn-runtime`, App Engine default (`<project>@appspot.gserviceaccount.com`) and default compute (`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`) — three account-level bindings, nothing project-wide; ActAs on both defaults (appspot alone fails 403 on compute)
- `roles/secretmanager.viewer` on each of the three secrets (metadata only, secret-level)
- `roles/monitoring.editor`, `roles/logging.configWriter` for `ops`
- `roles/iam.serviceAccountTokenCreator` on `fn-runtime` (smoke identity probe; `provision-staging.sh iam` adds, V8 asserts once `SMOKE_IDENTITY_SIGNER_<env>` set)

Self-grant of `iam.serviceAccountTokenCreator` lets `admin.auth().createCustomToken()` sign via IAM `signBlob` in cloud (tech-stack section 4); without it `joinGame`/`rejoin` fail in cloud but pass in emulator, so the walkthrough verifies it first.

**Smoke binding blast radius (accepted for staging, #44).** `ci-deployer` with `roles/iam.serviceAccountTokenCreator` **on `fn-runtime`** can mint signatures as `fn-runtime` (`firebaseauth.admin`, `datastore.user`), including from `preview` in `staging`; one account, no key, broader than deploy needs. Before prod (M9) revisit sign-only account (`signBlob` only, no deploy roles).

- P3. Besides Google-managed accounts (default compute/App Engine, and `firebase-adminsdk-*`, Firebase's own, unused by us), each project has exactly the accounts above and no user-managed service account key. No org on a personal account, so `iam.disableServiceAccountKeyCreation` policy is unavailable; no key is ever created, checked by V9. GitHub reaches GCP only via Workload Identity Federation with provider condition restricted to this repo.
- P4. Each provider condition requires this repo **and** its environment: `assertion.repository == '<repo>' && assertion.environment == 'staging'` for staging, `... == 'production'` for prod. No `pull_request` clause (fork PRs satisfy `repository`, gaining staging write credentials); previews use the `staging` environment.

### 2.1 Setup checklist

`scripts/verify-staging.sh` asserts every row (read-only, exit 0 only if all pass); `scripts/provision-staging.sh` creates idempotently. Both take `PROJECT=`, `ENV_NAME`, `ENV_SUFFIX`, `BUDGET_AMOUNT`; prod needs P4 WIF condition in M9 (not done). See [scripts/README.md](../../scripts/README.md).

|Check|Item|staging|prod|
|---|---|---|---|
|V1|Project exists, Blaze billing attached|[x]|[ ]|
|V2|Budget alerts 50/90/100% ($10 staging, $25 prod)|[x]|[ ]|
|V3|Firestore Native at `nam5`|[x]|[ ]|
|V4|TTL on `expiresAt` for seven groups (incl. `claims`), ACTIVE|[x]|[ ]|
|V5|Required APIs enabled|[x]|[ ]|
|V6|Identity Platform: Email link/Anonymous only, anonymous auto-cleanup, authorized domains|[x]|[ ]|
|V7|Web app, App Check reCAPTCHA Enterprise, enforcement on Firestore/Identity Toolkit, debug token|[x]|[ ]|
|V8|Roles exactly as above, self-grant, `ci-deployer` `serviceAccountUser` on `fn-runtime`/App Engine default/default compute, `serviceAccountTokenCreator` on `fn-runtime` when `SMOKE_IDENTITY_SIGNER_<env>` set, compute SA no `Editor`|[x]|[ ]|
|V9|No user-managed service account keys|[x]|[ ]|
|V10|WIF pool/provider restricted to repo with P4 condition; GitHub environment/variables|[x]|[ ]|
|V11|Three secrets exist, `fn-runtime` only bound principal on each (secret-level; owners can still read); `APPCHECK_DEBUG_TOKEN` in GitHub environment|[x]|[ ]|
|V12|`apps/web/.env.<mode>`, `functions/.env.<projectId>`, `.firebaserc` have required keys|[x]|[ ]|
|V13|No secret value committed (betterleaks `.betterleaks.toml`; git history + source tree via `scripts/scan-secrets.ts`, never build output)|[x]|[ ]|
|V14|Default Hosting site exists|[x]|[ ]|
|V15|Public web API key restricted to six services (`identitytoolkit`, `securetoken`, `firestore`, `firebaseappcheck`, `firebaseinstallations`, `fcmregistrations`), no HTTP-referrer restriction (`smoke.ts` exchanges debug token server-side, no `Referer`)|[x]|[ ]|

Not proven by checklist: V8 shows bindings exist, not runtime `signBlob`; the signer-gated smoke probe is runtime proof (mint, sign-in, `ep`, disable, refusal, delete) after `provision-staging.sh iam` and `SMOKE_IDENTITY_SIGNER_<env>`. Firestore accepting the indexes file is seen only by `wait-indexes.ts` plus the TTL mutation check (open question 8); no `gcloud` fallback for TTL.

Notes:
- **Scriptable:** Identity Platform (`identityPlatform:initializeAuth`), Auth config, reCAPTCHA key (`gcloud recaptcha keys create`), App Check provider/enforcement/debug token (REST API) need no console; only billing account is human.
- **Authorized domains:** `web.app`/`firebaseapp.com` default. Preview hosts (`<project>--pr-<n>-<hash>.web.app`) for email-link sign-in **unverified**; check first preview; if unsupported, preview skips email-link sign-in, smoke uses debug token only.
- **Budget alerts** go to billing admins by IAM.
- **App Check on reads.** Firestore enforcement covers the client's view-document listeners, so the web client initializes App Check before attaching any (LLD 7 section 3.1); the emulator does not exercise it.
- **Identity Platform cost** ([pricing](https://cloud.google.com/identity-platform/pricing)): anonymous users are not counted while automatic cleanup is on (V6), so no fallback sweep is needed. Phone and MFA are billed per message and are not used. The upgrade on staging needed no console step.
- **Blocking functions** default to `us-east1` unless a region is set; `beforeEmailSent` sets `us-central1` and takes both limiter salts (LLD 5 section 8.1). The pinned `firebase-functions` 7.4.0 and `firebase-tools` 15.37.0 deploy and register it with Identity Platform (decision #7), and the Functions emulator loads a blocking export. Whether Identity Platform invokes it on a real email is unproven (open question 4).
- **WIF:** pool/provider `github`; P4 condition; previews in `staging`, forks excluded.
- **Build SA:** default compute SA after `Editor` removal (V8) needs `roles/storage.objectViewer`, `roles/artifactregistry.writer`, `roles/logging.logWriter` (`scripts/README.md`).
- **Artifact Registry cleanup:** first functions deploy in region creates `gcf-artifacts` and needs cleanup policy (`firebase functions:artifacts:setpolicy --location <region>`, 1 day), else deploy exits 1 despite deploying.
- **CLI APIs:** `eventarc.googleapis.com` provisioned/verified (V5); `firebaseextensions.googleapis.com` only CLI readiness check, not added.

## 3. Repository layout

```
dc/
  .bun-version
  .firebaserc
  .github/workflows/ci.yml
  bun.lock
  bunfig.toml
  eslint.config.js
  firebase.json
  firestore.indexes.json
  firestore.rules
  package.json
  test-timings.json
  tsconfig.base.json
  lint-test/
  apps/web/
    .env.staging  .env.emulator  .env.production
    package.json  tsconfig.json  tsconfig.test.json  tsconfig.node.json  vite.config.ts  index.html  src/
  functions/
    package.json  tsconfig.json  tsconfig.test.json
    src/index.ts
    src/api/callable.ts
    src/store/  src/notify/
    src/log.ts
    exports.json
    exports.emulator.json
    src/harness/store.ts
    scripts/build.ts  scripts/check-bundle.ts
    test-integration/
    .env.deepcuts-staging  .env.deepcuts-prod
    dist/
  packages/
    engine/
    contracts/
  rules-test/
  hosting-test/
  privacy-test/
  e2e/
  ops/
  scripts/
  docs/
```

**Not built (M9).** `.env.production` and `.env.deepcuts-prod` in the tree above. **Not built (M7).** Of `src/notify/`, only `clearSeatPush` exists.

Dependency direction (lint, P5): `contracts` imports no workspace package; `engine` imports only `contracts`; `functions` imports `engine` and `contracts`; `web` imports only `contracts` (client holds no authority, HLD C1; display data arrives in `GameView`).

Root `package.json` scripts:

```jsonc
{"name":"deepcuts","private":true,"type":"module","workspaces":["apps/*","packages/*","functions"],"scripts":{"lint":"eslint . --max-warnings 0","typecheck":"bun run --filter '*' typecheck && tsc --noEmit -p lint-test/tsconfig.json && tsc --noEmit -p rules-test/tsconfig.json && tsc --noEmit -p scripts/tsconfig.json && tsc --noEmit -p hosting-test/tsconfig.json && tsc --noEmit -p privacy-test/tsconfig.json && tsc --noEmit -p e2e/tsconfig.json","test":"bun test --parallel --timings=test-timings.json --timeout 120000 packages functions/src functions/scripts scripts lint-test privacy-test","test:changed":"bun test --changed=${BASE:-main} --parallel --timings=test-timings.json --timeout 120000 packages functions/src functions/scripts scripts lint-test","test:changed:web":"bun test --changed=${BASE:-main} --preload ./apps/web/test/setup.ts apps/web/src","test:compat":"bun scripts/compat.ts","contracts:snapshot":"bun scripts/compat.ts --write","test:policy":"bun test lint-test functions/scripts/firebase-config.test.ts scripts/test-parallel.test.ts scripts/e2e-shards.test.ts scripts/e2e-projects.test.ts scripts/e2e-seeding.test.ts scripts/e2e-a11y.test.ts scripts/e2e-journeys.test.ts scripts/e2e-output.test.ts scripts/skills.test.ts scripts/docs-refs.test.ts scripts/docs-status.test.ts scripts/firestore-indexes.test.ts scripts/ci-policy.test.ts scripts/emulator-secrets.test.ts scripts/rules-coverage.test.ts scripts/scene-contract.test.ts","gate:step":"bun run test:changed && bun run test:policy && bun run typecheck && bun run lint && bun scripts/scan-secrets.ts","gate:pr":"bun run test && bun run test:web && bun run test:compat && bun run test:rules && bun run test:integration:logs && bun run test:hosting && bun run test:e2e && bun run build:web && bun run fixtures:views && bun scripts/check-web-size.ts && bun scripts/scan-secrets.ts","test:privacy":"bun test --parallel --timings=test-timings.json --timeout 120000 privacy-test","fixtures:views":"bun privacy-test/export-views.ts","test:web":"bun test --preload ./apps/web/test/setup.ts apps/web/src","test:rules":"firebase emulators:exec --only firestore --project demo-deepcuts 'bun test rules-test'","test:e2e":"bun run build:functions && bun scripts/write-emulator-secrets.ts && bun run --cwd apps/web build --mode emulator && firebase emulators:exec --only auth,firestore,functions --project demo-deepcuts 'bun scripts/e2e-shards.ts'","build:functions":"bun run --cwd functions build","test:integration":"bun run build:functions && bun scripts/write-emulator-secrets.ts && firebase emulators:exec --only auth,firestore,functions --project demo-deepcuts 'bun test functions/test-integration --timeout 30000'","test:integration:logs":"bun scripts/run-integration-sentinels.ts","emulators:start":"bun scripts/emulators.ts start","emulators:stop":"bun scripts/emulators.ts stop","emulators:status":"bun scripts/emulators.ts status","emulators:rebuild":"bun scripts/emulators.ts rebuild","build:web":"bun run --cwd apps/web build --mode staging","test:hosting":"bun run --cwd apps/web build --mode emulator && firebase emulators:exec --only hosting --project demo-deepcuts 'bun test hosting-test'"}}
```

Gate levels (README "Gate levels" is operational copy): red/green runs only the plan's named test; `gate:step` runs `test:changed`, `test:policy`, `typecheck`, `lint`, secret scan plus plan-driven `test:changed:web`, `test:rules`, `bun run test -- --update-timings`, `fixtures:views` when touched; `gate:pr` runs full suite/emulator suites/builds once per slice/PR after cross-step review. `build:web` always passes a mode because web `build` is plain `vite build` (production waits for `.env.production`, M9).

Dev dependencies: latest stable at add time, exact-pinned in `package.json`/`bun.lock` (`bunfig.toml` `exact = true`); no versions here. Root: `eslint`, `typescript-eslint`, `typescript`, `@types/bun`, `@types/node` (Node 22), `firebase-tools`, `@firebase/rules-unit-testing`, `@playwright/test`, `@axe-core/playwright`; web devDependencies: `@happy-dom/global-registrator`, `@testing-library/*`; web packages (`wouter`, `@tailwindcss/vite`, `vite-plugin-pwa`) live in `apps/web/package.json` per LLD 7 (worker registration hand-rolled, `workbox-window` not direct).

`typescript` stays latest 6.x until typescript-eslint supports 7 (native compiler has no JS API).

Test isolation: `happy-dom` preload must not leak into engine/functions tests; `test` excludes `apps/web/src`, `test:web` runs separate Bun process with `@happy-dom/global-registrator` preload (LLD 7 conflict 10); guard test in `packages/engine/test` fails if DOM globals reach root `test` (`--parallel` implies `--isolate`).

Engine devDependency `fast-check` is in P5 allowlist (`lint-test/engine-deps.ts`); `FC_SEED`/`FC_NUM_RUNS` read by `packages/engine/test/support/fc.ts` (P11).

Workspace `package.json`: `"name": "@dc/<dir>"`, internal deps `"workspace:*"`; `engine`/`contracts` export `"exports": { ".": "./src/index.ts" }`. Packages consumed as source, never built alone; Vite/functions bundler compile in place.

`functions/package.json` is single source of truth for runtime versions:

```json
{
  "name": "@dc/functions",
  "private": true,
  "scripts": { "build": "bun scripts/build.ts", "typecheck": "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.test.json" },
  "dependencies": { "firebase-admin": "<pinned>", "firebase-functions": "<pinned>" },
  "devDependencies": { "@dc/engine": "workspace:*", "@dc/contracts": "workspace:*", "@types/node": "<pinned, 22 line>" }
}
```

`firebase-functions` stays latest stable until decision issue #7 says otherwise. `engine`/`contracts` are devDependencies (bundled, not cloud-installed). `zod` is a `contracts` dependency and is bundled.

## 4. Functions bundling

Firebase CLI uploads `source` and runs `npm install` in Cloud Build; it cannot resolve `workspace:*` and ignores `bun.lock` (tech-stack section 8), so `source` is `functions/dist`, self-contained.

`functions/scripts/build.ts` exports `build(root, { env?, check? })` (`root` = functions dir, `env` = install child env, tests prepend fake `npm` on `PATH`, `check` default true); `import.meta.main` wrapper runs on `functions`, prints `build: ok`, exits 1 with message on failure.
1. `package.json`: `RUNTIME_DEPS` (`firebase-admin`, `firebase-functions`) exact `x.y.z` (optional `-prerelease`/`+build`), no ranges/`^`/`~`/dist-tags/aliases/other runtime deps; else throw.
2. Delete `dist/index.cjs`; `Bun.build` `src/index.ts` → `cjs`, `target: "node"`, unminified, no sourcemap, external `RUNTIME_DEPS`/`RUNTIME_DEPS/*`; bundles workspace packages (`@dc/contracts`, `@dc/engine`) and `zod`.
3. Write `dist/package.json` (`name`, `private`, `main: "index.cjs"`, `engines.node: "22"`, pinned `dependencies`) only if changed.
4. `.install-ok` = sha256 of `dist/package.json`; run `npm install --omit=dev --no-audit --no-fund` in `dist` unless stamp matches and `dist/node_modules` + `dist/package-lock.json` exist; stamp removed before install, written only on success (retries next build; throws `npm install failed with exit code N`). Produces `package-lock.json` (Cloud Build `npm ci`) and `node_modules` (CLI discovery, Functions emulator).
5. Mirror `functions/.env*` (matching `^\\.env(\\..+)?$`, including `.env.local`) to `dist` byte-for-byte: remove copies without source, copy changed/missing, leave identical untouched. CLI reads `.env`, `.env.<projectId>`, `.env.local` from `dist`; `.env.local`/`.env.*.local` never upload (`firebase.json` `ignore`).
6. `checkBundle(root)` throws on any report.

`functions/scripts/check-bundle.ts` `checkBundle(root)`: messages, empty = good; CLI prints/exits 1; `build` throws non-empty. Bad unless:
1. `dist/index.cjs` has no `bun:`, `Bun.`, `@dc/` specifier.
2. Every `require`/`__require`/dynamic `import` target is `node:` builtin or starts with a `dist/package.json` dependency name.
3. Plain Node (`node -e` child `require('./dist/index.cjs')`, env only `PATH`, `HOME`, `GCLOUD_PROJECT=demo-deepcuts`; load failure shows first stderr lines; missing/non-major-22 `node` reported) exports every `functions/exports.json` name (LLDs 3-6: LLD 5 callables + `beforeEmailSent` when implemented, `identityOutbox`, `deletionRunner`, `notifyOutbox`, `reminderSweep`, `housekeeping`; the last three are not built, M7); missing/extra fails (`__esModule` not a function).
   - **Emulator-only exports:** load twice, deployed and with `FUNCTIONS_EMULATOR=true`; `undefined` not an export. Deployed defined exports equal `exports.json`; a `functions/exports.emulator.json` name defined there fails ("would deploy"); emulator gate equals `exports.json` + `exports.emulator.json`; name in both fails; any `functions/.env*`/`dist/.env*` setting `FUNCTIONS_EMULATOR` fails.
     - Holds because deploy discovery (firebase-tools 15.37.0, `deploy/functions/prepare.js`) passes only user `.env`, `FIREBASE_CONFIG`, `GCLOUD_PROJECT`, `GOOGLE_CLOUD_QUOTA_PROJECT`, `HOME`, `PATH`, `NODE_ENV`, while emulator adds `FUNCTIONS_EMULATOR=true` (`emulator/functionsEmulator.js` `getEmulatorEnvs`).
   - Callable `REGISTRY` vs `exports.json` callable subset (LLD 5 API1) checked in `functions/src/api/callable.test.ts`.

- P6. `bun run build:functions` deterministically produces `functions/dist` from `bun.lock` + sources; `check-bundle` passes; `dist/package.json` lists exactly exact-pinned `RUNTIME_DEPS`; failed `npm install` retries next build; `dist/.env*` equals `functions/.env*` set byte-for-byte.
- P7. Bundle loads/registers functions under Node 22 with no Bun on `PATH` (CI integration job removes Bun after building).
- Pinning: direct deps exact; transitive deps fixed by generated, uncommitted `dist/package-lock.json` (builds may differ across days). Decision: accept for v1; commit `functions/package-lock.json` copied to `dist` if it bites.

`firebase.json` (`bun test functions/scripts` asserts every block; `firestore` deploys LLD 3 section 3.1 rules, four composites, 17 field exemptions, seven TTL overrides incl. `claims`):

```json
{"functions":[{"source":"functions/dist","codebase":"default","runtime":"nodejs22","ignore":["node_modules","*.log",".install-ok",".env.local",".env.*.local",".secret.local",".emulator-harness.json"],"predeploy":["bun run build:functions"]}],"firestore":{"rules":"firestore.rules","indexes":"firestore.indexes.json"},"hosting":{"public":"apps/web/dist","rewrites":[{"source":"**","destination":"/index.html"}],"headers":[{"source":"**","headers":[{"key":"Cache-Control","value":"no-cache"}]},{"source":"/assets/**","headers":[{"key":"Cache-Control","value":"public,max-age=31536000,immutable"}]},{"source":"**","headers":[{"key":"Referrer-Policy","value":"no-referrer"}]}]},"emulators":{"auth":{"port":9099},"functions":{"port":5001},"firestore":{"port":8181},"hosting":{"port":5002},"ui":{"enabled":true,"port":4000},"singleProjectMode":true}}
```

`.firebaserc`: `{ "projects": { "default": "deepcuts-staging", "staging": "deepcuts-staging", "prod": "deepcuts-prod" } }`; CI always passes `--project`; default never `prod`. The committed file has no `prod` alias yet (not built, M9).

Cache headers match request path, not rewrite destination: `/` and deep links like `/g/{id}` need `**` no-cache first, `/assets/**` immutable later (later wins; `hosting-test`). `Referrer-Policy: no-referrer` prevents rejoin URL/game id leak in `Referer` (LLD 4).

SPA rewrite needs no `/__/` exclusion: `/__/*` (Auth helpers) is reserved Hosting namespace (`hosting-test`, live). Hosting emulator 5002 (macOS AirPlay 5000), Firestore 8181 (S2 Sprite runtime/sandboxes use 8080). Single service worker `/sw.js` (vite-plugin-pwa `injectManifest`), shell precache only; the FCM handler is not built (M7); no `/firebase-messaging-sw.js`.

Functions emulator runs `source` from `firebase.json` = `functions/dist` bundle (P9). No `--no-install` shortcut: `build:functions` precedes every emulator script.

## 5. Lint and TypeScript policy

**ESLint** (flat config, typescript-eslint; chosen over Biome for mature per-path import/global/syntax overrides).

```js
const NODE_IO=["node:*","fs","fs/promises","path","os","child_process","net","http","https","crypto","stream","worker_threads"];
const FIREBASE=["firebase","firebase/*","firebase-admin","firebase-admin/*","firebase-functions","firebase-functions/*","@firebase/*","@google-cloud/*"];
const BUN=["bun","bun:*"];
const CLOCK=[
{selector:"MemberExpression[object.name='Date'][property.name='now']",message:"No clock in engine; use ctx.now."},
{selector:"NewExpression[callee.name='Date'][arguments.length=0]",message:"No clock in engine; use ctx.now."},
{selector:"CallExpression[callee.name='Date']",message:"No clock in engine; use ctx.now."}];
const RANDOM={selector:"MemberExpression[object.name='Math'][property.value='random'], MemberExpression[object.name='Math'][property.name='random']",message:"Use the injected Rng."};
const CLOCK_AND_ENTROPY=[...CLOCK,RANDOM,{selector:"CallExpression[callee.object.name='performance']",message:"No clock in engine."}];
const FN_IMPORT_PATTERNS=[...BUN,"@dc/web"];
const FN_IMPORT_PATHS=[{name:"firebase-functions/v2/https",importNames:["onCall","onRequest"],message:"Use defineCallable() from api/callable."}];
const FN_GLOBALS=["Bun"];
const TESTS=["**/*.test.ts","**/*.test.tsx"];
export default [
{ignores:["**/dist/**","**/node_modules/**"]},
{files:["**/*.ts","**/*.tsx"],rules:{"@typescript-eslint/no-floating-promises":"error","@typescript-eslint/no-misused-promises":"error","@typescript-eslint/consistent-type-imports":"error"}},
{files:["packages/engine/src/**/*.ts"],ignores:TESTS,rules:{
"no-restricted-imports":["error",{patterns:[...FIREBASE,...NODE_IO,...BUN,"@dc/functions","@dc/web"]}],
"no-restricted-globals":["error","process","Buffer","fetch","setTimeout","setInterval","performance","crypto","Bun","window","document"],
"no-restricted-syntax":["error",...CLOCK_AND_ENTROPY]}},
{files:["packages/contracts/src/**/*.ts"],ignores:TESTS,rules:{
"no-restricted-imports":["error",{patterns:[...FIREBASE,...NODE_IO,...BUN,"@dc/*"]}]}},
{files:["apps/web/src/**/*.{ts,tsx}"],ignores:TESTS,rules:{
"no-restricted-imports":["error",{patterns:[...BUN,"firebase-admin","firebase-admin/*","@dc/engine","@dc/engine/*","@dc/functions"]}]}},
{files:["functions/src/**/*.ts"],ignores:["functions/src/api/callable.ts",...TESTS],rules:{
"no-restricted-imports":["error",{patterns:FN_IMPORT_PATTERNS,paths:FN_IMPORT_PATHS}],
"no-restricted-globals":["error",...FN_GLOBALS]}},
{files:["functions/src/api/callable.ts"],rules:{
"no-restricted-imports":["error",{patterns:FN_IMPORT_PATTERNS}],
"no-restricted-globals":["error",...FN_GLOBALS]}},
{files:["functions/src/store/**/*.ts"],ignores:TESTS,rules:{
"no-restricted-imports":["error",{patterns:[...FN_IMPORT_PATTERNS,"firebase-admin/auth","firebase-admin/messaging","**/notify","**/notify/*","**/identity","**/identity/*"],paths:FN_IMPORT_PATHS}],
"no-restricted-globals":["error",...FN_GLOBALS,"fetch"],
"no-restricted-syntax":["error",{...RANDOM,message:"Use deps.newSeed()."}]}},
{files:["functions/src/notify/**/*.ts"],ignores:TESTS,rules:{"no-restricted-syntax":["error",...CLOCK]}},
{files:["functions/src/notify/sweep.ts"],rules:{
"no-restricted-imports":["error",{patterns:[
{group:FN_IMPORT_PATTERNS},
{group:["@dc/engine","@dc/engine/*"]},
{group:["**/store/*","!**/store/index","!**/store/index.*"],message:"The sweep may import only listWaitingOn and runCommand, from the store index."},
{group:["**/store","**/store/index","**/store/index.*"],allowImportNames:["listWaitingOn","runCommand"],message:"The sweep may import only listWaitingOn and runCommand from the store."}],
paths:FN_IMPORT_PATHS}]}},
];
```

- P5. `bun run lint` fails on any `firebase*`, `@firebase/*`, `node:*`/Node I/O, `bun`, `bun:*` import, or `process`, `Buffer`, `fetch`, `setTimeout`, `performance`, `crypto`, `Bun` global in `packages/engine/src`; any `Date.now()`, `new Date()`, `Math.random()` there; any workspace import violating section 3. `packages/engine` also checks its `package.json` `dependencies` is `{"@dc/contracts"}` plus allowlisted pure libraries (`zod`).
- P12. `onCall`/`onRequest` imported only in `functions/src/api/callable.ts`; `defineCallable` (`callable` deprecated alias) sets `region`, `serviceAccount`, `enforceAppCheck: true`, `consumeAppCheckToken: false`, per-callable `runtime` options; implements LLD 5 section 4.2 pipeline (`allow` explicit principal kinds, no default; `limits`; `gameIdOf`; strict `output`; `sv` stamp; typed logging, no body). Every callable enforces App Check (A1, LLD 5 API1).
- P21. `functions/src/store/**` imports no Auth/FCM/identity/notify and uses no `fetch`/`Math.random` (ST2); `functions/src/notify/**` uses no `Date.now()`/`new Date()` (T3); `functions/src/notify/sweep.ts` imports neither Engine nor Store except `listWaitingOn`/`runCommand` from store index (T1; `allowImportNames`, probed against `../store`, `../store/index.js`, `@dc/engine/sub`). ST2/T3 tests in LLDs 3/6.
  - Store/sweep blocks re-include `FN_IMPORT_PATTERNS`, `FN_IMPORT_PATHS`, `FN_GLOBALS` (flat config replaces rule options), keeping P12/P7. `lint-test/` fixtures assert `onCall`, `bun:*`, `Bun` violations in Store file/`sweep.ts` reported and blocks fire/stay quiet.
- P7 (lint half). No `Bun`/`bun`/`bun:*` in shipped code (`packages/*/src`, `functions/src`, `apps/web/src`); `bun:test` only in `*.test.ts`, `functions/test-integration`, `rules-test`; build/ops scripts (`functions/scripts`, `scripts`) may use `Bun.*`; `api/callable.ts` exempt only from P12 import ban, not Bun ban.
- Warnings are errors (`--max-warnings 0`; unused `eslint-disable` warns). Type-aware: `no-floating-promises`, `no-misused-promises`, `consistent-type-imports`. `*.test.ts` exempt from import/global bans; type-aware rules apply.
- `parserOptions.project` lists all tsconfigs (packages, functions, web incl. `apps/web/tsconfig.node.json` for `vite.config.ts`, `lint-test`, `rules-test`, `scripts`, `hosting-test`, `privacy-test`); new TS outside them (`functions/scripts`, `apps/web/vite.config.ts`, `rules-test`, `e2e`, `scripts`) needs a tsconfig listed same change. Clock/entropy member selectors catch aliases (`const f = Date.now`), not `globalThis.Date.now()` (typecheck isolation covers `window`).
- Policy tests (`bun test lint-test`): virtual snippets to real `eslint.config.js`/`tsc -p`; forbidden reported, permitted not; P5 dependency check `lint-test/engine-deps.ts`.

**TypeScript.** One strict base, per-package `lib`/`types` so the compiler also enforces isolation (engine `process`/`setTimeout` fails typecheck, not only lint).

```jsonc
// tsconfig.base.json
{"compilerOptions":{"target":"ES2023","module":"ESNext","moduleResolution":"Bundler","strict":true,"noUncheckedIndexedAccess":true,"exactOptionalPropertyTypes":true,"noImplicitOverride":true,"noFallthroughCasesInSwitch":true,"verbatimModuleSyntax":true,"isolatedModules":true,"skipLibCheck":true,"noEmit":true,"resolveJsonModule":true}}
```

|Package|`lib`|`types`|Notes|
|---|---|---|---|
|`packages/engine`, `packages/contracts`|`["ES2023"]`|`[]`|No DOM/Node (`process`, `Buffer`, `setTimeout`, `fetch` absent)|
|`functions`|`["ES2023"]`|`["node"]`|`@types/node` 22 line|
|`apps/web`|`["ES2023","DOM","DOM.Iterable"]`|`[]`|`jsx: react-jsx`|
|tests|per package|adds `["bun"]`|`tsconfig.test.json` extends package config, includes `**/*.test.ts` + `test-integration`; main config excludes them so `bun-types` cannot leak into shipped code|

- P8. `bun run typecheck` runs `tsc --noEmit` for every package/test config plus `lint-test/tsconfig.json`. Each test config needs an input, so packages carry `src/index.test.ts` smoke tests until real tests exist. CI asserts `git diff --exit-code` after `bun install --frozen-lockfile`, `lint`, `build:functions`.

## 6. Test pyramid and emulator setup

Which level owns which claim: [testing.md](../testing.md).

|Level|Command|Runs where|Gate|
|---|---|---|---|
|Engine unit/property (fast-check; E1-E18, V2-V5)|`bun test packages` (in `bun run test`)|Bun|every PR|
|Projector privacy (oracle, non-interference, 14 mutants; in `bun run test`, not `test:changed`)|`bun run test:privacy`|Bun|slice/PR, conditional step check; release random arm (8.5)|
|Functions unit|`bun test functions/src` (in `bun run test`)|Bun|every PR|
|Functions build scripts (`build`, `check-bundle`; fixtures, fake `npm`)|`bun test functions/scripts` (in `bun run test`)|Bun|every PR|
|Lint/compiler policy|`bun test lint-test` (in `bun run test`, `test:policy`)|Bun|every PR|
|Web unit (happy-dom, Testing Library)|`bun run test:web`|Bun, separate process (`happy-dom` globals isolated)|every PR|
|Rules|`bun run test:rules`|Firestore emulator (Java; CI temurin 21). `rules-test/store.rules.test.ts`: LLD 3 section 3.3 matrix (`matrix.ts`, 2004 cases, 12 principals + count guard) against `firestore.rules` from disk|every PR|
|Function integration|`bun run test:integration`; CI `test:integration:logs` (P19 sentinel harness)|Auth+Firestore+Functions emulators, **Node bundle** (Java; `functions/test-integration/store/` uses emulator-only `storeHarness` against deployed rules/indexes; seeded in-suite by `scripts/seed.ts`)|every PR|
|Hosting config (headers, cache, SPA rewrite, `/__/`)|`bun run test:hosting`|Hosting emulator serving `--mode emulator` build of `apps/web/dist` (overwrites it; `emulator` job only, never after `build:web`)|every PR (`emulator`)|
|Web build/size (`vite build` per mode, App Check token guard, `check-web-size`)|`bun test scripts` (in `bun run test`)|Bun, `vite build` into temp dirs|every PR|
|Step gate (affected unit/script tests + fs-reading policies)|`BASE=<sha> bun run gate:step`|Bun|every step of batch run; not full suite; conditional checks plan-driven|
|Slice/PR gate (full suite, emulator suites, builds)|`bun run gate:pr`|Bun + emulators, Playwright, builds|once per slice/PR after cross-step review|
|Release deep privacy (random arm)|`FC_SEED=<recorded> FC_NUM_RUNS=2000 bun run test:privacy`|Bun|before release tag (M9 step 9.5); not CI|
|Persistent integration harness|`bun run emulators:start`, `bun scripts/emulators.ts exec -- bun test ...`, `bun run emulators:stop`|Auth+Firestore+Functions emulators, one process across slice|integration-facing steps; `test:integration:logs` isolated slice gate|
|End to end (Playwright chromium: desktop 1280, Pixel 7)|`bun run test:e2e` (`E2E_SHARD=<i>/3` CI; 3 duration-grouped shards from `e2e/shards.json` resolved by `scripts/e2e-shards.ts`; CI step runs `bun scripts/e2e-budget.ts -- bun run test:e2e`)|Auth+Firestore+Functions emulators, `vite preview` of `--mode emulator` build (`apps/web/.env.emulator`)|every PR (`e2e` matrix, 3 shards; budget 480 s, warning not failure)|
|Post-deploy smoke|`bun scripts/smoke.ts`|Real staging/prod|after each deploy. Prod: not built (M9). |

- P9. Integration/e2e run against `functions/dist/index.cjs` through Functions emulator, never `functions/src` under Bun. `test:integration` rebuilds bundle; `verify` runs `scripts/check-bundle-no-bun.sh` (P7) after `build:functions` to prove Node load without Bun; `emulator` process still has Bun (test runner). The e2e seeding helper (`e2e/support/seed.ts`) uses the same emulator-only `storeHarness` (`run`/`load`, the real Store/projector on the Node bundle) and real guest `joinGame` `#k=` rejoin links; host sign-in/create stays the UI path, and the helper never deploys.
- P10. Rules suites cover every LLD 3 section 3.3 denial (aggregate, drafts, outbox, events, idem, `joinIdem`, `roomCodes`, `pushSubs`, `saves`, `claims`, another player's view, `views/spectator` when `enabled` false) and fail if any reads/writes. `scripts/rules-coverage.test.ts` (`bun run test`, verify job) lists `firestore.rules` collections and fails naming any collection in `firestore.rules`, LLD 3 section 2.1 map or tech-stack section 5 the matrix misses; case-count guard fails skipped rows/principals.
- P11. Tests use deterministic seeds: engine property tests read `FC_SEED` from env and print it on failure.
- Emulator specifics: Firestore needs Java 21 (`actions/setup-java`, temurin); binaries cache `~/.cache/firebase/emulators`; integration uses `FIRESTORE_EMULATOR_HOST`/`FIREBASE_AUTH_EMULATOR_HOST` (set by `emulators:exec`).
  - Functions emulator `skipTokenVerification`: no token validity check, but with `enforceAppCheck: true` still rejects `unauthenticated` without `X-Firebase-AppCheck` header; integration and web `--mode emulator` attach unsigned well-formed token via SDK `CustomProvider` (LLD 7 section 3.1). Real enforcement (forged/expired rejected) covered by P12 + post-deploy smoke (tokenless rejected).
- Integration tests: Bun `bun:test` callables over HTTP via Firebase JS SDK (`connectFunctionsEmulator`), exercising callable protocol/auth context/custom-token rejoin; Admin SDK seeds emulator.
- Clock/randomness: functions read `now` from one `clock()` in `functions/src`, tests set env var honored only when `FUNCTIONS_EMULATOR === "true"`.
  - **Store integration:** suites reach `runCommand`/`load` via emulator-only `storeHarness` (`functions/src/harness/store.ts`, in `exports.emulator.json`, `undefined`/absent outside emulator, re-gated in handler), taking per-request `now`, per-attempt `seeds`, `faults`, actor; reporting `attempts`, distinct written docs, every attempt seed (LLD 3 section 10.1).
    - Runtime shape `RT.harness` (command shape, 300 s timeout, 8 ABORTED-backoff attempts); deploys nothing (`check-bundle` proves not deployed).
  - Both emulator-only exports use `defineCallable`, carry `{v: CONTRACT_V}` on every request.

## 7. Secrets and configuration

|Kind|Where|Examples|
|---|---|---|
|Public client config|Committed `apps/web/.env.staging`, `.env.production`, `.env.emulator` (Vite `.env.[mode]` in default `envDir`, web workspace root), loaded by `vite build --mode <mode>`. `*.local` gitignored, never used by CI|Firebase web config, reCAPTCHA Enterprise site key, functions region, `VITE_APP_ENV`. Web API key public (ships in bundle), restricted to six services by `provision-staging.sh apikey` (V15); no HTTP-referrer restriction|
| Function params (non-secret) | `defineString`/`defineInt`/`defineBoolean` with committed `functions/.env.deepcuts-staging`, `functions/.env.deepcuts-prod`. | `REMINDER_SWEEP_CRON`, rate-limit numbers (LLD 5 7.3), `APP_ORIGIN` (per env; invite/rejoin URL base), `CODE_WINDOW_MS` (default 72 h), `CODE_LOOKUP_ENABLED` (kill switch, default true), `TRUSTED_HOPS` (proxy hops for IP derivation, LLD 5 7.2), `COMMAND_MIN_INSTANCES` (0 staging, 1 prod) |
| Secrets | Secret Manager via `defineSecret`, bound per function | `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT`, `SEAT_DERIVATION_KEY`; detail below. |
|CI credentials|None stored; GitHub OIDC to Workload Identity Federation (P3)|Variables only provider/SA names: `WIF_PROVIDER_STAGING`, `DEPLOYER_SA_STAGING` (prod equivalents M9). GitHub environments: `staging` (exists, holds `APPCHECK_DEBUG_TOKEN`), `production` (M9)|
|App Check debug tokens|GitHub environment secrets (`staging`, `production`)|`APPCHECK_DEBUG_TOKEN` used by `scripts/smoke.ts`; preview job web build exposes `staging` value to Vite as `VITE_APPCHECK_DEBUG_TOKEN` (step `env`, never env file)|

**Function params (non-secret)**

- CLI reads `.env.<projectId>` (or `.env.<alias>`) from `functions/dist`, so `build.ts` copies every `functions/.env*` to `dist` (section 4); named by project id because CI passes `--project <projectId>`

**Secrets**

- `RATE_LIMIT_HASH_SALT` (IP hashing for counters, R2/A4)
- `LOG_HASH_SALT` (id hash in logs)
- `SEAT_DERIVATION_KEY` (32 random bytes, canonical base64 text: 44 chars, one `=`; code trims newline, decodes, requires 32 bytes; derives seat secrets, LLD 4; rotation invalidates every rejoin link; must exist before the functions deploy, V11)

**Not built (M9).** Every prod file, variable and environment in this table. **Not built (M7).** `REMINDER_SWEEP_CRON`.

- P13. No secret value committed. CI `verify` runs `betterleaks` 1.10.1 (`.betterleaks.toml`) on every PR over **source tree only** (`git ls-files --cached --others --exclude-standard`, `scripts/scan-secrets.ts`), never build output (`apps/web/dist` legitimately inlines public config, outside allowlist). `scripts/install-betterleaks.sh` pins version, verifies asset sha256 (mismatch installs nothing, fails job).
  - Secret Manager secrets created out of band (`gcloud secrets create`); `fn-runtime` only value reader; `ci-deployer` reads metadata (`roles/secretmanager.viewer`) to bind. Firebase web config/reCAPTCHA site keys are public by design, only credential-shaped repo values.
  - **Emulator-only secrets:** emulator reads `.secret.local` from `functions/dist`; `test:integration` runs `bun scripts/write-emulator-secrets.ts` after `build:functions` writing obvious dummies for `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT`, `SEAT_DERIVATION_KEY` (base64 of 32 obvious bytes). File `.gitignore`d, excluded by `firebase.json` functions `ignore`, removed by every `build:functions`; real secrets out-of-band, bound per function, read at call time.
    - `command` spends `cmd_uid`/`draft_uid`/`vote_uid` in emulator suite; `joinGame` reads `SEAT_DERIVATION_KEY` (decoded, 32 bytes).
- P14. Staging/prod secrets distinct. Function code has no `if (project === ...)` branches; differences only from params.
- Preview builds are public staging URLs, embedding staging debug token via `VITE_APPCHECK_DEBUG_TOKEN`; only preview build sets it (`deploy-staging` live and prod builds leave unset, use reCAPTCHA Enterprise). Staging disposable, token rotatable; accepted (Open questions).

## 8. CI/CD (GitHub Actions)

One workflow `.github/workflows/ci.yml`; fork PRs run `verify`, `emulator`, `e2e` only (no secrets, no preview).

|Trigger|Jobs|
|---|---|
|`pull_request`|`verify`, `emulator`, `e2e`, then `preview` (same-repo only)|
|push to `main`|`verify`, `emulator`, `e2e`, then `deploy-staging`|
|push tag `v*.*.*`|`verify`, `emulator`, `e2e`, `check-tag`, then `deploy-prod` (environment `production`, required reviewer). Stub only: not built (M9). |
|`workflow_dispatch` input `ref` (existing release tag, e.g. `v1.4.2`)|Rollback/redeploy from that tag: same as tag push. Not built (M9). |

`scripts/ci-policy.test.ts` asserts this over parsed YAML on every PR; `actionlint` (pinned in README) checks syntax.

- Workflow: triggers above; `env.DEPLOY_REF` = `refs/tags/<inputs.ref>` for dispatch, `github.sha` for branch push, `github.ref` otherwise; every checkout uses it. `concurrency.group: ci-${{ inputs.ref || github.ref }}`, `cancel-in-progress` true only for `pull_request`. `permissions: { contents: read }`; jobs on `ubuntu-24.04`.
- `verify`:
  - checkout, setup-bun (`.bun-version`), setup-node 22, `bun install --frozen-lockfile`, secret scan (P13, before build), `bun run lint`, `bun run typecheck`, `bun run test`,
  - `bun run test:compat` (regenerate every `CALLABLES` schema, compare `packages/contracts/compat/v{CONTRACT_V}.json`; violation needs `CONTRACT_V` bump + adapter, never snapshot edit), `bun run test:web`, `bun run build:functions`, `scripts/check-bundle-no-bun.sh` (P7), `bun run build:web`, `bun scripts/check-web-size.ts`, `bun run fixtures:views` (re-export committed fixtures), `git diff --exit-code` (P8, last; compat read-only proof). No web artifact uploaded.
- `emulator`: setup-java temurin 21, cache `~/.cache/firebase/emulators` keyed on `bun.lock`, `bun run test:rules`, `bun run test:integration:logs` (P19), `bun run test:hosting`.
- `e2e`:
  - matrix `shard: [1, 2, 3]` matching the shard IDs in `e2e/shards.json` (three duration-grouped shards assigned by recorded per-spec duration from CI run 52388246467, with provenance), `fail-fast: false`;
  - per shard Bun, Node 22, Java 21, emulator cache on `bun.lock`, `bun install --frozen-lockfile`, `bunx playwright install --with-deps chromium`, then the single `bun scripts/e2e-budget.ts -- bun run test:e2e` step with `E2E_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}`: the wrapper times the whole step, emits a GitHub `::warning::` when elapsed exceeds 480 s (8 minutes) and never changes the child's exit status;
  - `bun run test:e2e` runs `bun scripts/e2e-shards.ts` inside `firebase emulators:exec`, which runs all specs locally when `E2E_SHARD` is unset or exactly that shard's explicit files in CI and rejects any other value with exit 2.
  - On failure only uploads `playwright-report/` + `test-results/` as `playwright-report-${{ matrix.shard }}` (7 days). Viewport-pinned specs use `onlyInProject`.
- `preview`:
  - `if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository`, `needs: [verify, emulator, e2e]`, `environment: staging`, permissions `contents: read`, `id-token: write`, `pull-requests: write`;
  - `bun run build:web` with `VITE_APPCHECK_DEBUG_TOKEN: ${{ secrets.APPCHECK_DEBUG_TOKEN }}` on **only that step**; `google-github-actions/auth` (`vars.WIF_PROVIDER_STAGING`, `vars.DEPLOYER_SA_STAGING`); `bunx firebase hosting:channel:deploy pr-<n> --project deepcuts-staging --expires 7d --non-interactive --json`; reads URL from JSON; upserts one PR comment (marker `<!-- dc-preview -->`, `gh api` workflow token).
- `deploy-staging`: `if: github.event_name == 'push' && github.ref == 'refs/heads/main'`, `needs: [verify, emulator, e2e]`, `environment: staging`, concurrency `deploy-staging` (never cancels), permissions `contents: read`, `id-token: write`.
  - Steps in P16 order, each own step: `build:functions`, `build:web`, `bunx firebase deploy --only firestore --project deepcuts-staging --non-interactive`, `bun scripts/wait-indexes.ts --project deepcuts-staging --timeout-min 30`, P15 deletion guard (`gcloud functions list` vs `functions/exports.json`), `--only functions --force`, `--only hosting`, `bun scripts/ops-apply.ts --project deepcuts-staging`, `bun scripts/smoke.ts --project deepcuts-staging` with `APPCHECK_DEBUG_TOKEN` (env secret) and `SMOKE_IDENTITY_SIGNER` from `vars.SMOKE_IDENTITY_SIGNER_STAGING` (unset/empty skips identity probe).
- `check-tag`: tag push/dispatch, `needs: [verify, emulator, e2e]`; asserts `$DEPLOY_REF` matches `^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$`, then `fetch-depth: 0` checkout asserts `git merge-base --is-ancestor "$(git rev-parse HEAD)" origin/main` (P17). Covered by policy test; live run waits for first tag.
- `deploy-prod`: stub until M9 (`if: false`, `needs: [check-tag]`, no environment/`id-token`/cloud step). M9 removes guard, adds approval, prod WIF variables, steps same as `deploy-staging` (including `wait-indexes`) with `--project deepcuts-prod`, `--mode production`, concurrency `{ group: deploy-prod, cancel-in-progress: false }`. `.github/actionlint.yaml` ignores constant-`if: false` message.

- P15. Deploys use `--non-interactive` and explicit `--project`. Only functions uses `--force`: `identityOutbox`/`deletionRunner` (`retry: true`) require it non-interactively; prior step fails if any project function is absent from `functions/exports.json`, so force cannot silently delete. Removing a function is manual `functions:delete`.
- P16. Deploy order: Firestore rules/indexes → functions → Hosting. Between Firestore and functions, `scripts/wait-indexes.ts` polls `gcloud firestore indexes composite list` and `gcloud firestore fields ttls list` every 30 s (no `fields list`) until composites `READY` and seven TTL configs `ACTIVE` (incl. `claims`), failing after 30 min without deploying functions; `CREATING` retried, `NEEDS_REPAIR`/missing/non-zero `gcloud`/timeout fails immediately naming offender. After Hosting, before smoke: `scripts/ops-apply.ts` (P20).
- P17. Prod deploys only from a tag whose commit is ancestor of `main`, after `production` approval. Tag push and `workflow_dispatch` rollback both pass `check-tag` (ref matches `refs/tags/v*.*.*`, commit ancestor of `origin/main`) and `production` gate. Prod rebuilt from tag with same `bun.lock`, not copied from staging; web differs by `--mode`. Only `check-tag` exists; the rest is not built (M9).
- P18. Third-party actions pinned to a major at minimum; `scripts/ci-policy.test.ts` holds oldest accepted major of each (no deprecated Node runtimes; new actions added). Workflow default `permissions: contents: read`; `id-token: write` only on `preview` and `deploy-staging` (prod stub none until M9). Fork PRs cannot reach `preview` (same-repo `if`) or `staging`; no credentials/secrets/WIF variables outside those two jobs (asserted).
- PR previews use staging backend on `main`; behavior changes verified by emulator jobs, not preview. LLD 5's `v` gate and additive-only rules (LLD 5 section 2.6) keep a newer preview safe for compatible changes; a PR that changes the callable contract cannot be previewed end to end. Per-PR function codebases were rejected (cost and cleanup).
- Rollback: manual `workflow_dispatch` (`gh workflow run ci -f ref=v1.4.1`) with previous release tag; every job checks out tag, reruns `verify`, `emulator`, `e2e`, `check-tag`, `deploy-prod` behind same `production` approval; functions, web, rules/indexes revert to tag versions. Contract/data-shape rollback follows LLD 5 version policy. CI never rolls back data. Staging: revert on `main`. Not built (M9).
- Node/Bun pinned (`node-version: 22`, `.bun-version`); `firebase-tools` pinned root devDependency.

## 9. Observability

Mirrors HLD 4.5 and tech-stack section 9; this LLD fixes conventions.

**Logger.** `functions/src/log.ts` wraps `firebase-functions/logger`, the only logging path (lint forbids `console.*` in `functions/src`); typed fields, unknown keys are type errors and dropped at runtime.

**Not built (M7).** Nothing emits the notification, push, sweep or redrive events yet, so their metrics, dashboard tiles and alert policies are applied but have no data.

|Field|Meaning|
|---|---|
| `event` | Stable event names, listed by source below. Unlisted is a type error; no `outbox.sent` (`notify.row.done` replaces it) |
|`callable`, `principalKind` (`host`\|`seat`\|`spectator`\|`guest`\|`none`), `clientV`|API lines (LLD 5 section 9)|
|`gameId`, `version`|Game-scoped lines; `version` read (and written on success)|
|`commandType`, `outcome` (`ok`\|`rejected`\|`error`), `reason` (`ErrorCode` or LLD 5 section 9 log-only codes)|Command/API lines|
|`playerId`|Opaque id|
|`latencyMs`, `attempts`|Timing; transaction attempts (retry rate = `attempts > 1`)|
|`replay`|True if idempotency ledger served it|
|`bucket`, `retryAfterMs`|`rate.limited` lines|
|`rowId`, `kind`|Outbox row id (`v{n}_{i}`), event/notification kind|
|`recipients`, `devices`, `eventToFcmMs`|Fan-out counts; `now - row.at` after first send|
|`result`|`sent`, `failed`, `pruned`, `invalid_argument` on `push.result`|
|`ipHash`, `uidHash`|HMAC `LOG_HASH_SALT`, 12 hex chars; never raw IPs|
|`count`, `sent`, `pruned`, `failed`, `skipped`, `pages`, `listed`, `replayed`, `noop`|Notification/sweep volumes (superset of LLD 6 section 7.2)|

**`event`**

- Store: `command.done`, `command.rejected`, `txn.retry`, `store.size.warn`, `deletion.stuck`, `roomcode.collision`.
- API (LLD 5): `api.done`, `api.detail.stripped`, `rate.limited`, `ip.unresolved`, `email.guard.error` (email guard fail-open), `api.error` (log-only non-`HttpsError` throw; Error Reporting group).
- Identity (LLD 4): `auth.join`, `auth.rejoin`, `auth.reissue`, `auth.revoke`, `auth.purge.partial`, `seat.stamp.error` (`gameId`, `playerId` only).
- Notifications (LLD 6): `notify.row.done`, `notify.dedupe`, `notify.payload_invalid`, `notify.poison`, `push.result`, `push.register`, `push.unregister`, `reminder.sweep.done`, `reminder.sweep.game_failed`, `outbox.redrive`.

**Forbidden in logs, errors, `HttpsError` detail (P19):** card text/drafts; display names; emails; seat tokens/rejoin secrets/URL fragments; Firebase ID/custom tokens; FCM tokens/push endpoints; raw IPs; pitch text; pre-commit submission-owner links (no `cardId` with `playerId` for `confirmSubmission`, no `revealOrder`, no `submissionId`-owner map). Unhandled errors log as `Error` objects (Error Reporting groups) with payload-scrubbed message.

- P19. `bun run test:integration:logs` (`scripts/run-integration-sentinels.ts`) runs integration suite, captures emulator output + `firebase-debug.log`, fails on sentinel (`scripts/log-sentinels.ts`; reports file/line, never line).
  - Sentinels: `functions/test-integration/sentinels.test.ts` (accepted `ping`, rejected call, every field) and `functions/test-integration/command.test.ts` (`NAME-SENTINEL-*`, `NAME-SENTINEL-host`, `CARD-SENTINEL-*` hand/draft, `STRIP-SENTINEL`, `CARD-SENTINEL-error`, host + three seats, `startGame`→`ENDED`).
  - Mutation-proven (`console.log(req.data)` in `ping` fails). Not covered: email (`sentinel@example.test`)/pitch via real callables, push endpoints (M7), deck sentinels (M10). Log half of R1.

**Log-based metrics** (`ops/metrics/*.yaml`, idempotently applied by `scripts/ops-apply.ts`):

|Metric|Source|Labels|
|---|---|---|
|`dc_command_total`|counter, `event="command.done" or "command.rejected"`|`commandType`, `outcome`, `reason`|
|`dc_command_latency_ms`|distribution of `latencyMs` on `command.done`|`commandType`|
|`dc_txn_retry_total`|counter, `event="txn.retry"`|none|
|`dc_push_total`|counter, `event="push.result"`|`result` (`sent`, `failed`, `pruned`, `invalid_argument`)|
|`dc_reminder_sent_total`|distribution of `sent` on `event="reminder.sweep.done"` (Logging cannot sum field to counter)|none|
|`dc_roomcode_collision_total`|counter, `event="roomcode.collision"` (LLD 3 createGame retry)|none|
|LLD 5 metrics|`dc_api_total`, `dc_api_latency_ms`, `dc_ratelimit_total`, `dc_api_invalid_total`, `dc_client_outdated_total`, `dc_idem_replay_total`, `dc_appcheck_denied_total`|LLD 5 section 9|
|`dc_api_error_total`|counter, `event="api.error"` (function-failure alert)|none|
|LLD 6 metrics|`dc_push_pruned_total`, `dc_push_invalid_argument_total`, `dc_reminder_push_total`, `dc_notify_dedupe_total`, `dc_notify_latency_ms`, `dc_notify_poison_total`|LLD 6 section 7.3|

Twenty files `ops/metrics/<metric id>.yaml`. Logging API: `bucketOptions` is **top-level** (`metricDescriptor` copy rejected; required on `DISTRIBUTION`); Cloud Functions log-derived metrics use **`cloud_run_revision`**, not `global` (Firestore tiles `firestore.googleapis.com/Database`).

**Dashboard** (`ops/dashboards/main.json`, per project, display `dc main`, nine widgets): command/rejection rate by `reason`; p50/p95/p99 latency by `commandType`; retry ratio; `command` instance count + cold starts; push sent/failed/pruned; reminders/sweep; Firestore reads/writes. Cold starts chart Cloud Run container startup latency for `command` (`run.googleapis.com/container/startup_latencies`); other tiles use built-ins.

**Alert policies** (`ops/alerts/*.json`, owner email channel; prod + staging, staging warning severity):

|Alert|Condition|
|---|---|
|`command` error rate|`outcome=error` >2% over 10 min (rejections not errors)|
|`command` latency|p95 >3 s for 15 min (cold starts alone must not fire)|
|Transaction contention|retry ratio >20% for 15 min|
|Sweep missed|no `reminder.sweep.done` for 3 h (hourly job)|
|Push health|failed share >50% over 1 h, ≥20 attempts|
|Function failure|any new Error Reporting group; implemented as `dc_api_error_total` >0 for 10 min|
|Stuck deletion|any `deletion.stuck` line (LLD 3)|
|Store size|any `store.size.warn` line (LLD 3)|
|Identity|`auth.revoke` retries >5/h; any `auth.purge.partial` repeating for same game (LLD 4)|
|Notification pipeline|any `notify.poison`/`notify.payload_invalid`; `dc_push_invalid_argument_total` >5 in 1 h; `dc_notify_latency_ms` p95 >60 s for 30 min; `outbox.redrive` >20 rows (LLD 6)|
|API health|LLD 5 section 9 alerts (invalid-request share, `CLIENT_OUTDATED`, `ip.unresolved`, `api.detail.stripped`, `code_ip` spike, App Check denials)|
|Budget|section 2 thresholds|

Twenty policies in `ops/alerts/`, on `dc-owner` email channel.

Shapes: metric threshold; PromQL ratio (command error rate, contention, push health, API invalid share); **log-matched** for "any `<event>` line" rows (`deletion.stuck`, `store.size.warn`, `auth.purge.partial`, `ip.unresolved`, `api.detail.stripped`, poison/payload-invalid), numeric rows (`outbox.redrive` >20, `auth.revoke` `attempts > 5`) include the number in the log filter.

Each file has `userLabels.managed_by: ops-apply` and one `__NOTIFICATION_CHANNEL__` placeholder replaced by channel name; log-matched policies carry `alertStrategy.notificationRateLimit` (one/5 min; required there, rejected on thresholds). Budget is Cloud Billing (V2).

- P20. `ops-apply` idempotent, runs on every staging/prod deploy: own step after `--only hosting`, before `scripts/smoke.ts` in `deploy-staging` (prod M9). Missing declared metric/dashboard/alert or `dc-owner` channel fails deploy naming it (`ops-apply` refuses workaround). Log retention default 30-day bucket.

## 10. Production readiness checks (rolled up)

CI-checked where marked: P5/P21 lint; P6/P7 bundle + `exports.json`; P9-P11 suites incl. `test:web`; P12 `defineCallable` (lint, LLD 5 registry tests); P13 secret scan; WC16 web size (`check-web-size.ts`); P15-P18 workflow (`scripts/ci-policy.test.ts`); P19 log sentinels (`ping`, rejected call, full game). Manual at project creation, re-verified by walkthrough: P1, P3, P4, P20, section 2, the table and the blocks under it (Identity Platform, seven TTL groups incl. `claims`, FCM APIs).

Release deep privacy run (not CI): M9 step 9.5 runs `FC_SEED=<recorded> FC_NUM_RUNS=2000 bun run test:privacy` on release commit before tag, recording seed/count; failure blocks tag. Not built (M9): no release has run it.

## 11. Provisioning and deploying a project, step by step

The steps name staging; production is not built (M9). They are unproven as a whole on a project created from them alone.

**A. Cloud setup (once, ~45 min).** `scripts/provision-staging.sh` implements each step; `scripts/verify-staging.sh` proves section 2.1. Run `BILLING_ACCOUNT=<id> scripts/provision-staging.sh all`; never commit billing id.
1. *(`project`, `firebase`; V1, V2, V14)* `deepcuts-staging` via `gcloud projects create`; billing; Blaze; budget/alerts (section 2).
2. *(`firestore`; V3, V4)* Firestore Native `nam5`; no TTL here: `firestore.indexes.json` declares seven policies (incl. `claims`), step 12 applies (decision #5); V4 fails until then. `gcloud firestore fields ttls list` (no `fields list`) shows seven `ACTIVE` after `CREATING`.
3. *(`apis`; V5; `gcloud services enable` takes at most 20 services per call; the script sends batches of 10)* Enable `APIS` block in `scripts/provision-staging.sh` (22 services incl. `firestore`, `firebase`, `firebasehosting`, `sts`, `cloudbilling`, `billingbudgets`, `eventarc.googleapis.com`); V5 asserts each is enabled; never hand-run a subset.
4. *(`auth`; V6)* Identity Platform (`POST identitytoolkit.googleapis.com/v2/projects/<p>/identityPlatform:initializeAuth`, `PATCH admin/v2/projects/<p>/config`); Email link, Anonymous, auto-cleanup, App Check enforcement for Auth; authorized domains.
5. *(`webapp`, `appcheck`, `config`, `apikey`; V7, V12, V15)* Web app; config to `apps/web/.env.staging`; reCAPTCHA Enterprise key, App Check registration, site key in env; debug token as `APPCHECK_DEBUG_TOKEN` in GitHub `staging`. API key restricted to client services (`apikey`, V15), no HTTP-referrer restriction (`smoke.ts` exchanges debug token, no `Referer`).
6. *(`iam`; V8, V9)* `fn-runtime`/`ci-deployer` section 2 roles plus **self-grant**: `gcloud iam service-accounts add-iam-policy-binding fn-runtime@deepcuts-staging.iam.gserviceaccount.com --member=serviceAccount:fn-runtime@deepcuts-staging.iam.gserviceaccount.com --role=roles/iam.serviceAccountTokenCreator`.
   - Default compute SA (no `Editor`): `roles/storage.objectViewer`, `roles/artifactregistry.writer`, `roles/logging.logWriter`, `roles/run.invoker`, `roles/eventarc.eventReceiver`; `fn-runtime` gets invoker/eventarc too.
   - PubSub service agent: `roles/iam.serviceAccountTokenCreator` project-level. `ci-deployer`: `roles/iam.serviceAccountTokenCreator` on `fn-runtime` (smoke probe; blast radius/M9 section 2).
   - Enable probe: `gh variable set SMOKE_IDENTITY_SIGNER_STAGING --repo <repo> --body fn-runtime@deepcuts-staging.iam.gserviceaccount.com`; else skip.
7. *(`wif`, `secrets`; V10, V11, V12)* WIF pool/provider restricted to repo; GitHub variables `WIF_PROVIDER_STAGING`, `DEPLOYER_SA_STAGING`; random secrets `RATE_LIMIT_HASH_SALT`, `LOG_HASH_SALT`, `SEAT_DERIVATION_KEY`; params in `functions/.env.deepcuts-staging` (`APP_ORIGIN`, `CODE_WINDOW_MS`, `CODE_LOOKUP_ENABLED`, `TRUSTED_HOPS`, `COMMAND_MIN_INSTANCES`).

**B. Local proof (no cloud)**

8. `bun install`, `bun run lint`, `bun run typecheck`.
9. `bun run build:functions` (`build: ok`; a second run installs nothing). `functions/dist`: `index.cjs`, `package.json`, `package-lock.json`, `node_modules/firebase-admin`, `.install-ok`, `.env.deepcuts-staging`.
10. `bun run test:integration` (Node bundle on the emulators), `bun run test:web`, `bun run build:web`, `bun scripts/check-web-size.ts`.

**C. Deploy**

11. No `firebase login:ci`; local `gcloud auth application-default login` as owner.
12. `bunx firebase deploy --only firestore --project deepcuts-staging --non-interactive` deploys `firestore.rules` + `firestore.indexes.json` (LLD 3 section 3.1 rules, four composites, 17 field exemptions, seven TTL `fieldOverrides` incl. `claims`; decision #5). `bun scripts/wait-indexes.ts --project deepcuts-staging --timeout-min 30` waits composites `READY` + seven TTL configs `ACTIVE` (`gcloud firestore indexes composite list`, `gcloud firestore fields ttls list`).
13. `bunx firebase deploy --only functions --project deepcuts-staging --non-interactive --force` (P15 exception: retry-enabled `identityOutbox`/`deletionRunner`; CI guard prevents silent deletion).

    Expect predeploy build, `npm ci` on `dist/package-lock.json`, functions in `us-central1`, `.env.deepcuts-staging` loaded. Check the LLD 5 conflict 14 options (`gcloud functions describe ping`: `256Mi`, `cpu: 1`, `maxInstanceRequestConcurrency: 80`, `minInstanceCount: 0`, `consumeAppCheckToken: false`, a `minInstances` param, `serviceAccountEmail: fn-runtime@deepcuts-staging.iam.gserviceaccount.com`; decision #6). Write `fn-runtime@`; bare `fn-runtime` rejected silently.
14. `bun run --cwd apps/web build --mode staging && bunx firebase deploy --only hosting --project deepcuts-staging`.

**D. Verify the seams**

15. `APPCHECK_DEBUG_TOKEN=<token> bun scripts/smoke.ts --project deepcuts-staging`: `ping` with App Check token expects `ok: true`, Node 22; tokenless rejects `unauthenticated`/`failed-precondition`.

    Exchange debug token for JWT first (`POST firebaseappcheck.googleapis.com/v1/projects/<p>/apps/<appId>:exchangeDebugToken`; raw rejected); without `APPCHECK_DEBUG_TOKEN`, script mints/registers/deletes its own.

    Runs every `functions/src/store/queries.ts` query with `limit 1` via Firestore REST `runQuery`: `FAILED_PRECONDITION` names query, `PERMISSION_DENIED` names likely role. `lobbyInfo` with/without token; 12-call forged-`X-Forwarded-For` probe LLD 5 §7.2 (12th `RATE_LIMITED`; re-run within hour one `inconclusive`). Only `deploy-staging` posts `{v: CONTRACT_V}` to deployed callable and exercises wrapper gate.
16. Identity probe (`scripts/smoke.ts`): if `SMOKE_IDENTITY_SIGNER` names signer (`fn-runtime`), custom token `{ep: 0}` for fresh `smoke-<uuid>`, IAM `signBlob` sign, sign in via web API key, assert `ep`, disable user, prove fresh sign-in refused (`USER_DISABLED`), delete user in `finally`. Needs `ci-deployer` → `fn-runtime` `serviceAccountTokenCreator` + `SMOKE_IDENTITY_SIGNER_STAGING`; unset logs `identity probe: skipped (SMOKE_IDENTITY_SIGNER unset)`. Irreversibly deletes one Auth user. Header has no `kid`.
17. Removing an export: non-interactive deploy aborts ("deletion cannot proceed in non-interactive mode"), so first `bunx firebase functions:delete <name> --region us-central1 --project deepcuts-staging --force`. Deleting a blocking function leaves its Identity Platform registration; clear it with `PATCH identitytoolkit admin/v2/projects/<p>/config?updateMask=blockingFunctions` + `{"blockingFunctions":{}}`.
18. *(`channel`, `ops-apply`; section 9)* `ALERT_EMAIL=<address> scripts/provision-staging.sh channel` creates `dc-owner` email channel once; `all` without `ALERT_EMAIL` logs skipped. `bun scripts/ops-apply.ts --project deepcuts-staging` creates 20 metrics, `dc main` dashboard, 20 alert policies; second run creates nothing, fails naming missing item. Confirm `ping` logged structured `event`; `dc_api_total` has data.
19. PR: `verify`, `emulator`, `e2e`, `preview` pass, preview loads. Merge: `deploy-staging` repeats steps 12-15 from CI with no keys; step 18 between `--only hosting` and `smoke.ts`.

**Known failure modes**

|Symptom|Cause|Fix|
|---|---|---|
|`Failed to load function definition from source: Cannot find module 'firebase-functions'`|`dist/node_modules` missing|`build.ts` runs `npm install`; check `predeploy`|
|Cloud Build `npm ci` lockfile mismatch|`dist` package/lock drift|Delete `dist`, rebuild|
|`Cannot find module 'bun:...'` / `Bun is not defined`|Shipped code touched Bun|Fix import (P5/P7 lint, `check-bundle`)|
|`iam.serviceAccounts.signBlob` denied|Missing self-grant, or probe lacks `ci-deployer` `serviceAccountTokenCreator` on `fn-runtime`|Step 6 (`provision-staging.sh iam`; V8 asserts probe binding)|
|`The query requires an index`|Order/index building/undeclared query|P16 ordering, `wait-indexes.ts`; smoke checks declared queries|
|Smoke `PERMISSION_DENIED`|Deploy credential lacks `datastore.entities.list`|Grant read role (e.g. `roles/datastore.viewer`) to `ci-deployer`; owner's call; not proven sufficient|
|Callable `unauthenticated` with App Check on|Missing/unregistered debug token or reCAPTCHA domain|Register token; add preview/live hosts|
|`API key not valid` / `Requests to this API ... are blocked`|Web API key restrictions omit service|Update `WEB_KEY_SERVICES`; re-run `provision-staging.sh apikey`|
|`APIKEYS_RESTRICTION_INCOMPATIBLE_WITH_USAGE`|7-day traffic for removed service (usually probing 403)|Check `serviceruntime.googleapis.com/api/request_count`; if probing only, `APIKEY_SKIP_USAGE_CHECK=1 scripts/provision-staging.sh apikey`|
|Functions deploy 403 `secretmanager.secrets.get`|`ci-deployer` lacks secret metadata read|`roles/secretmanager.viewer` on secret (`provision-staging.sh secrets`, V11)|
|Functions deploy 400 `Invalid service account (fn-runtime@)` on `:setIamPolicy`|Secret Manager needs full email|`fn-runtime@{{ params.PROJECT_ID }}.iam.gserviceaccount.com`|
|Secret access denied at cold start|Missing `secretAccessor` or unbound secret|Add role; add `secrets` to function|
|Functions emulator "No functions found"|`dist` unbuilt|`build:functions`|
|Functions deploy errored, no message, no Cloud Build|CLI swallowed endpoint conversion error (`functionFromEndpoint`); known bare `serviceAccount: "fn-runtime"`|`--debug`; no create call after "creating ..." = tell; fix option|
|Cloud Build "missing permission on build service account"|Compute SA lacks build roles after `Editor` removal (V8)|Section 2 build roles|
|Functions deploy "We failed to modify the IAM policy for the project"|Eventarc/PubSub agents lack roles; `ci-deployer` cannot change project IAM|`provision-staging.sh iam` as owner; re-run|
|Creating `identityOutbox`/`deletionRunner`: `Permission 'eventarc.events.receiveEvent' denied`|`fn-runtime` lacks eventarc receiver/Cloud Run invoker|`provision-staging.sh iam` as owner; re-run|
|"Functions successfully deployed but could not set up cleanup policy in location <region>"|Fresh region lacks `gcf-artifacts` cleanup policy|`bunx firebase functions:artifacts:setpolicy --project <p> --location <region>`|
|Callable `unauthenticated` with valid debug token|Needs real App Check JWT (RS256 claims), not debug token|Exchange first (`:exchangeDebugToken`), as `smoke.ts` does|

## Open questions / conflicts

1. **Preview channels share the staging backend.** Resolved (#8): accepted; section 8, the preview bullets.
2. **Generated functions lockfile.** Resolved: accepted for v1, committing one is the fallback; section 4, "Pinning".
3. **Debug App Check token in public preview builds.** Resolved: accepted because staging is disposable; section 7.
4. **Real `beforeEmailSent` invocation.** Open: the emulator loads a blocking export, but Identity Platform invoking it on a real email is unproven (staging deploy and LLD 5 section 8.1 probe).
5. **Preview channel email-link sign-in.** Open: preview hosts as authorized domains are unverified (section 2.1).
6. **Runtime service account and roles.** Resolved (#9): the dedicated `fn-runtime` and its role list; section 2, "IAM", checked by V8.
7. **Reminder sweep schedule.** Resolved: hourly; LLD 6 section 5.2, and the "Sweep missed" alert in section 9 assumes it.
8. **TTL.** Resolved (#15): `firestore.indexes.json` enables it, no `gcloud` fallback; section 2 ("Firestore") and LLD 3 section 2.6.
9. **Dynamic Links.** Resolved: not used, email-link sign-in is the SDK flow; LLD 4 section 3.1.
10. **Wrapper path and name.** Resolved: `defineCallable` in `functions/src/api/callable.ts`; LLD 5 section 4.2 and P12.
11. **Logger field and event set.** Resolved: section 9 is the superset of the LLD 3–6 events.
12. **Runtime options and `beforeEmailSent`.** Resolved (#6, #7): a staging deploy accepts both; section 2 notes and section 11.
13. **Identity Platform cost.** Resolved (#9): free at this scale, no fallback sweep; section 2 notes.
14. **`deletionRunner` name.** Resolved: LLD 3 section 6.4; listed in `functions/exports.json`.

## Interfaces to other LLDs

|LLD|This LLD provides|This LLD expects|
|---|---|---|
|1 Engine|`packages/engine` layout, tsconfig (`lib: ES2023`, `types: []`), isolation lint (P5), `bun test`/fast-check wiring, seeded `FC_SEED` runs (P11)|Pure `decide`/`project` exports from `src/index.ts`; clock only `ctx.now`, randomness only `Rng`; deps only `@dc/contracts` plus allowlisted pure libs|
|2 Projector|Engine package rules; property test harness location/CI gate|`project`/`projectFeed` from `@dc/engine`; no Node/Firebase imports|
| 3 Store & command transaction | Emulator integration harness against Node bundle (P9); `fn-runtime` Firestore role; seven-group TTL; `functions/src/store` lint (ST2); `firestore.rules`/`firestore.indexes.json` deploy path/order (P16); rules harness (P10) | `expiresAt` (`Timestamp`) on `idem`, `outbox`, `notifLog`, `rateLimits`, `deletions`, `joinIdem`, `claims`; `deletionRunner`; rules denial test per new collection; composites in `firestore.indexes.json`. Detail below. |
|4 Identity|Custom-token IAM (self-granted `serviceAccountTokenCreator`), Auth provider setup, `fn-runtime` Auth admin role|Which Auth admin calls it makes (confirm roles); email-link `continueUrl`/authorized domains; `auth.*` logs without secrets; `SEAT_DERIVATION_KEY`, `APP_ORIGIN`, `CODE_WINDOW_MS`, `CODE_LOOKUP_ENABLED`; Identity Platform upgrade (section 2); `identityOutbox` in `exports.json`|
|5 Command API & contracts|`defineCallable` (P12, `functions/src/api/callable.ts`) enforcing region/App Check/service account/error logging; `@dc/contracts` rules; `functions/exports.json` check; smoke call path|Every deployed function via `defineCallable`; params `COMMAND_MIN_INSTANCES`, `TRUSTED_HOPS`; logger fields/metrics of its section 9; cheap `lobbyInfo` (or equivalent) for smoke; contract version policy for web/functions deploy skew|
|6 Notifications & Scheduler|Scheduler API, Secret Manager bindings, `fn-runtime` FCM role, `push.result`/`reminder.sweep.done` metrics/alerts|Declare `onSchedule`/outbox triggers in `exports.json`; emit specified logs (section 9); `housekeeping`, `notifyOutbox`, `reminderSweep` in `exports.json`; `sweep.ts` import lint (P21); state cadence if not hourly|
|7 Web Client|Vite mode/env files, `test:web` script/CI step, `check-web-size.ts`, web devDependencies, Hosting config/headers (`Referrer-Policy`, single `/sw.js`), preview flow, Playwright runner, preview debug token|Initializes App Check before any callable/listener; imports only `@dc/contracts`; config only from `apps/web/.env.<mode>` (`staging`, `production`, `emulator`) plus `VITE_APPCHECK_DEBUG_TOKEN` from build env in preview only; service worker/manifest per no-cache headers|

**3 Store & command transaction**

- This LLD expects:
  - logs `command.done`, `command.rejected`, `txn.retry`, `store.size.warn`, `deletion.stuck`, `roomcode.collision` with `attempts`, `latencyMs`
