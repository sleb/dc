# Deep Cuts: LLD 6, Notifications & Scheduler (FCM, reminder sweep)

Status: Built: the reminder fields and `markReminded`, outbox rows, the reminder query, `clearSeatPush` and the cascade's push stage (sections 2.4, 5). Designed only: registration, fan-out, delivery, the sweep, preferences, logs, metrics emission and their tests (sections 2–7, 10, 11) (M7).

Companion to [gameplay.md](../gameplay.md), [high-level-design.md](../high-level-design.md) (HLD), [tech-stack.md](../tech-stack.md), [LLD 0](./00-platform-build-deploy.md), [LLD 1](./01-game-engine.md), [LLD 2](./02-view-projector.md), [LLD 3](./03-game-store.md), [LLD 4](./04-identity-sessions.md), [LLD 5](./05-command-api-contracts.md). LLD 0–5 names unchanged; conflicts at end. HLD N1–N5/T1–T3 kept (N1/N3/N4/T1 amended §9); new **NT1+**. Code in `functions/src/notify/` (Admin SDK, Node 22), imports only `@dc/engine` types and `@dc/contracts`.

Sections marked **Not built (M7)** are design only. The one module in `functions/src/notify/` is `subs.ts` (`clearSeatPush`).

## 1. Decisions at a glance

**Not built (M7).** Except the Engine's `markReminded`, the outbox row and the reminder query.

| Question (origin) | Resolution | Rationale |
|---|---|---|
| `pushSubs` (LLD 5 c13) | `pushSubs/{uid}_{gameId}`, `devices` map ≤5 | cascade/rules 13; 1 doc/recipient |
| Multi-seat token | ≤1 seat/game; B removes A; cross-game normal | last registrant |
| Reminder row vs direct (LLD 3 c5) | **outbox row**; sweep calls `markReminded` | atomic; inherits delivery |
| `markReminded` vs T1 (LLD 1 oq2, LLD 3 c3) | accepted; T1 §9 | serialized |
| Sweep index (tech-stack 6, LLD 3 c2) | none; single-field `reminderDueAt` | only unpaused wait |
| `JudgeChanged` (LLD 1 oq5) | merged/version §3.3; new always, old only owing | new obligation |
| Principle (U1) | push on **becoming** waited-on + daily reminder: WRITING unfinished, SUBMITTING non-judge unsubmitted, JUDGING judge | no polling |
| Pause/unpause/join/removal/end | pause silent; **unpause notifies waited-on**; late joiner no push, `writing` in `waitingOn`+reminders; removal silent; **host `GameEnded` all seated**, even paused | no polling |
| Outbox delivery/order/retention (LLD 3 §8) | at-least-once, unordered; claim; stale/superseded skipped; hourly redrive | §4 |
| Dedupe key (LLD 3) | `games/{g}/notifLog/{rowId}_{uid}`, txn-created pre-send | N1 |
| TTL (LLD 3 c6) | `notifLog` 30 d `expiresAt`; no new collection | >14-day outbox |
| Payload | data-only, server copy; webpush `TTL`/`Urgency`/`Topic` | always show (iOS) |
| Quiet hours | none v1 | no time zone |
| Mute/opt-out | none server-side; device list | no mute |
| Languages | English only | English |
| Email | none (N5); seam §8 | |

Module layout:

```
functions/src/notify/
  copy.ts          COPY table, NotifKind                      (section 3.5)
  plan.ts          planVersion, planReminder (pure)           (section 3.3)
  message.ts       buildMessage, topicFor (pure)              (section 3.4)
  sender.ts        PushSender port, FcmSender, FakeSender     (section 4.5)
  subs.ts          registerSub, unregisterSub, pruneToken, clearSeatPush   (section 2)
  deliver.ts       claim, send, finalize                      (section 4)
  handler.ts       notifyOutbox trigger, handleNotifyRow      (section 3.1)
  sweep.ts         reminderSweep                              (section 5)
  housekeeping.ts  outbox and deletion redrive                (section 4.6)
```

## 2. Push architecture and device model

**Not built (M7).** Except `clearSeatPush` on reissue and the `push` stage of the `deleteGame` cascade (2.4).

### 2.1 Contract with the client (detail in LLD 7)

| Item | Contract |
|---|---|
| Transport | FCM web push via Firebase JS SDK `getToken` + single `/sw.js` (LLD 7: vite-plugin-pwa `injectManifest`, no-cache LLD 0 §4), also raw FCM; no `/firebase-messaging-sw.js`; registration passed as `serviceWorkerRegistration` |
| VAPID | one pair/Firebase project (console, Cloud Messaging); private in Firebase; public `VITE_FCM_VAPID_KEY` in `apps/web/env/*.env` (LLD 0 §7), distinct staging/prod; rotation orphans tokens (re-register §2.3, old pruned first send) |
| Permission | user gesture only; `getToken` only if `Notification.permission==="granted"` |
| Registration | `registerPush({v, gameId, fcmToken, deviceId})` (LLD 5 3.1); `deviceId` random 128-bit (22 base64url) once/install in IndexedDB |
| Handling | `showNotification` for **every** push, all platforms (iOS revokes after repeated silent pushes); may close if visible same-game window, never skip |
| Click | focuses window or opens `new URL(data.url, self.location.origin)`; `data.url=/g/{gameId}` (no secret; session in app storage, LLD 4) |
| Replace | `showNotification(title, {body, tag: data.tag, renotify: true, data})`: replaces, still alerts |
| Unknown version | `data.v!=="1"`: fallback ("Something happened in your game"), opens `/` |

Server never sends `notification`, only `data` (§3.4).

### 2.2 Data shape

```ts
// pushSubs/{uid}_{gameId}   server-only (LLD 3 rows 13); uid = seat uid, or hostId for the host's seat
interface PushSubDoc {
  uid: Uid; gameId: GameId; playerId: PlayerId;           // gameId, uid required by LLD 3's cascade
  devices: Record<string /* deviceId */, PushDevice>;     // 1..5 entries; an empty doc is deleted
  lastNotifiedVersion: number;                            // highest outbox version a send was claimed for (NT4)
  lastReminderAt: number | null;                          // last reminder claim (NT9)
  updatedAt: number;
}
interface PushDevice { token: string; createdAt: number; lastSeenAt: number }
```

- `deviceId` `^[A-Za-z0-9_-]{8,40}$`; `fcmToken` `^[A-Za-z0-9_:\-]{50,4096}$`. **Source here; LLD 5 zod copies** (`fcmToken` required, `deviceId` optional, same on `unregisterPush.fcmToken`), `NOT_AUTHORIZED` unseated; omitted `deviceId`=`t_`+20 chars `base64url(sha256(token))`.
- **Per seat per game**: one doc/token per game, prunes on own send failure; cap 5/seat, sixth evicts oldest `lastSeenAt`.

### 2.3 `registerPush` / `unregisterPush`

Callables wrapped by LLD 5 `defineCallable` (principals seat/host; bucket `push_uid`, 20/h); wrapper authenticates + `assertSeatLive` (LLD 4 ID3); this LLD owns body.

```ts
export async function registerSub(db: Firestore, now: number, p: { uid: Uid; gameId: GameId; token: string; deviceId: string }) {
  await db.runTransaction(async (tx) => {
    const gSnap = await tx.get(db.doc(`games/${p.gameId}`).select("players", "store.deleting"));       // one read; ids and statuses only
    if (!gSnap.exists || gSnap.get("store.deleting")) throw reject("NOT_FOUND");
    const players = gSnap.get("players") as Pick<Player, "id" | "uid" | "status">[];
    const me = players.find((x) => x.uid === p.uid && SEATED.has(x.status));
    if (!me) throw reject("NOT_AUTHORIZED");                               // spectators, left or removed players, a host who left their seat
    const refs = players.filter((x) => SEATED.has(x.status)).map((x) => db.doc(`pushSubs/${x.uid}_${p.gameId}`));
    const snaps = await tx.getAll(...refs);                                // at most 10 reads; the token-dedupe scan
    for (const s of snaps) {
      if (!s.exists || s.id === `${p.uid}_${p.gameId}`) continue;
      const devs = s.get("devices") as Record<string, PushDevice>;
      const keep = Object.fromEntries(Object.entries(devs).filter(([, d]) => d.token !== p.token));
      if (Object.keys(keep).length !== Object.keys(devs).length)
        Object.keys(keep).length ? tx.update(s.ref, { devices: keep, updatedAt: now }) : tx.delete(s.ref);
    }
    const mine = snaps.find((s) => s.id === `${p.uid}_${p.gameId}`);
    const devices = { ...((mine?.get("devices") as Record<string, PushDevice>) ?? {}) };
    devices[p.deviceId] = { token: p.token, createdAt: devices[p.deviceId]?.createdAt ?? now, lastSeenAt: now };
    for (const [id] of Object.entries(devices).sort((a, b) => a[1].lastSeenAt - b[1].lastSeenAt).slice(0, Math.max(0, Object.keys(devices).length - 5))) delete devices[id];
    tx.set(db.doc(`pushSubs/${p.uid}_${p.gameId}`), { uid: p.uid, gameId: p.gameId, playerId: me.id, devices,
      lastNotifiedVersion: mine?.get("lastNotifiedVersion") ?? 0, lastReminderAt: mine?.get("lastReminderAt") ?? null, updatedAt: now });
  });
}
```

- Same `deviceId`+new token overwrites (**rotation**); re-register on token change and ≥7 days on open (`lastSeenAt`; no age pruning).
- `unregisterPush({gameId,fcmToken})` removes matching device (no-op absent), deletes empty doc, always `{ok:true}`; called on disable and **before** "Leave this device" signs out (LLD 4 §6).
- No FCM/dry-run at registration: junk prunes after one failed send (§4.4).
- Reissue: LLD 4 `reissueRejoinLink` calls `clearSeatPush(db,gameId,uid)` post-commit (C-IDHANDOFF); exported `subs.ts`.

### 2.4 Cleanup hand-offs

| Trigger | Action | Owner |
|---|---|---|
| `PlayerLeft`/`PlayerRemoved` identity row | delete `pushSubs/{seatUid(gameId, playerId)}_{gameId}`; host seat doc (`hostId`, not row-derivable) inert | `notifyOutbox` handles `topic:"identity"` delete, records `notifDoneAt`, never `processedAt` (LLD 4 `handleIdentityRow`, C-IDHANDOFF) |
| `deleteGame` | stage `push` deletes `pushSubs where gameId==`; `history` deletes `notifLog` (LLD 3 6.4) | LLD 3; in-flight fan-out finds no devices; stray `notifLog` ids only, 30-day TTL |
| Dead token on send | remove that device (§4.4) | this LLD |
| Reissue | `clearSeatPush` | LLD 4 calls this LLD |

## 3. Fan-out

**Not built (M7).**

### 3.1 Trigger and flow

```ts
export const notifyOutbox = onDocumentCreated(
  { document: "games/{gameId}/outbox/{rowId}", retry: true, timeoutSeconds: 60, memory: "256MiB", maxInstances: 20, serviceAccount: FN_RUNTIME },
  (ev) => handleNotifyRow(deps, ev.params.gameId, ev.params.rowId));
```

```mermaid
sequenceDiagram
    participant S as Store (command txn)
    participant O as outbox row
    participant N as notifyOutbox
    participant D as Firestore (pushSubs, notifLog)
    participant F as FCM
    participant SW as Service worker
    S->>O: create rows v12_0.. in the command commit (S2)
    O-->>N: onDocumentCreated (at-least-once, unordered)
    N->>O: read fresh row, notifAttempts++
    N->>O: query rows of the same version
    N->>N: planVersion(rows) -> recipients and kinds
    loop each recipient (parallel, isolated)
        N->>D: txn: read pushSubs and notifLog; create notifLog(pending); lastNotifiedVersion
        N->>F: sendEach(one data message per device)
        F-->>N: per-device result
        N->>D: finalize notifLog; prune dead tokens
    end
    N->>O: processedAt = now, notifDoneAt = now (or throw to retry)
    F-->>SW: push (data-only)
    SW->>SW: showNotification(tag g-{gameId})
```

`handleNotifyRow` shared by trigger+redrive: `notify` ignores `processedAt!=null`, sole `processedAt` writer; `identity` cleanup (§2.4), sets `notifDoneAt` only. Rows >`MAX_AGE_MS` (24 h; reminders 6 h) marked processed, `notifSkipped:true` (`stale`), no send (NT6). Fields: `id`/`notifAttempts`/`poisonedAt`/`notifSkipped`/`notifDoneAt`.

### 3.2 Event to recipient map

Source: LLD 1 §11.1, LLD 3 `NOTIFY_EVENTS` (`RoundOpened`, `SubmissionsClosed`, `WinnerPicked`, `GameFinished`, `GameEnded`, `JudgeChanged`, `WritingStarted`, `PausedChanged`). Commit inputs (C-OUTBOX): `roster` (seated+status), `judgeId`, `paused`, `round?:{number,phase}` (absent WRITING), `waitingOn:PlayerId[]`; `planVersion` no read; only `Reminder` reads live (§5.3). `paused:true` emits nothing (NT2) except `GameEnded`.

| Event (row) | Recipients | Kind | Decision |
|---|---|---|---|
| `WritingStarted` | roster `writing` (`ready` owes none) | `write` | U1 |
| `RoundOpened` | `event.expected` `active` | `turn` | HLD |
| `SubmissionsClosed` | `event.judgeId` if `active` | `judge` | HLD |
| `WinnerPicked` | all seated (`active`/`ready`/`writing`), incl. writing late joiners | `result` | HLD/K-D |
| `GameFinished` | all seated | `game_over` | HLD/K-D |
| `GameEnded` (host) | all seated (not departed), also `paused:true` | `game_ended` | K-D |
| `JudgeChanged` new `to` | `to` if `active` and `row.judgeId==to` | `judge_now` if `round.phase=="JUDGING"` else `judge_assigned` | U1; none else except old judge |
| `JudgeChanged` old `from` | only `reason=="passed"`, `round.phase=="SUBMITTING"`, `from` in `row.waitingOn` | `owe_card` | newly waited-on; `left`/`removed` never; `resumed` (`from:null`, LLD 1 §8.3) only `to` |
| `PausedChanged{false}` | `row.waitingOn` roster `active`/`writing` | `resumed` | U1 |
| `PausedChanged{true}` | none | | silent |
| `Reminder` | `event.waitingOn` roster `active`/`writing` ∩ live `waitingOn`; live `episode==event.episode`, `episodeGen` same | `reminder_write` (`writing`), `reminder_play` (non-judge), `reminder_judge` (judge) | HLD amended/U1 |
| `RoundVoided` | none | | then `RoundOpened` |
| `PlayerJoined`, `PlayerFinishedWriting`, `PlayerActivated`, `HandRedrawn`, `SubmissionConfirmed`, `VoteCast`, `SettingsUpdated`, `CardRemoved`, `PlayStarted` | none | | not in `NOTIFY_EVENTS`; late joiner in app; `writing` joins `waitingOn` without changing episode/others' `waitingSince` (LLD 1 4.2); PLAYING late joiner activates next `RoundOpened`; paused-recovery sits out |
| `PlayerLeft`, `PlayerRemoved`, `GameCreated`, `GameDeleted` | none (removals cleanup §2.4) | | nobody newly waits |

Transitions: writing start, round open, close, judge change (both), resume; spectators/unseated hosts never `pushSubs`/pushes (NT3).

### 3.3 One push per recipient per version (`planVersion`)

One command may emit several rows (`WinnerPicked`+`RoundOpened`; `JudgeChanged`+`RoundOpened` in void; `PlayerActivated` between). One push per recipient per commit (`tag` would erase result). Plan once per **version**; each row delivers only won plans.

```ts
export type NotifKind = "write" | "turn" | "turn_after_result" | "judge" | "judge_now" | "judge_assigned" | "owe_card" | "resumed" | "result" | "game_over"
                      | "game_ended" | "reminder_write" | "reminder_play" | "reminder_judge";
export interface Plan { uid: Uid; playerId: PlayerId; kind: NotifKind; round: number | null; rowId: string }   // rowId = the winning row; dedupe key is `${rowId}_${uid}`
export interface Live { episode: string | null; episodeGen: number; waitingOn: PlayerId[] }   // masked read, Reminder rows only (5.3)
type By = Partial<Record<"write"|"turn"|"result"|"judge"|"judge_now"|"judge_assigned"|"owe_card"|"resumed"|"game_over"|"game_ended", string>>;

export function planVersion(rows: OutboxRow[] /* same gameId and version, topic notify, no Reminder; no live read */): Plan[] {
  const cands = new Map<Uid, { pid: PlayerId; round: number | null; by: By }>();
  const add = (r: OutboxRow, pid: PlayerId, k: keyof By, round: number | null) => {
    const m = r.roster.find((x) => x.playerId === pid);
    if (!m || (r.paused && k !== "game_ended")) return;                   // departed or paused: no recipient (NT2); a host may end a paused game
    const c = cands.get(m.uid) ?? { pid, round, by: {} }; c.by[k] ??= r.id; cands.set(m.uid, c);
  };
  for (const r of rows) {
    const e = r.event, active = r.roster.filter((x) => x.status === "active");
    switch (e.t) {
      case "WritingStarted":    r.roster.filter((x) => x.status === "writing").forEach((x) => add(r, x.playerId, "write", null)); break;
      case "PausedChanged":     if (!e.paused) r.waitingOn.filter((p) => r.roster.some((x) => x.playerId === p && (x.status === "active" || x.status === "writing"))).forEach((p) => add(r, p, "resumed", r.round?.number ?? null)); break;
      case "RoundOpened":       e.expected.filter((p) => active.some((a) => a.playerId === p)).forEach((p) => add(r, p, "turn", e.round)); break;
      case "SubmissionsClosed": if (active.some((a) => a.playerId === e.judgeId)) add(r, e.judgeId, "judge", e.round); break;
      case "WinnerPicked":      r.roster.forEach((x) => add(r, x.playerId, "result", e.round)); break;   // all seated, incl. late joiners still writing (K-D)
      case "GameFinished":      r.roster.forEach((x) => add(r, x.playerId, "game_over", null)); break;
      case "GameEnded":         r.roster.forEach((x) => add(r, x.playerId, "game_ended", null)); break;  // roster = seated players only (K-D)
      case "JudgeChanged":                                                 // all inputs are on the row: no live read
        if (r.judgeId === e.to && r.round?.number === e.round) add(r, e.to, r.round.phase === "JUDGING" ? "judge_now" : "judge_assigned", e.round);
        if (e.reason === "passed" && r.round?.number === e.round && r.round.phase === "SUBMITTING" && r.waitingOn.includes(e.from)) add(r, e.from, "owe_card", e.round);
        break;
    }
  }
  return [...cands].map(([uid, c]) => {
    const b = c.by;                                                        // precedence, highest first
    const [kind, rowId] = b.game_ended ? ["game_ended", b.game_ended] : b.game_over ? ["game_over", b.game_over] : b.turn && b.result ? ["turn_after_result", b.turn]
      : b.judge ? ["judge", b.judge] : b.judge_now ? ["judge_now", b.judge_now] : b.judge_assigned ? ["judge_assigned", b.judge_assigned]
      : b.turn ? ["turn", b.turn] : b.write ? ["write", b.write] : b.owe_card ? ["owe_card", b.owe_card] : b.resumed ? ["resumed", b.resumed] : ["result", b.result!];
    return { uid, playerId: c.pid, kind: kind as NotifKind, round: c.round, rowId };
  });
}
```

`planReminder(row, live)` handles `Reminder` (§5.3). Handler loads siblings via `outbox.where("version", "==", v)` (≤6 docs; automatic index) and `live` only for `Reminder`.

### 3.4 Payload

```ts
export interface PushMessage { token: string; data: Record<string, string>; webpush: { headers: { TTL: string; Urgency: "high" | "normal"; Topic: string } } }

export function buildMessage(p: Plan, gameId: GameId, token: string): PushMessage {
  const c = COPY[p.kind];
  return {
    token,
    data: { v: "1", kind: p.kind, gameId, ...(p.round ? { round: String(p.round) } : {}),
            title: c.title, body: c.body, tag: `g-${gameId}`, url: `/g/${gameId}` },
    webpush: { headers: { TTL: String(c.ttlSec), Urgency: c.urgency, Topic: topicFor(gameId) } },
  };
}
export const topicFor = (gameId: GameId) => base64url(sha256(`dc-topic:${gameId}`)).slice(0, 22);   // Web Push Topic: at most 32 URL-safe chars
```

| Property | Value | Rationale |
|---|---|---|
| Type | **Data-only** (`data`, no `notification`) | one worker path; click/`renotify` ours; server copy survives cache |
| Allowed `data` keys | exactly `v, kind, gameId, round?, title, body, tag, url` (NT1) | closed set |
| Replacement | `tag=g-{gameId}` (visible), `Topic` (undelivered) | latest per game offline |
| `TTL` | write/turn/judge/resumed/result/game over/game ended: 72 h; reminders: 12 h | weekend turn; stale reminder noise |
| `Urgency` | `high`: `turn`, `turn_after_result`, `judge`, `judge_now`, `judge_assigned`, `owe_card`, `resumed`; `normal`: rest | Android Doze wake |
| Deep link | relative `/g/{gameId}`, no fragment | no rejoin secret (LLD 4 ID4) |

Never in payload/log/`notifLog`: card text/ids, names, other `playerId`, uids, `roomCode`, tokens, winner/judge, scores. Outbox rows (C-EV, NT13): roster ids, phase, round, `waitingOn` ids only; **no `seed`, `actorPlayerId`, `commandType` or card id**; minting events (`PlayerFinishedWriting`, write-ins) never reach outbox.

### 3.5 Copy (English only)

Generic, no names (lock-screen, profanity-off, N2); keyed by `kind` in `copy.ts`; locale needs `lang` on `PushDevice` + table.

| `kind` | Title | Body |
|---|---|---|
| `write` | Time to write | The game has started. Write your cards. |
| `turn` | Your turn | A new green card is up. Pick a red card to play. |
| `turn_after_result` | Your turn | The last round has a winner and a new green card is up. Pick a card to play. |
| `judge` | Time to judge | All the cards are in. Pick your favorite. |
| `judge_now` | Time to judge | Judging was passed to you and all the cards are in. |
| `judge_assigned` | You're judging | Judging was passed to you. The cards are still coming in. |
| `owe_card` | Your turn | Judging moved on, so this round is waiting for your card. |
| `resumed` | Game resumed | The game is going again and it's waiting on you. |
| `result` | Round result | The round has a winner. Open the game to see who played what. |
| `game_over` | Game over | The game has a winner. Open it to see the final result. |
| `game_ended` | Game ended | The host ended the game. |
| `reminder_write` | Reminder | The game is waiting for you to finish writing your cards. |
| `reminder_play` | Reminder | A round is still waiting for your card. |
| `reminder_judge` | Reminder | Your friends are waiting for you to pick a winner. |

No names in copy.

## 4. Delivery, dedupe, retry, pruning

**Not built (M7).**

### 4.1 Dedupe record (N1)

```ts
// games/{gameId}/notifLog/{rowId}_{uid}   server-only, TTL 30 days (`expiresAt`, LLD 3 2.6); ids only
interface NotifLogDoc {
  gameId: GameId; rowId: string; uid: Uid; playerId: PlayerId; kind: NotifKind;
  status: "pending" | "retry" | "done";
  devices: Record<string /* deviceId */, "ok" | "dead" | "retry" | "lost">;
  attempts: number; claimedAt: number; updatedAt: number; expiresAt: Timestamp;
}
```

Tech-stack `eventId` = outbox `rowId` (`v{version}_{i}`, stable across commits, LLD 3 §8); doc id `{eventId}_{uid}` (tech-stack §6).

### 4.2 Claim before send

One transaction per recipient before any FCM call:

```ts
type Claim = { send: Record<string, string /* deviceId -> token */>; log: NotifLogDoc } | { skip: "no_devices" | "superseded" | "min_gap" | "dedupe_done" | "dedupe_inflight" };

async function claim(db: Firestore, now: number, row: OutboxRow, p: Plan): Promise<Claim> {
  return db.runTransaction(async (tx) => {
    const subRef = db.doc(`pushSubs/${p.uid}_${row.gameId}`), logRef = db.doc(`games/${row.gameId}/notifLog/${p.rowId}_${p.uid}`);
    const [sub, log] = await Promise.all([tx.get(subRef), tx.get(logRef)]);
    const devs = (sub.get("devices") ?? {}) as Record<string, PushDevice>;
    if (Object.keys(devs).length === 0) return { skip: "no_devices" };
    const superseded = (sub.get("lastNotifiedVersion") ?? 0) > row.version;   // a newer notice already went out (NT4)
    if (log.exists) {                                                      // duplicate or retried trigger
      const l = log.data() as NotifLogDoc;
      if (l.status === "done") return { skip: "dedupe_done" };
      if (l.status === "pending" && now - l.claimedAt < STALE_CLAIM_MS) return { skip: "dedupe_inflight" };   // another invocation is sending; NOT done (4.3)
      if (superseded) { tx.update(logRef, { status: "done", updatedAt: now }); return { skip: "superseded" }; }   // retries are superseded too
      const todo = Object.entries(devs).filter(([id]) => l.devices[id] !== "ok" && l.devices[id] !== "dead");
      tx.update(logRef, { status: "pending", claimedAt: now, attempts: l.attempts + 1 });
      return { send: Object.fromEntries(todo.map(([id, d]) => [id, d.token])), log: l };
    }
    if (superseded) return { skip: "superseded" };
    const reminder = p.kind.startsWith("reminder");                       // gap from the previous reminder claim of this (player, game), at delivery time
    if (reminder && sub.get("lastReminderAt") !== null && now - sub.get("lastReminderAt") < REMINDER_MIN_GAP_MS) return { skip: "min_gap" };
    const doc: NotifLogDoc = { gameId: row.gameId, rowId: p.rowId, uid: p.uid, playerId: p.playerId, kind: p.kind, status: "pending", devices: {},
                               attempts: 1, claimedAt: now, updatedAt: now, expiresAt: ttl(now, 30) };
    tx.create(logRef, doc);
    tx.update(subRef, { lastNotifiedVersion: Math.max(row.version, sub.get("lastNotifiedVersion") ?? 0), ...(reminder ? { lastReminderAt: now } : {}), updatedAt: now });
    return { send: Object.fromEntries(Object.entries(devs).map(([id, d]) => [id, d.token])), log: doc };
  });
}
```

- Creation before send: death leaves `pending`; after `STALE_CLAIM_MS` (120 s) resend non-`ok`/`dead`; duplicate collapses `tag`/`Topic`. N1 ≤1 **visible**/(row,recipient) §9.
- `dedupe_inflight` (other invocation holds claim; only winning row delivers §3.3) never marks processed; stale `pending` taken over; redrive covers death.
- Superseded retry/stale (NT4)→`done`, no send. No devices→no log/write.
- Reminder gap: `REMINDER_MIN_GAP_MS=24 h` vs `lastReminderAt` at delivery; delayed can't land <24 h (N3); next follows Engine (~25 h).

### 4.3 Send, retry and partial failures

```ts
export async function deliver(d: Deps, row: OutboxRow, p: Plan): Promise<"done" | "retry" | "inflight"> {
  const c = await claim(d.db, d.clock(), row, p);
  if ("skip" in c) { log.info({ event: "notify.dedupe", reason: c.skip, gameId: row.gameId, kind: p.kind }); return c.skip === "dedupe_inflight" ? "inflight" : "done"; }
  const badArg: string[] = [];
  let pending = c.send; const result: NotifLogDoc["devices"] = { ...c.log.devices };
  for (let attempt = 0; attempt <= BACKOFF_MS.length && Object.keys(pending).length; attempt++) {    // BACKOFF_MS = [1000, 4000]; jittered
    if (attempt) await d.sleep(BACKOFF_MS[attempt - 1]! * (0.75 + Math.random() * 0.5));
    const ids = Object.keys(pending);
    const res = await d.sender.sendEach(ids.map((id) => buildMessage(p, row.gameId, pending[id]!)));
    const next: Record<string, string> = {};
    res.forEach((r, i) => {
      const id = ids[i]!;
      if (r.ok) { result[id] = "ok"; log.info({ event: "push.result", result: "sent", kind: p.kind }); }
      else if (r.code === "not-registered" || r.code === "invalid-token") { result[id] = "dead"; }
      else if (r.code === "invalid-argument") { result[id] = "lost"; badArg.push(id); }           // never pruned; counted and alerted (4.4)
      else if (r.code === "transient" || r.code === "quota") { result[id] = "retry"; next[id] = pending[id]!; }
      else { result[id] = "lost"; log.error({ event: "push.result", result: "failed", code: r.code }); }   // auth/unknown: operator problem, not retryable per device
    });
    pending = next;
  }
  reportInvalidArgument(row, p, badArg, Object.keys(c.send).length);       // 4.4: logs only, prunes nothing
  await pruneDead(d, row.gameId, p.uid, result, c.send);                   // only `dead` devices
  const retry = Object.values(result).includes("retry");
  await d.db.doc(`games/${row.gameId}/notifLog/${p.rowId}_${p.uid}`).update({ devices: result, status: retry ? "retry" : "done", updatedAt: d.clock() });
  return retry ? "retry" : "done";
}
```

- Devices independent (`ok`/`dead`/`retry`); resend only `retry`, never `ok` (NT5).
- `Promise.allSettled` isolates recipients (N4); `retry`/infra rejection throws after settle; platform backoff (10 s–10 min), finished skipped.
- `processedAt` (+`notifDoneAt`) only when all `done`; some `inflight`, none `retry`→no throw/mark; claim holder or redrive marks.

### 4.4 Dead tokens and `invalid-argument`

| FCM/Admin code | Class | Action |
|---|---|---|
| `messaging/registration-token-not-registered`, `messaging/invalid-registration-token` | `not-registered`, `invalid-token` | `dead`; remove in txn if stored token matches (rotation safe); delete empty doc; log `push.result pruned` |
| `messaging/invalid-argument` | bad token **or** payload | **Never pruned**, even only device; `lost` (not resent), stays registered. `reportInvalidArgument` logs `push.result result=invalid_argument`/device (metric `dc_push_invalid_argument_total`, alert §7.3); if **all** tokens (≥2) return it, log `notify.payload_invalid` error. Dead token prunes later on not-registered |
| `messaging/internal-error`, `server-unavailable`, `unavailable`, `message-rate-exceeded`, `device-message-rate-exceeded`, quota | `transient`, `quota` | In-process backoff, platform retry |
| `messaging/third-party-auth-error`, `messaging/sender-id-mismatch`, else | `auth`, `unknown` | `lost` (no retry); logged; failed-share alert catches systemic cause |

`sender-id-mismatch`=another project's token (e.g. staging in prod): pruned as `invalid-token` on single token, systemic if all. Only this + not-registered/invalid-registration-token prune.

### 4.5 The `PushSender` port

```ts
export type PushErrorCode = "not-registered" | "invalid-token" | "invalid-argument" | "transient" | "quota" | "auth" | "unknown";
export type PushResult = { ok: true } | { ok: false; code: PushErrorCode };
export interface PushSender { sendEach(msgs: PushMessage[]): Promise<PushResult[]> }   // order-preserving; never throws for per-message errors
```

`FcmSender` wraps `getMessaging().sendEach` (HTTP v1, batches ≤500), maps `messaging/*` per table. `FakeSender` only if `FUNCTIONS_EMULATOR==="true"` and `PUSH_SENDER=fake`: appends `testPushLog/{auto}`, reads `testPushScript/{token}` (`{outcomes:PushErrorCode|"ok"[]}`). Emulator-only; prod rules deny.

### 4.6 Poison rows and redrive

- `handleNotifyRow` increments `notifAttempts` transactionally; `>5`: `processedAt=now, poisonedAt=now`, log `notify.poison` (alert §7.3), return success (NT7). `notifAttempts`/`poisonedAt`/`notifSkipped`/`notifDoneAt` optional `OutboxRow` fields (C-OUTBOX).
- `housekeeping` (hourly :37):
  1. **Outbox redrive:** `collectionGroup("outbox").where("processedAt","==",null).where("at","<", now-10min).orderBy("at").limit(200)` (LLD 3 §4 index): `notify`→`handleNotifyRow`; `identity`→LLD 4 `handleIdentityRow` (`processedAt`; C-IDHANDOFF) then cleanup (§2.4). Second query adds `where("topic","==","identity").where("notifDoneAt","==",null)` (LLD 3 creates null): cleanup only, retries after `processedAt`. Stale rows expire.
  2. **Deletion redrive:** `deletions where status=="running" and heartbeatAt<now-15min`→LLD 3 `runDeletion` (stale >1 h logs `deletion.stuck`, resumes).
  3. Optional LLD 4 tombstone sweep: not v1.

## 5. Scheduler

**Not built (M7).** Except `reminderDueAt` maintenance, `markReminded` and `listWaitingOn`, which live in the Engine and Store.

### 5.1 Design and reconciliation with HLD T1

`reminderDueAt` written **only by Engine** in `decide`/`settle` in `Game` (LLD 1 4.2/X8; LLD 3 ST12): `waitingSince+24 h` in wait episode, else `null` (paused/FINISHED/ENDED/LOBBY). Episode also WRITING: `waitingOn`=seated `writing`, `waitingSince`=writing start; `writing` late joiner joins without changing episode/others' `waitingSince`. `episodeGen` increments each start (incl. unpause); rows/sweep compare it. After reminder, Scheduler runs system `markReminded` via `runCommand`, writing new `reminderDueAt`+one `Reminder` row same txn.

| Concern | Who | How |
|---|---|---|
| Reset clock | Engine `settle` | New episode (`episodeGen+1`) on writing start, round open, close, judge change, void, unpause (not submission/finished writer; late joiner joins running) |
| Find due | Store `listWaitingOn` | `reminderDueAt<=now`, keyset pages 100, single-field index; items `episode`/`episodeGen` |
| Advance+intent | Engine `markReminded` via `runCommand`, `idemKey=remind:{episode}:{dueAt}` | CAS txn rechecks `episode`/`episodeGen`/`now>=reminderDueAt` |
| Send | `notifyOutbox` on `Reminder` | same as turn notices |

Scheduler edits no game field; one Engine state change (`version` bump, no event/view write). T1 §9.

### 5.2 Cadence and function

```ts
export const reminderSweep = onSchedule(
  { schedule: SWEEP_CRON /* param REMINDER_SWEEP_CRON, default "7 * * * *" */, timeZone: "Etc/UTC", timeoutSeconds: 300, retryCount: 0, memory: "256MiB", serviceAccount: FN_RUNTIME },
  () => runSweep(deps));

export async function runSweep(d: Deps): Promise<SweepStats> {
  const t0 = d.clock(), now = t0, st = { pages: 0, listed: 0, sent: 0, replayed: 0, noop: 0, failed: 0 };
  let after: WaitingPage["next"] = null;
  do {
    const page = await listWaitingOn(d.db, { now, limit: 100, after });
    st.pages++; st.listed += page.items.length;
    await pool(10, page.items, async (g) => {
      if (d.clock() - t0 > SWEEP_BUDGET_MS) return;                      // 240 s; the remainder is next hour's work (level-triggered)
      try {
        const o = await d.runCommand({ gameId: g.gameId, cmd: { type: "markReminded", episode: g.episode, episodeGen: g.episodeGen }, actor: { kind: "system" }, idemKey: `remind:${g.episode}:${g.dueAt}` });
        if (o.kind !== "accepted") st.noop++; else if (o.replay) st.replayed++; else if (o.version > g.version) st.sent++; else st.noop++;
      } catch (e) { st.failed++; log.error({ event: "reminder.sweep.game_failed", gameId: g.gameId }); }
    });
    after = page.next;
  } while (after && st.pages < MAX_PAGES && d.clock() - t0 < SWEEP_BUDGET_MS);   // MAX_PAGES = 20: 2000 games per run
  log.info({ event: "reminder.sweep.done", ...st, latencyMs: d.clock() - t0 });
  return st;
}
```

- Hourly :07 UTC (off-hour); no time-zone semantics ("24 h after episode start"); LLD 0 3 h alert valid.
- `now` once from injected `deps.clock()` (LLD 0 §6; T3); Engine `ctx.now` from Store clock; tests share clock.
- `sent` upper bound; exact volume from `notify.row.done` reminder `kind` (§7.2).

### 5.3 Who is waited on, and reminder recipients

| Phase | `waitingOn` (Engine) | Reminded |
|---|---|---|
| WRITING | seated `writing`, incl. late joiners (added without resetting `waitingSince`) | Yes: `reminder_write` |
| PLAYING, SUBMITTING | expected non-judge without submission + late joiners `writing` | Yes: `reminder_play`; `reminder_write` late joiner |
| PLAYING, JUDGING | judge + late joiners `writing` | Yes: `reminder_judge`; `reminder_write` late joiner |
| paused, FINISHED, ENDED, LOBBY | irrelevant | No (`episode == null`); unpause `resumed` to waited-on + new episode |

```ts
export function planReminder(row: OutboxRow & { event: { t: "Reminder" } }, live: Live | null): Plan[] {
  if (row.paused || !live || live.episode !== row.event.episode || live.episodeGen !== row.event.episodeGen) return [];   // moved on: nothing is owed any more (NT10)
  const kindOf = (pid: PlayerId, status: string): NotifKind => !row.round || status === "writing" ? "reminder_write"
    : pid === row.judgeId && row.round.phase === "JUDGING" ? "reminder_judge" : "reminder_play";
  return row.event.waitingOn
    .filter((pid) => live.waitingOn.includes(pid))
    .flatMap((pid) => { const m = row.roster.find((x) => x.playerId === pid && (x.status === "active" || x.status === "writing")); return m
      ? [{ uid: m.uid, playerId: pid, kind: kindOf(pid, m.status), round: null, rowId: row.id }] : []; });
}
```

Submit/finish between sweep and fan-out drops via live `waitingOn` intersection (N3); only live read; row `round`/`waitingOn` fix kind/candidates at commit.

### 5.4 Once per 24 h (N3), quiet hours, drift

- **Structural:** `Reminder` ≥24 h apart (`markReminded` `now+24 h`); new episode `waitingSince+24 h`; no reminder <24 h after start notice (starts push); late joiner at running episode's next due (<24 h possible), then 24 h; stale due rejected; stale `Reminder` sends nothing (NT10). Scope `(player,game)`.
- **Drift:** `now`→~24 h+≤1 h lag; outage/skip→one on resume, no burst.
- **Quiet hours none v1:** no time zone; 24 h after notice at that hour; OS DND; future `tzOffsetMin`+defer (oq 8).
- Guard: `lastReminderAt`+`REMINDER_MIN_GAP_MS` (24 h) in `claim`.

### 5.5 Idempotency, scale and cost

- **Sweep twice (T2):** replayed `remind:{episode}:{dueAt}` hits ledger; due future after commit; concurrent sweeps contend, loser no-ops. One `Reminder`, one push/recipient (N1/N3).
- **Batching:** 100/page, 10 inflight, 20 pages, 240 s of 300 s; ~2000 games/20 s, rest next hour.
- **Scale:** 1000 games >1 day→~12k reads/14k writes daily, <1¢/day, free quota; idle 24 reads/day.

## 6. Preferences, permission state and fallback

**Not built (M7).**

**Preferences (v1).** No server mute/opt-out (gameplay.md); device list **is** preference (off=`unregisterPush`/game, on=register; per-game off flag stops re-register). Later mute=`muted` on `PushSubDoc` in `claim`.

| Fact | Server knows? | Source |
|---|---|---|
| Permission | no | `Notification.permission` |
| Token exists | yes | |
| Token works | after fail | FCM prune §4.4 |
| iOS install | no | `navigator.standalone` |
| Displayed | no | worker |

`denied`→unsubscribe; next send not-registered→prune; client `unregisterPush` on `denied` open.

**iOS (R3).** 16.4+, Home Screen install, gesture in app; Safari tab no `PushManager`/token→zero devices. Server can't detect/prompt/substitute (email out N5); LLD 7 owns prompt; server correct either way (C4: "your turn" open).

**Fallback "not reaching you" (client-local).** Server can't signal (`pushSubs` unreadable, views no push data). LLD 7: worker records `{gameId,round,kind,at}`/displayed push (`receipts`); status `unsupported`/`ios_needs_install`/`permission_denied`/`permission_default`/`registration_failed`/`registered`; first five persistent "Turn on notifications"/"Notifications are off" banner+fix; `registered`→on open newly waited on (`waitingOn` flipped true since last open) with no receipt `at` after device `lastSeenAt`→"missed notice" (first snapshot only); 2 consecutive misses→"Turn alerts don't seem to be reaching this device. Check notification settings or re-enable them"+retry (`unregisterPush`→`deleteToken`→`getToken`→`registerPush`). Hint only; `testPush`=oq 7.

## 7. Data access, logging, metrics

**Not built (M7).** The metric and alert files in `ops/` are applied, but nothing emits their log events.

### 7.1 Collections touched

| Collection | Reads | Writes | Rules |
|---|---|---|---|
| `games/{g}/outbox/*` | trigger snapshot; fresh row; sibling `version`; redrive query | `processedAt`/`notifDoneAt`/`notifAttempts`/`poisonedAt`/`notifSkipped` on `notify`; `notifDoneAt` only on `identity` (`processedAt` LLD 4) | server-only (LLD 3 row 12) |
| `games/{g}` | masked live (`Reminder`); `registerPush` membership | none (`runCommand`) | server-only (row 1) |
| `pushSubs/{uid}_{g}` | claim, fan-out | register/unregister, claim fields, prune, cleanup, `clearSeatPush` | server-only (row 13); cascade by `gameId` |
| `games/{g}/notifLog/*` | claim | claim, finalize | server-only (row 12), TTL 30 d |
| `deletions/*` | redrive | `runDeletion` | server-only |
| `testPushLog`, `testPushScript` | emulator | emulator | denied |

No new collection/rule/index beyond LLD 3. Only extra query `where version == v` (automatic index; register in `queries.ts` for LLD 3 §4 test).

### 7.2 Logs (LLD 0 section 9 conventions)

Events: `notify.row.done`, `notify.dedupe`, `notify.payload_invalid`, `notify.poison`, `push.result`, `reminder.sweep.done`, `reminder.sweep.game_failed`, `outbox.redrive`, `push.register`, `push.unregister`; typed logger, fields add `rowId`/`kind`/`recipients`/`devices`/`eventToFcmMs` (oq 7).

| Event | Fields |
|---|---|
| `push.result`/device | `gameId`, `kind`, `result` ∈ `sent`/`failed`/`pruned`/`invalid_argument` |
| `notify.row.done` | `gameId`, `rowId`, `kind`, `recipients`, `sent`, `pruned`, `failed`, `skipped`, `eventToFcmMs` (`now-row.at` end first send), `latencyMs`, `attempts` |
| `reminder.sweep.done` | `pages`, `listed`, `sent`, `replayed`, `noop`, `failed`, `latencyMs` |

**Never logged** (LLD 0 P19, LLD 5 §9): tokens/endpoints, `deviceId`, card text/ids, names, uids (`uidHash` only), winner/judge, `body`.

### 7.3 Metrics and alerts

| Metric (log-based, `ops/metrics/`) | Source | Note |
|---|---|---|
| `dc_push_total{result}` | `push.result` | LLD 0; success `sent/(sent+failed)` |
| `dc_push_pruned_total` | `push.result` `pruned` | prune count |
| `dc_push_invalid_argument_total` | `push.result` `invalid_argument` | new; never pruned (§4.4) |
| `dc_reminder_sent_total` | distribution `sent` on `reminder.sweep.done` | LLD 0; upper bound (§5.2), distribution not counter (bucket count/mean) |
| `dc_reminder_push_total` | distribution `sent` on `notify.row.done`, kind `Reminder` | new; exact reminder pushes |
| `dc_notify_dedupe_total{reason}` | `notify.dedupe` | new |
| `dc_notify_latency_ms` | distribution `eventToFcmMs` on `notify.row.done` | new; event→FCM |
| `dc_notify_poison_total` | `notify.poison` | new |

New alerts (LLD 0 channel): any `notify.poison`/`notify.payload_invalid`; `dc_push_invalid_argument_total` >5/h; `dc_notify_latency_ms` p95 >60 s for 30 min; `outbox.redrive` >20 rows/run. LLD 0 push-health (failed >50%/1 h, ≥20 attempts) and sweep-missed unchanged.

## 8. Email (N5)

No email v1 (gameplay.md, N5). Seam: `deliver()` per channel; recipients via `planVersion`/`planReminder`. Later `EmailChannel` reuses `Plan`+`notifLog` (`{rowId}_{uid}_{channel}`) but needs per-player email+consent (no accounts; host email is host's alone).

## 9. Amendments to the HLD and tech-stack (exact text)

| Where | New text |
|---|---|
| HLD 3.8 Owns | "Push subscriptions (per seat, per game, up to 5 devices) and a per-(outbox row, recipient) delivery record." (replaces `lastNotifiedFor` and "delivery log") |
| HLD 3.8 trigger table | Replace with "New HLD 3.8 trigger table (exact)" below this table, plus footnotes: "One recipient receives at most one notification per command; `WinnerPicked` merges into the next `RoundOpened` or `GameFinished`." "A player is notified whenever they become newly waited-on, and reminded daily for as long as they remain waited-on, in WRITING, SUBMITTING and JUDGING (a late joiner still writing is reminded in any phase). Nothing is sent while paused, except that ending the game notifies everyone seated; copy is generic (no card text, no names)." |
| HLD N1 | "N1. **At most one visible notification per `(outbox row, recipient)`** (a rare duplicate alert is possible), enforced by a delivery record created before sending, so redelivery of the trigger cannot double-notify. A crash between provider acceptance and the record update may resend once with the same collapse key and tag; the device shows one notification, which may alert twice." |
| HLD N3 | "N3. Reminders only to players the game is currently waiting on (WRITING: unfinished writers; SUBMITTING: non-judge players who have not submitted; JUDGING: the judge), **at most one per 24 h per `(player, game)`**, stopping on pause, finish or end." (adds per-`(player, game)` scope; section 11 and open question 9) |
| HLD N4 | "... dead subscriptions are pruned when the push provider reports the token unregistered or invalid." (replaces "on 404/410") |
| HLD 3.8 Interface | `onDomainEvent(row)` (outbox trigger), `registerSubscription(uid, gameId, fcmToken, deviceId?)`, `unregisterSubscription(uid, gameId, fcmToken)` |
| HLD T1 | "T1. The Scheduler holds no game logic and never edits game fields itself. Its only write to game state is the Engine's `markReminded` system command, issued through the Store's `runCommand`; it advances the reminder clock and records the reminder intent in the outbox in one transaction." |
| HLD T2 | append: "(a replayed `markReminded` idempotency key writes nothing)" |
| HLD 3.9 Interface | "Periodic job (hourly) calling `Store.listWaitingOn`, then `Store.runCommand(markReminded)` per due game; the resulting `Reminder` outbox row is delivered by Notifications." |
| tech-stack 5 | `pushSubs/{uid}_{gameId}` holds a `devices` map (up to 5 tokens), not one token |
| tech-stack 6, reminders | "... queries games with `reminderDueAt <= now` (automatic single-field index; no composite index), calls `markReminded` per due game, and the `Reminder` outbox row it writes is delivered like any other notification. Reminders cover every phase in which the game waits on someone: WRITING, SUBMITTING and JUDGING." (replaces the `phase`/`paused` filters and the direct advance) |
| tech-stack 6, failure isolation | "Tokens that return `registration-token-not-registered` or `invalid-registration-token` are removed. `invalid-argument` never removes a token; it is counted and alerted." |

**New HLD 3.8 trigger table (exact):**

| Event | Notified | Title |
|---|---|---|
| `WritingStarted` | every player who has cards to write | Time to write |
| `RoundOpened` (the first, and each later round) | the non-judge players (a late joiner is activated into it) | Your turn |
| `SubmissionsClosed` (all submitted, or the host closed it) | the judge | Time to judge |
| `JudgeChanged` | the new judge ("Time to judge" if all cards are in, else "You're judging"); the old judge only if they now owe a card ("Your turn") | |
| `PausedChanged{paused:false}` | the players the game is waiting on | Game resumed |
| `WinnerPicked` | all seated players, including late joiners still writing (merged into the next `RoundOpened` as "Your turn" for non-judges) | Round result |
| `GameFinished` | all seated players, including late joiners still writing | Game over |
| `GameEnded` (the host ended the game) | all seated players (writing, ready or active), also while paused | Game ended ("The host ended the game.") |
| Daily reminder (`Reminder`) | players the game is currently waiting on in WRITING, SUBMITTING or JUDGING, and late joiners still writing | Reminder |
| pause, `PlayerLeft`, `PlayerRemoved`, `PlayerJoined`, others | nobody | |

tech-stack 6 additionally: "Notifications cover the WRITING phase as well as turns and judging, and the game ending; an episode (and so a `reminderDueAt`) exists in WRITING." Dead-token row above is exact failure-isolation text.

## 10. Tests

**Not built (M7).**

LLD 0 harness: unit `functions/src/notify/*.test.ts` (`bun test`); integration `functions/test-integration/notify.test.ts` with emulators, `PUSH_SENDER=fake`, injected clock.

### 10.1 Unit (pure)

- `planVersion`: §3.2 rows/merges — writer-only start; active expected `RoundOpened`; active judge `SubmissionsClosed`; all seated `WinnerPicked`/`GameFinished`; all seated `GameEnded` incl. paused, not departed; `JudgeChanged` JUDGING `judge_now`, SUBMITTING new `judge_assigned`+old `owe_card` (`passed` only); void pass `turn`/no `owe_card`; `PausedChanged{false}` `resumed` exact waited-on, `{true}`/paused none; wrong round none; pure.
- Fast-check ≤1 plan/`uid` (NT3), seated, winning `rowId`, deterministic. `planReminder`: live `waitingOn`∩, episode/`episodeGen` mismatch none, kind status/round, paused none.
- `buildMessage`/copy: exact keys/text/headers (Topic ≤32 URL-safe)/url no `#`, all kinds. `claim` grid (absent/fresh-stale `pending`/`retry`/`done`×devices×superseded×gap): superseded retry/stale `done`; fresh `pending` `dedupe_inflight`/`inflight` unmarked; 23h59 `min_gap`, 24h proceeds.
- Errors: `messaging/*`→`PushErrorCode`; `invalid-argument` never prunes (all/one/single/only), all-bad≥2 also `notify.payload_invalid`. `registerSub`: eviction, cross-seat dedupe, default `deviceId`.

### 10.2 Emulator integration

- Flow (4p `startGame`→`command`): per version `WritingStarted`→writers `write`, judge-less `turn`, last submission `judge`, `pickWinner` merged; own `tag`/`Topic`/`TTL`. Duplicate trigger (seq+`Promise.all`)→one msg/device, second `notify.dedupe`, one `notifLog`/recipient (N1).
- Retry (`B=3×transient+ok`, A ok)→first throws, rerun only B, A once, `done` (NT5). Crash `pending` >120 s→others resent; fresh skipped, `processedAt==null`; stale+`housekeeping` finishes. Poison→5 invocations `poisonedAt`/`processedAt` (NT7); FCM failure touches no command/latency (N4).
- Tokens: `not-registered`→removed/empty doc deleted/`no_devices`; `invalid-argument`→never pruned, logged/device, all also `notify.payload_invalid`, row completes.
- Events: `passJudging` SUBMITTING/JUDGING; recover <3 active; pause silent; unpause `resumed` exact waited-on. End: 4 active+writing late joiner, `pickWinner`, `endGame` paused/unpaused→late joiner `result`/`game_over`, `game_ended` all 5, departed none (K-D). PLAYING late joiner unfinished→`reminder_write`, others `reminder_play`, `waitingSince` unchanged.
- Windows: v14 then late v13 (new+retry)→`superseded`/`done`; row 25 h→`stale` (NT4/NT6). `Reminder` 2 h late, next 23 h after claim→`min_gap`, following sent (N3/NT9).
- Registration (NT8): seat/host±seat/spectator/removed; shared token 2 seats; sixth evicts oldest. Cleanup: `leave`/`removePlayer`/`deleteGame`/reissue `clearSeatPush`→gone; cascade none.
- Sweep: 250 due/50 future/50 null; twice+`Promise.all`→one `Reminder`/game, due once, second `noop`/`replayed` (T2/NT10). Time travel WRITING/SUBMITTING/JUDGING, clocks `t0`/`+23h59m`/`+24h01m`/repeat/`+25h`/`+49h08m`, submit, pause/unpause, finish, 5-day jump→one reminder, submitter excluded, none paused/finished (T1–T3/N3).
- Redrive: unprocessed `notify` 11 min→once; identity→`handleIdentityRow` stub+cleanup, `notifDoneAt` never `processedAt`; set+`notifDoneAt==null`→cleanup only; stuck deletion resumes. P19 sentinel: names/texts/tokens/`deviceId` absent. Rules: none new.

### 10.3 Anonymity tests (R1, N2)

LLD 2 oracle (LLD 2 §11.2): LLD 1 legal commands, fixed-width sentinels (names/card texts/drafts), all variants, 3–10 players, churn; per accepted command run `buildOutbox`, `planVersion`/`planReminder`, `buildMessage`, capture `PushMessage`s. Check `JSON.stringify({data,webpush})` **minus `token`**: no card id/text/draft/name sentinel; no uid/`hostId`/`seat:`/`#k=`/token-like/room code/`playerId`; only allowed `data` keys; `title`/`body` a `COPY` entry; kind derivable from `project(game,viewer)` (write→WRITING+unfinished, resumed→`waitingOn`, judge_assigned→judge SUBMITTING, turn→non-judge `waitingOn` open, judge→judge JUDGING, result/turn_after_result→resolved history, game_over→FINISHED, game_ended→ENDED, reminder_write→unfinished). Outbox rows (incl. `finishWriting`/write-ins): no `seed`/`actorPlayerId`/`commandType`/card-id, no author row (NT13). Mutants (winner in copy, `playerId` payload, actor in row) fail (LLD 2 §11.4).

### 10.4 Manual device checklist (staging, before launch; repeated after any service-worker change)

| # | Device | Steps | Expect |
|---|---|---|---|
| 1 | Android PWA | join, grant, bg+kill; other opens round | `Your turn`; tap `/g/{gameId}` |
| 2 | Android tab | same, tab closed | arrives |
| 3 | iOS Safari tab | try enable | no prompt; hint (R3); "your turn" |
| 4 | iOS PWA | enable; lock; `turn`, other-game `judge` | copy; one/game (tag); deep-link |
| 5 | Desktop Chrome/FF/Safari | enable, minimize | replaces not stacks |
| 6 | Any | deny, re-enable settings | banner; re-register |
| 7 | Any | revoke OS; two notices | prune (`pruned`); no errors |
| 8 | Phone offline 1 d | 3 events 1 game | latest only (`Topic`,`tag`) |
| 9 | 2 devices 1 seat | enable both | both; unregister one keeps other |
| 10 | 1 phone 2 seats | register both | last registered only (NT8) |
| 11 | Clear site data, reopen | re-enable | new token; old pruned first send |
| 12 | Reminder | 24 h staging/emulator clock | 1 `Reminder`; none <24 h/after submit |

## 11. Invariants

**Not built (M7).** These hold nothing yet, except T1's Engine and Store side and the lint rule that limits the sweep's imports.

HLD invariants, restated testably:

| Inv | Statement (amended §9 where noted) | Mechanism | Tests |
|---|---|---|---|
| N1 | ≤1 visible notification/(row,recipient) | pre-send `notifLog`; stale resend collapses `tag`/`Topic` | Duplicate/crash |
| N2 | no card text/hidden data | closed keys, static copy, ids/counts | Anonymity/sentinel |
| N3 | reminders only waited-on (WRITING/SUBMITTING/JUDGING), ≤1/24 h per `(player,game)`, stop pause/finish/end | `reminderDueAt` null outside unpaused; `+24 h`; live `waitingOn`∩`episodeGen`; 24 h guard | Time-travel/sweep |
| N4 | push failure never fails/delays command | separate trigger/schedule; no push in command | Isolation |
| N5 | email only host sign-in | no email channel | no mail import |
| T1 | scheduler no game logic; writes only `markReminded` | imports only `listWaitingOn`/`runCommand` | no Firestore writes |
| T2 | sweep twice→one notification | idempotency key + advanced due | Sweep-twice |
| T3 | time only injected clock | `deps.clock()`; `Date.now()` banned | Time-travel |

New (NT):

| Inv | Statement | Mechanism | Tests |
|---|---|---|---|
| NT1 | `data` keys exactly `v,kind,gameId,round?,title,body,tag,url`; text from `COPY` | `buildMessage` only | Unit/anonymity |
| NT2 | seated roster; no `paused` except `game_ended` | `planVersion` filters | Property |
| NT3 | spectators/unseated/departed/removed never pushed | `registerPush`/roster/cleanup | Registration/cleanup |
| NT4 | never older version than claimed for seat+game | `lastNotifiedVersion` | Superseded |
| NT5 | `ok` device never resent same `(row,recipient)` | per-device status | Retry |
| NT6 | no notice row >24 h (reminders 6 h) | age check | Stale |
| NT7 | row ≤5 attempts then poisoned | `notifAttempts` | Poison |
| NT8 | token ≤1 seat/game; ≤5 devices/seat | `registerSub` | Registration |
| NT9 | reminder claims per `(uid,game)` ≥24 h apart, delayed included | `lastReminderAt` | `claim`/gap |
| NT10 | reminder only live `waitingOn` same `episode`/`episodeGen` | `planReminder` | Unit/time-travel |
| NT11 | prune `not-registered`/`invalid-token` immediately; rotation safe; never `invalid-argument` | `pruneDead`; →`lost` | Prune/rotation |
| NT12 | notification data server-only, deleted with game | rules 12/13; cascade `push`/`history` | LLD 3 tests |
| NT13 | outbox/payload no `seed`/`actorPlayerId`/`commandType`/card id; minting no author row | row shape; `NOTIFY_EVENTS` | Anonymity |
| NT14 | newly waited-on→push (writing start, round open, submissions closed, judge change, unpause) unless in app (late joiner); `GameEnded`/`GameFinished` all seated | event map §3.2 | `planVersion` |
| NT15 | input row (+live `episode`/`waitingOn` only `Reminder`); no other live read | `OutboxRow` `round`/`waitingOn` | Unit |
| NT16 | `processedAt` only `notify`; `notifDoneAt` on `identity` | handler path | Redrive |

## Open questions / conflicts

Resolved (body): oq 1–6, 11, 14 (WRITING episode/`reminder_write`; `OutboxRow` `round`/`waitingOn`; N1 visible-once; consumer fields; LLD 5 regexes/`NOT_AUTHORIZED`; `handleIdentityRow`/`clearSeatPush`; no prune on `invalid-argument`; unpause `resumed`).

Open/assumptions:
7. LLD 0: enable FCM APIs; logger fields (`rowId`/`kind`/`recipients`/`eventToFcmMs`); §7.3 metrics/alerts; `reminder.sweep.done.sent` upper bound; verify `firebasecloudmessaging.admin`; optional `testPush`.
8. Quiet hours none v1; future `tzOffsetMin`+defer in `deliver`.
9. Accepted: N3 per `(player,game)`.
10. `Topic` in `webpush.headers` via FCM HTTP v1 assumed; verify staging (test 8).
12. `retry:true` assumed bounded backoff; redrive covers less.
13. Host push on iOS: email-link opens Safari (LLD 4 conflict 10); host `pushSubs` in that browser; uid `hostId`.
15–17. Accepted: delete race leaves one TTL `notifLog`; `markReminded` uses `now+24 h`; late joiner first reminder may be <24 h.
18. Open: `JudgeChanged` SUBMITTING keeps `owe_card` to old judge despite U1; drop if owner disagrees.
19. Accepted: both `PausedChanged` directions create a `notify` row (pause inert).

## Interfaces to other LLDs

| LLD | Provides | Expects |
|---|---|---|
| 0 | exports `notifyOutbox`/`reminderSweep`/`housekeeping`; `registerPush`/`unregisterPush`; §7 logs/metrics; `PUSH_SENDER=fake`; `REMINDER_SWEEP_CRON`; 2 jobs | FCM role/APIs; metrics/alerts `ops-apply`; emulator clock; Scheduler API; logger fields |
| 1 | reads event catalog (§11), `expected`, `waitingOn`, `episode`, `episodeGen`, `reminderDueAt`; `markReminded(episode,episodeGen)` | `markReminded` episode/`episodeGen`/due checks (`WRONG_PHASE` LOBBY/FINISHED/ENDED, `NOT_FOUND` benign; `NOT_AUTHORIZED` never; no-op `aggregateChanged:false`); `episodeGen` each start incl. unpause; `writing` late joiners join `waitingOn` any phase no reset (LLD 1 4.2); episode in WRITING/SUBMITTING/JUDGING; `waitingOn`/`episode` on aggregate; no text/seed/actor; paused `reminderDueAt` null |
| 2 | none runtime; oracle `project` | no push data in views; `project` usable in tests |
| 3 | `processedAt`+consumer fields on `notify`, `notifDoneAt` on `identity`, `notifLog` TTL `expiresAt`, `pushSubs` (`uid`,`gameId`); redrive+`deletions` sweep | `OutboxRow` `id`/`roster`/`judgeId`/`paused`/`round?`/`waitingOn`/consumer, stable `v{n}_{i}`; `buildOutbox`; `NOTIFY_EVENTS` incl. `WritingStarted`/`PausedChanged`/`GameEnded`; `Reminder` in `markReminded` (event `episodeGen`); `listWaitingOn` (`episodeGen`); `notifDoneAt:null`+index; `runCommand`/`runDeletion`; cascade `push`/`history`; `where version ==` in `queries.ts` |
| 4 | `clearSeatPush` `subs.ts`; removal cleanup in `notifDoneAt` never `processedAt` | `handleIdentityRow(db,gameId,rowId)`; `reissueRejoinLink` calls `clearSeatPush` post-commit; sole `processedAt` writer on `identity`; no other `pushSubs` use |
| 5 | `registerPush`/`unregisterPush` bodies/effects; membership; zod `fcmToken`/`deviceId` (§2.2) | `defineCallable`, seat/host, `assertSeatLive`, `push_uid`; system only `markReminded` |
| 7 | §2.1 contract; fallback (§6) | single `/sw.js` (`push`/`notificationclick`, receipts), no Firebase SDK/config; `VITE_FCM_VAPID_KEY`; iOS prompt; receipt log+`lastSeenAt` (§6) |
