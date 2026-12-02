import { describe, expect, test } from "bun:test";
import { CONTRACT_V, RejectionSchema, SpectateResponseSchema } from "@dc/contracts";
import type { Settings } from "@dc/contracts";
import { callHttp, errorOf, guestClient, spectatorSession } from "../host/support";
import { createGame, db, gameDoc, seedIpCounter } from "./support";

// V22 (LLD 4 sections 7 and 9, section 12.2; ID10): `spectate` returns `available`/`vote` from one read. An unknown game
// and a deleting game are indistinguishable from spectators-off; vote needs available AND People's Choice AND
// spectators.vote; and the per-IP bucket trips at N+1.

const spectate = async (h: { call(name: string, data: unknown): Promise<unknown> }, gameId: string) =>
  SpectateResponseSchema.parse(await h.call("spectate", { v: CONTRACT_V, gameId }));

async function setSettings(gameId: string, patch: Partial<Pick<Settings, "spectators" | "variants">>): Promise<void> {
  const snap = await gameDoc(gameId).get();
  const settings = snap.get("settings") as Settings;
  await gameDoc(gameId).update({ settings: { ...settings, ...patch } });
}

describe("V22 spectate", () => {
  test("the enabled/Peoples-Choice/vote table", async () => {
    const c = await createGame();
    const spec = await spectatorSession();
    await setSettings(c.gameId, { spectators: { enabled: true, vote: true }, variants: { ...(await gameDoc(c.gameId).get()).get("settings").variants, peoplesChoice: true } });
    expect(await spectate(spec, c.gameId)).toEqual({ ok: true, available: true, vote: true, sv: CONTRACT_V });
    await setSettings(c.gameId, { variants: { ...(await gameDoc(c.gameId).get()).get("settings").variants, peoplesChoice: false } });
    expect(await spectate(spec, c.gameId)).toEqual({ ok: true, available: true, vote: false, sv: CONTRACT_V });
    await setSettings(c.gameId, { spectators: { enabled: true, vote: false } });
    expect(await spectate(spec, c.gameId)).toEqual({ ok: true, available: true, vote: false, sv: CONTRACT_V });
    await setSettings(c.gameId, { spectators: { enabled: false, vote: true } });
    expect(await spectate(spec, c.gameId)).toEqual({ ok: true, available: false, vote: false, sv: CONTRACT_V });
  });

  test("an unknown game and a deleting game are {available:false, vote:false}", async () => {
    const spec = await spectatorSession();
    expect(await spectate(spec, "z".repeat(20))).toEqual({ ok: true, available: false, vote: false, sv: CONTRACT_V });
    const c = await createGame();
    await gameDoc(c.gameId).update({ store: { deleting: { at: Date.now(), by: c.host.uid } } });
    expect(await spectate(spec, c.gameId)).toEqual({ ok: true, available: false, vote: false, sv: CONTRACT_V });
  });

  test("a guest is unauthenticated, and the spectate_ip bucket trips at N+1", async () => {
    const c = await createGame();
    expect((await errorOf(guestClient().call("spectate", { v: CONTRACT_V, gameId: c.gameId })))?.code).toMatch(/unauthenticated$/);
    const spec = await spectatorSession();
    const ip = "198.51.100.77";
    await seedIpCounter("spectate_ip", ip, 60);
    const body = RejectionSchema.parse(await callHttp(spec, "spectate", { v: CONTRACT_V, gameId: c.gameId }, ip));
    expect(body).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
  });
});
