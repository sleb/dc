# Deep Cuts: Testing Strategy

What we test, where, and what we leave out. Companion to the [HLD](./high-level-design.md): the HLD says what each component must do, this says which tests prove it. It owns **ownership**: for any claim, one place that proves it.

Elsewhere, and not repeated here: commands and gate levels (README "Gate levels"), runners and emulator setup ([LLD 0](./lld/00-platform-build-deploy.md) section 6), the privacy proof ([LLD 2](./lld/02-view-projector.md) section 11), web tests and the manual screen-reader script ([LLD 7](./lld/07-web-client.md) section 11).

## 1. Goal

A failing test should name one broken promise, and a change should break only the tests that own the promise it changes. Every test costs run time, maintenance and attention, so it has to buy confidence nothing else already provides.

## 2. Tenets

| # | Tenet | In practice |
|---|---|---|
| **TT1** | **One claim, one owner.** | Each promise is asserted in one bucket (section 4). Other tests may pass through the behaviour; they do not assert it again. |
| **TT2** | **The cheapest level that can see the failure.** | Pure function, then component, then emulator, then browser. A browser test is for what only a browser shows: real layout and computed style, service worker, several devices at once, the real client and backend wired together. |
| **TT3** | **Test our decisions, not the platform.** | No tests that a native `<dialog>` traps focus, a utility class sets uppercase or a library validates its input. If platform behaviour has bitten us, assert the symptom (the text does not overflow), not the property. |
| **TT4** | **Assert outcomes, not implementation.** | "Fully in the viewport", "does not overlap", "reachable by keyboard", not class names, hex values or border widths. Contrast is axe's job. |
| **TT5** | **Matrices live low, the browser samples.** | Every player count, viewer and width is enumerated in pure tests. The browser takes the edges that differ in kind (for example the smallest table and the most crowded one). |
| **TT6** | **A second viewport needs a reason.** | A browser test runs in one project unless desktop and phone can fail differently. The reason is visible in the test. |
| **TT7** | **Setup is not the subject.** | Reach the starting state by the cheapest route. Only the test that owns a flow drives that flow through the UI. |
| **TT8** | **Extend before adding.** | A new assertion about a state some test already builds goes in that test. A new expensive setup needs a claim no existing one can carry. |
| **TT9** | **Every check can fail.** | Red before green. A planted negative control is committed only where silence would look like success (scanners, oracles, static guards), at the cheapest level that exercises the guard. |
| **TT10** | **Output nobody reads is not a test.** | Screenshots and attachments are captured only where a named review consumes them. |
| **TT11** | **Time is a budget.** | A change that adds browser time says how much. |
| **TT12** | **Deleting a redundant test is normal work.** | The PR names the owner that still proves the claim. Never delete, skip or weaken a test to get green. |

## 3. Choosing where a test goes

Take the first "yes".

1. Is it a game rule or a state transition? Engine.
2. Is it about who may see a value? Privacy proof.
3. Is it about who may read or write? Rules matrix, or the callable's unit test.
4. Is it arithmetic on positions, sizes, timing or order? A pure web test beside the module.
5. Does only a real browser show it: layout, a service worker, or what a person does across pages or devices? Browser, in the spec that owns the concern. Races and retries are question 6, even when two devices cause them.
6. Does it need a transaction, a trigger, auth or concurrent callers? Emulator integration.
7. Is it what a screen renders, names or does when clicked? Component test.
8. Can only a person judge it? The manual script (LLD 7 section 11.3).

## 4. Testing contracts

Each contract lists **responsibility**, what it **owns**, what it **leaves to others** and its **invariants**. A claim that fits two contracts goes to the one listed as owner; fix the text here if that is unclear.

### 4.1 Game rules

**Responsibility.** The game behaves as `gameplay.md` says.

**Owns.** `packages/engine/test`: transitions, errors, stalls, events, property tests (E1–E18).

**Leaves.** Redaction (4.3). Persistence (4.5).

**Invariants.**
- R1. A rule is proven here with no I/O, clock or DOM.
- R2. Higher levels use a rule to reach a state and never re-enumerate its cases.

### 4.2 Wire contracts

**Responsibility.** Client and server agree on shapes, and a deploy does not break an older client.

**Owns.** `packages/contracts/test`, the compatibility gate (`test:compat`).

**Invariants.**
- W1. Schema acceptance and rejection are tested here only; callers test what they do with a rejection.

### 4.3 Anonymity and redaction

**Responsibility.** No viewer receives, or is shown, what they may not know (HLD V2–V7).

**Owns.**
- Server: `privacy-test` (oracle, non-interference, mutants, golden views) proves what the projector emits. It is not the whole proof: `removeCard` redaction of stored round docs is proven against the real Store (`functions/test-integration/store/remove-card.test.ts`), and write-in, redraw and vote states are so far only modelled ([LLD 2](./lld/02-view-projector.md) section 11).
- Client: the static guard over `apps/web/src/table` and the reveal-order and no-owner-in-the-DOM component tests, since a client can leak only by joining public data.

**Leaves.** The browser does not prove anonymity. It may assert that a view looks as designed (identical face-down backs), as layout (4.7).

**Invariants.**
- N1. A new view field is covered by the oracle before any client reads it.
- N2. No browser test searches the DOM for secrets as its proof of redaction.

### 4.4 Authorization

**Responsibility.** Only the right principal can read, write or command.

**Owns.** `rules-test` (the full principal by collection matrix), `functions/src` unit tests for roles and rate limits, integration tests for seat revocation and rejoin secrets.

**Invariants.**
- Z1. Every collection is in the rules matrix (`scripts/rules-coverage.test.ts`).
- Z2. The browser checks only what a refused user sees, not that the refusal happens.

### 4.5 Backend behaviour

**Responsibility.** Commands commit once, atomically, and side effects follow.

**Owns.** `functions/src` unit tests; `functions/test-integration` for transactions, idempotency, contention, crashes, outbox, scheduler and the deployed bundle.

**Invariants.**
- K1. Races and retries are proven here, not by timing clicks in a browser. The exception is client retry behaviour, which 4.6 owns.

### 4.6 Screen behaviour and copy

**Responsibility.** For a given view, each screen shows the right content and names, and sends the right command.

**Owns.** `apps/web/src` component and pure tests, driven by the committed view fixtures: states, empty and error cases, copy, roles and accessible names, disabled and pending states, client reducers, drafts and retry schedules.

**Leaves.** Anything that depends on computed style or layout (4.7, 4.8).

**Invariants.**
- U1. A state variant (departed, paused, late joiner, unknown enum) is proven here. The browser does not build a game to show one.
- U2. Browser tests use copy and roles to find things. They do not re-prove the wording.

### 4.7 Screen sizes and layout

**Responsibility.** Things fit, stay reachable and do not cover each other on the screens we support.

**Owns.**
- Geometry: pure tests (`slots.test.ts`, `clearance.test.ts`) for every player count, viewer slot and width.
- Real CSS: browser specs `lobby-layout`, `host-console-layout`, `table-talk-layout`, `table-clearance` (table against header and viewport), `scene-header`, `hand-fold`, `judge-fold`, `writing-layout`, `writing-primer`, `start-screens`, and `table-scene` for the table's own contents.
- Component/static rules: design tokens, component classes, computed-style rules and the exact `:focus-visible` ring (`styles/tokens.test.ts`, `styles/focus.test.ts`, `styles/felt-surface.test.ts`, component tests). Browser specs assert outcomes only: geometry, reachability/focus, semantics and animation counts.

**Invariants.**
- L1. The reference sizes are phone portrait 390x844, phone landscape 844x390 and desktop 1280x720. A narrower floor (320 px) is used only where text wraps under pressure.
- L2. Assertions are geometric: in viewport, no sideways scroll, no overlap, minimum gap, minimum target.
- L3. A size is checked only where the layout differs at that size.
- L4. One spec owns each screen's layout.

### 4.8 Accessibility

**Responsibility.** Every screen is usable without sight of it, without a pointer and without motion.

**Owns.**

| Concern | Owner |
|---|---|
| Automated scan and contrast, light and dark, non-table screens, both projects | `a11y` |
| The same for table scenes and layers, both projects, plus target sizes and visible focus indicators on them; ten-seat sample pixel-only | `table-a11y` |
| A whole round by keyboard | `keyboard` |
| Roles, names, live regions, focus moves | component tests |
| Exact focus-ring CSS, target classes and pause-dim values | `styles/focus.test.ts`, `styles/tokens.test.ts`, component tests |
| What is actually heard, zoom, touch exploration | manual script |

**Leaves.** Reduced-motion animation behaviour (4.9).

**Invariants.**
- AX1. A screen state is scanned once, by `a11y` or `table-a11y`. A feature spec adds a scan only for an explicit allowlisted state a walk cannot reach (an open talk picker/bubble, the transient felt result frame, FINISHED Over, the synthetic avatar-shape gallery), enforced by `scripts/e2e-a11y.test.ts` with exact call-site match/count. An allowlisted feature scan stays in the feature spec that reaches the state, even when that spec is a journey (4.10); keeping it does not make layout, styling or copy a journey claim.
- AX2. A new screen or scene joins one of the two walks in the same PR.

### 4.9 Motion

**Responsibility.** The right things move, once, and not at all under reduced motion.

**Owns.** Pure tests for what is planned and in what order (`plan`, `queue`, `stage`); browser `motion` for animations really running and really absent; `scenes` for the pause, leaver and finish treatments.

**Invariants.**
- M1. Which transition plays for which view change is proven pure. The browser proves a sample runs.
- M2. Reduced motion is asserted as "nothing moved", once per kind of movement.

### 4.10 Journeys

**Responsibility.** The wired product works end to end for the things people do.

**Owns.** `smoke`, `join`, `return`, `membership`, `draft`, `full-game`, `host-console`, `table-talk`.

**Invariants.**
- J1. A journey asserts that each step arrives and that state reaches the other devices. It does not assert layout, geometry, styling, screenshots or axe except the AX1 allowlisted feature scans (4.8); layout lives in the 4.7 layout specs. Journey copy and roles are state locators/values (for example the chosen emote or a chip state), while wording and structure are owned by the 4.6 component tests. Layout/browser APIs are enforced by `scripts/e2e-journeys.test.ts`, AX1 scans by `scripts/e2e-a11y.test.ts`, and copy/structure by the 4.6 component tests.
- J2. One journey plays to the end of a game. Others start as late as they can.
- J3. A new feature extends an existing journey unless it adds a new way through the product.
- J4. Setup is not the subject (TT7): only `join` drives UI join and only `draft`, `offline`, `keyboard` drive UI writing/typing/Finish; specs that seed additional seats or a post-lobby phase use the emulator seeding helper `e2e/support/seed.ts` (host sign-in/create UI, real guest `joinGame` links, emulator-only `storeHarness` `run`/`load`), while host-only lobby/home setups keep the host sign-in/create UI. `scripts/e2e-seeding.test.ts` enforces the strict join/write UI owners and that no join/write UI controls run outside them, with exact owner allowlists and planted controls.

### 4.11 Offline and updates

**Responsibility.** The installed app survives a bad network and a new release.

**Owns.** `offline` (service worker, reconnect, a server read racing a write is silent, two tabs), `update-banner`; component tests for retry and recovery logic.

**Invariants.**
- O1. Worker behaviour is proven in a real browser. Everything decided in app code is proven as in 4.6.

### 4.12 Build, hosting and repo policy

**Responsibility.** What ships is what we meant to ship, and the rules of the repo hold.

**Owns.** `lint-test`, `scripts/*.test.ts`, `functions/scripts`, `hosting-test`, the post-deploy smoke script.

**Invariants.**
- B1. A policy that can be checked by reading files is a unit test, not a CI-only step.
- B2. Setup ownership is checked by reading files: `scripts/e2e-seeding.test.ts` enforces the strict UI-flow owners and the helper-only setup rule (4.10 J4).
- B3. Output ownership is checked by reading files: `scripts/e2e-output.test.ts` fails any `screenshot`, `attach` or `toHaveScreenshot` call in e2e sources (TT10; stop capturing screenshots, #279).

## 5. Browser budget

Agreed: the slowest CI e2e shard (the `bun run test:e2e` step wall time) finishes within **8 minutes**. CI shards are grouped by recorded per-spec duration (3 shards, `e2e/shards.json` with its CI provenance), and `scripts/e2e-shards.test.ts` fails the static plan if a spec is unassigned, duplicated or stale. A shard over 480 s emits a CI `::warning::` and does not fail the job; the command's own exit code is preserved. When a change would break the budget, move or remove a test before adding a shard.

## 6. Where the suite does not yet meet this

None.
