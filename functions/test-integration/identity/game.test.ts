import { describe, expect, test } from "bun:test";
import { CommandResponseSchema, CONTRACT_V, JoinResponseSchema, ReissueRejoinLinkResponseSchema, RejoinResponseSchema } from "@dc/contracts";
import { APP_ORIGIN, guestClient } from "../host/support";
import type { Session as IdentitySession } from "../host/support";
import { scriptedGame } from "../command/support/play";
import type { Game as Table } from "../command/support/sessions";
import { authAdmin, createGame, join, newKey, playerIdFor, recordSentinels, seatSessionFromToken, secretFor, uidFor } from "./support";

// V23 (LLD 4 section 12.2, LLD 5 section 10.2): the M4 exit demo. A game from LOBBY to ENDED driven entirely over the
// callables, with seats minted by the real `joinGame` and signed in; every body is strict-parsed with `sv`; then a second
// device rejoins and the host reissues. The old session's next command is refused and the new secret works.

type Caller = { uid: string; call(data: unknown): Promise<unknown> };
const asCommand = (s: IdentitySession): Caller => ({ uid: s.uid, call: (data) => s.call("command", data) });

const rejoin = async (gameId: string, secret: string) =>
  RejoinResponseSchema.parse(await guestClient().call("rejoin", { v: CONTRACT_V, gameId, secret }));

describe("V23 the M4 exit demo", () => {
  test("LOBBY to ENDED over the callables, then a second device rejoins and the host reissues", async () => {
    const c = await createGame("Demo Host", { targetOverride: 2 });
    const seats: { key: string; session: IdentitySession }[] = [];
    for (const name of ["A", "B", "C"]) {
      const key = newKey();
      const res = JoinResponseSchema.parse(await guestClient().call("joinGame", { v: CONTRACT_V, target: { gameId: c.gameId }, displayName: name, idempotencyKey: key }));
      if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
      expect(res.sv).toBe(CONTRACT_V);
      seats.push({ key, session: await seatSessionFromToken(res.customToken) });
    }
    const table = {
      gameId: c.gameId,
      host: asCommand(c.host),
      seats: seats.map((s) => asCommand(s.session)),
      sessions: new Map<string, Caller>([[c.host.uid, asCommand(c.host)], ...seats.map((s) => [s.session.uid, asCommand(s.session)] as [string, Caller])]),
    } as unknown as Table;

    const { steps, final } = await scriptedGame(table);
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(step.body.sv).toBe(CONTRACT_V);
    expect(final.phase).toBe("ENDED");

    const first = seats[0];
    if (first === undefined) throw new Error("no seat");
    const playerId = playerIdFor(c.gameId, first.key);
    const secret = secretFor(c.gameId, first.key);
    const second = await rejoin(c.gameId, secret);
    await recordSentinels([secret, second.ok ? second.customToken : "no-token"]);
    expect(second).toMatchObject({ ok: true, playerId, sv: CONTRACT_V });
    if (!second.ok) throw new Error("unreachable");
    expect((await seatSessionFromToken(second.customToken)).uid).toBe(uidFor(c.gameId, first.key));

    const reissued = ReissueRejoinLinkResponseSchema.parse(await c.host.call("reissueRejoinLink", { v: CONTRACT_V, gameId: c.gameId, playerId }));
    if (!reissued.ok) throw new Error(`reissue rejected: ${JSON.stringify(reissued)}`);
    expect(reissued.sv).toBe(CONTRACT_V);
    const i = reissued.rejoinUrl.indexOf("#k=");
    const newSecret = reissued.rejoinUrl.slice(i + 3);
    expect(reissued.rejoinUrl.startsWith(`${APP_ORIGIN}/g/${c.gameId}#k=`)).toBe(true);

    expect(await rejoin(c.gameId, secret)).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    const oldSeat = await seatSessionFromToken(second.customToken);
    const refused = CommandResponseSchema.parse(await oldSeat.call("command", { v: CONTRACT_V, gameId: c.gameId, idempotencyKey: crypto.randomUUID(), type: "saveDraft", payload: { red: [], green: [] } }));
    expect(refused).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked", sv: CONTRACT_V });

    // The emulator keeps one `auth_time` per Auth user, so a re-sign-in of the same user in the reissue's second would
    // replay the same-second boundary. Delete the seat's user (the demo's "retry after a second") and sign in fresh.
    await Bun.sleep(2_100);
    await authAdmin.deleteUser(uidFor(c.gameId, first.key));
    const fresh = await rejoin(c.gameId, newSecret);
    if (!fresh.ok) throw new Error("new secret rejected");
    const freshSeat = await seatSessionFromToken(fresh.customToken);
    const body = CommandResponseSchema.parse(await freshSeat.call("command", { v: CONTRACT_V, gameId: c.gameId, idempotencyKey: crypto.randomUUID(), type: "saveDraft", payload: { red: [], green: [] } }));
    expect(body.sv).toBe(CONTRACT_V);
    // A live session in an ENDED game reaches the Engine and is refused by the phase rule, never by the seat guard.
    expect(body).toMatchObject({ ok: false, reason: "WRONG_PHASE" });
  }, 180_000);
});
