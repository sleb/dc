// The screens' world, in memory: every effect is recorded in `log` and answered by a field a test can set.
import type { CallResponse } from "../../src/firebase/callable";
import type { HostUser, Services } from "../../src/app/services";
import type { GameRecord, SeatRecord } from "../../src/session/registry";
import { memoryStorage } from "./fakeStorage";

export const G = "AbCdEfGhIjKlMnOpQrSt";
export const SECRET = "s3cretValue_abcdefghij";
export const gamesPage = (rows: Partial<Extract<CallResponse<"listGamesByHost">, { ok: true }>["games"][number]>[], next: { createdAt: number; gameId: string } | null = null): CallResponse<"listGamesByHost"> => ({
  ok: true,
  games: rows.map((r) => ({ gameId: G, roomCode: "BCDF", phase: "LOBBY", playerCount: 1, createdAt: 1, ...r })),
  next,
  sv: 1,
});
export const created: CallResponse<"createGame"> = { ok: true, gameId: G, roomCode: "BCDF", inviteUrl: "x", replay: false, sv: 1 };
export const joined: CallResponse<"joinGame"> = { ok: true, gameId: G, playerId: "p_abcdefgh", customToken: "t", rejoinUrl: `https://dc.test/g/${G}#k=${SECRET}`, version: 2, replay: false, sv: 1 };

type Answer<T> = T | Error | Promise<T>;
const answer = async <T,>(a: Answer<T>): Promise<T> => {
  if (a instanceof Error) throw a;
  return a;
};

/** Shared by every fake: a "reload" under a second fake must not be handed the same UUIDs again. */
let uuids = 0;
export const resetUuids = (): void => void (uuids = 0);

export function fakeServices() {
  const local = memoryStorage();
  const session = memoryStorage();
  const tab = memoryStorage();
  const watchers = new Set<(u: HostUser | null) => void>();
  const fake = {
    log: [] as unknown[][],
    /** `undefined`: Auth not restored yet. */
    user: undefined as HostUser | null | undefined,
    clock: 1_000_000,
    signInLink: true,
    sendLinkError: null as Error | null,
    signInError: null as Error | null,
    profile: { ok: true, hostId: "h", createdAt: 1, sv: 1 } as Answer<CallResponse<"hostProfile">>,
    games: gamesPage([]) as Answer<CallResponse<"listGamesByHost">>,
    create: created as Answer<CallResponse<"createGame">>,
    join: joined as Answer<CallResponse<"joinGame">>,
    lobby: { ok: true, joinable: true, playerCount: 2, sv: 1 } as Answer<CallResponse<"lobbyInfo">>,
    reissue: { ok: true, rejoinUrl: `https://dc.test/g/${G}#k=${SECRET}`, sv: 1 } as Answer<CallResponse<"reissueRejoinLink">>,
    deleteGame: { ok: true, deleting: true, sv: 1 } as Answer<CallResponse<"deleteGame">>,
    remembered: [] as (GameRecord & { gameId: string })[],
    seats: new Map<string, SeatRecord>(),
    href: "https://dc.test/host/finish?next=%2Fhost&oobCode=abc&mode=signIn",
    local,
    session,
    tab,
    calls: (name: string) => fake.log.filter((l) => l[0] === name),
    setUser(u: HostUser | null) {
      fake.user = u;
      watchers.forEach((w) => w(u));
    },
    services: undefined as unknown as Services,
  };
  const log = (...entry: unknown[]) => void fake.log.push(entry);
  fake.services = {
    origin: "https://dc.test",
    now: () => fake.clock,
    uuid: () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, "0")}`,
    local,
    tab,
    location: () => fake.href,
    session: { getPending: () => null, facts: async () => new Promise<never>(() => {}), redeem: async () => ({ kind: "failed" }) },
    restartSessions: async () => log("restartSessions"),
    join: {
      session,
      uuid: () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, "0")}`,
      join: async (target, name, key) => (log("join", target, name, key), answer(fake.join)),
      signIn: async () => {},
      putSeat: async (gameId, seat) => void fake.seats.set(gameId, seat),
      remember: async () => {},
      seated: (gameId, playerId) => log("seated", gameId, playerId),
      persist: () => log("persist"),
      appCheckOk: async () => true,
      online: () => true,
      wait: async () => {},
      held: async () => null,
      confirmSwitch: async () => true,
    },
    auth: {
      watch(cb) {
        watchers.add(cb);
        if (fake.user !== undefined) cb(fake.user);
        return () => void watchers.delete(cb);
      },
      sendLink: async (email) => {
        log("sendLink", email);
        if (fake.sendLinkError) throw fake.sendLinkError;
      },
      isSignInLink: () => fake.signInLink,
      signIn: async (email, url) => {
        log("signIn", email, url);
        if (fake.signInError) throw fake.signInError;
      },
    },
    host: {
      profile: async () => (log("profile"), answer(fake.profile)),
      games: async (after) => (log("games", after), answer(fake.games)),
      create: async (req) => (log("create", req), answer(fake.create)),
      reissueRejoinLink: async (req) => (log("reissue", req), answer(fake.reissue)),
      deleteGame: async (req) => (log("deleteGame", req), answer(fake.deleteGame)),
    },
    lobbyInfo: async (gameId) => (log("lobbyInfo", gameId), answer(fake.lobby)),
    registry: {
      listGames: async () => fake.remembered,
      getSeat: async (gameId) => fake.seats.get(gameId),
      getGame: async (gameId) => fake.remembered.find((g) => g.gameId === gameId),
      markSeenResolved: async (gameId, resolved) => {
        log("markSeenResolved", gameId, resolved);
        const game = fake.remembered.find((g) => g.gameId === gameId);
        if (game) game.lastSeenResolved = Math.max(game.lastSeenResolved, resolved);
      },
      markSeenDeparture: async (gameId, playerId) => {
        log("markSeenDeparture", gameId, playerId);
        const game = fake.remembered.find((g) => g.gameId === gameId);
        if (game && !(game.seenDepartures ?? []).includes(playerId)) game.seenDepartures = [...(game.seenDepartures ?? []), playerId];
      },
      markFinished: async (gameId, phase) => {
        log("markFinished", gameId, phase);
        const game = fake.remembered.find((g) => g.gameId === gameId);
        if (game && !game.finalPhase) game.finalPhase = phase;
      },
    },
    rememberHost: async (gameId, name) => log("rememberHost", gameId, name),
    copy: async (text) => log("copy", text),
    share: null,
  };
  return fake;
}
