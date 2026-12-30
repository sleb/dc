import { describe, expect, test } from "bun:test";
import { resolveSession, type Facts } from "./resolve";

const G = "AbCdEfGhIjKlMnOpQrSt";
const facts = (over: Partial<Facts> = {}): Facts & { reads: number } => {
  const f: Facts & { reads: number } = {
    gameUserUid: null,
    gameUserAnonymous: false,
    hostSignedIn: false,
    registryRole: null,
    storedSecret: null,
    reads: 0,
    hostViewDocExists: async () => (f.reads++, false),
    ...over,
  };
  return f;
};

describe("session/resolve (LLD 7 section 3.2, first match wins)", () => {
  test("T1 a seat uid of this game resolves to seat, with the playerId", async () => {
    expect(await resolveSession(G, facts({ gameUserUid: `seat:${G}:p_abcdefgh` }))).toEqual({ kind: "seat", playerId: "p_abcdefgh" });
  });

  test("T2 host: registry says host, or else a server-confirmed view doc; neither is not host", async () => {
    const byRegistry = facts({ hostSignedIn: true, registryRole: "host" });
    expect(await resolveSession(G, byRegistry)).toEqual({ kind: "host" });
    expect(byRegistry.reads).toBe(0);
    expect(await resolveSession(G, facts({ hostSignedIn: true, hostViewDocExists: async () => true }))).toEqual({ kind: "host" });
    expect(await resolveSession(G, facts({ hostSignedIn: true }))).toEqual({ kind: "invite" });
    const notSignedIn = facts({ registryRole: "host" });
    expect(await resolveSession(G, notSignedIn)).toEqual({ kind: "invite" });
  });

  test("T3 a remembered seat with a stored secret and no user recovers silently; without the secret it needs the link", async () => {
    expect(await resolveSession(G, facts({ registryRole: "seat", storedSecret: "s" }))).toEqual({ kind: "recover", secret: "s" });
    expect(await resolveSession(G, facts({ registryRole: "seat" }))).toEqual({ kind: "needsLink" });
  });

  test("T4 an anonymous user on the game app is a spectator", async () => {
    expect(await resolveSession(G, facts({ gameUserUid: "anon1", gameUserAnonymous: true }))).toEqual({ kind: "spectator" });
  });

  test("T5 nothing known is an invite", async () => {
    expect(await resolveSession(G, facts())).toEqual({ kind: "invite" });
  });

  test("T6 precedence: seat beats host and the registry; another game's seat uid is ignored", async () => {
    const both = facts({ gameUserUid: `seat:${G}:p_abcdefgh`, hostSignedIn: true, registryRole: "host", storedSecret: "s" });
    expect((await resolveSession(G, both)).kind).toBe("seat");
    expect(both.reads).toBe(0);
    const other = facts({ gameUserUid: "seat:ZZZZZZZZZZZZZZZZZZZZ:p_abcdefgh", registryRole: "seat", storedSecret: "s" });
    expect(await resolveSession(G, other)).toEqual({ kind: "invite" });
  });

  // V8 (10.6): a signed-in non-host keeps their seat session; the host check is never reached.
  test("V8 a signed-in non-host resolves first as seat without reading the host view doc", async () => {
    const signedInPlayer = facts({ gameUserUid: `seat:${G}:p_abcdefgh`, hostSignedIn: true, registryRole: "seat", storedSecret: "s" });
    expect(await resolveSession(G, signedInPlayer)).toEqual({ kind: "seat", playerId: "p_abcdefgh" });
    expect(signedInPlayer.reads).toBe(0);
  });
});
