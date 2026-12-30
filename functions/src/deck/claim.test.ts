import { describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import type { DeckId } from "@dc/contracts";
import { RejectionError } from "../api/reject";
import { gamePath } from "../store/refs";
import type { ParsedClaim } from "./claim";
import { CLAIM_TTL_MS, isExpired, newTicket, parseClaimDoc, planClaimAdds, resolveHeldTexts, startClaimWrite, ticketHash } from "./claim";
import { claimPath } from "./refs";

// U1 (LLD 8 sections 2 and 3.2, LLD 5 section 3.3; #266 M10 10.5): the pure claim helpers. Ticket bytes and the
// unsalted lower-case hex hash, fail-closed claim-doc parsing and expiry, and the held-text mapping shared by
// previewClaim/claimCards. Card text is a sentinel so the log scan can prove it is never logged.

const G = "g".repeat(20);
const DECK_A = "deckA000000000000001" as DeckId;
const DECK_B = "deckB000000000000001" as DeckId;
const rejection = (fn: () => unknown): RejectionError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RejectionError) return e;
    throw e;
  }
  throw new Error("expected a RejectionError");
};

describe("U1 claim tickets and paths", () => {
  test("a ticket is 16 random bytes as base64url (22 chars) and differs call to call", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const ticket = newTicket();
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(ticket, "base64url")).toHaveLength(16);
      seen.add(ticket);
    }
    expect(seen.size).toBe(50);
  });

  test("ticketHash is lower-case hex SHA-256 of the ticket, unsalted and without a domain", () => {
    // Known vector: sha256("abc"); no salt or prefix is mixed in.
    expect(ticketHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(ticketHash("ticket-one")).toMatch(/^[0-9a-f]{64}$/);
    expect(ticketHash("ticket-one")).not.toBe(ticketHash("ticket-two"));
    expect(ticketHash("")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("claimPath is claims/{hash} and CLAIM_TTL_MS is seven days", () => {
    const hash = ticketHash("ticket-one");
    expect(claimPath(hash)).toBe(`claims/${hash}`);
    expect(CLAIM_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe("U1 parseClaimDoc and isExpired fail closed", () => {
  const valid = (): Record<string, unknown> => ({
    gameId: G,
    uid: "seat:g:p_abcdef27",
    expiresAt: Timestamp.fromMillis(1_000),
    claimedBy: null,
  });
  const parsed = parseClaimDoc(valid()) as ParsedClaim | null;
  test("accepts a complete claim doc with claimedBy null or a string", () => {
    expect(parsed).not.toBeNull();
    expect(parsed?.gameId).toBe(G);
    expect(parsed?.uid).toBe("seat:g:p_abcdef27");
    expect(parsed?.expiresAt.toMillis()).toBe(1_000);
    expect(parsed?.claimedBy).toBeNull();
    const claimed = parseClaimDoc({ ...valid(), claimedBy: "host-1" });
    expect(claimed?.claimedBy).toBe("host-1");
  });

  test("malformed claim docs return null", () => {
    const cases: unknown[] = [undefined, null, 42, "claim", [], {}, { ...valid(), gameId: "short" }, { ...valid(), gameId: 1 }];
    const mutate = (key: string, value: unknown): unknown => ({ ...valid(), [key]: value });
    cases.push(
      mutate("uid", ""),
      mutate("uid", 42),
      mutate("uid", null),
      mutate("uid", "/"),
      mutate("uid", "."),
      mutate("uid", ".."),
      mutate("uid", "seat/g/p"),
      mutate("uid", "../other"),
      mutate("uid", "x".repeat(1501)),
      mutate("expiresAt", 1_000),
      mutate("expiresAt", "tomorrow"),
      mutate("expiresAt", null),
      mutate("expiresAt", { toMillis: () => Number.NaN }),
      mutate("expiresAt", { toMillis: () => Infinity }),
      mutate("expiresAt", { toMillis: "not-a-function" }),
      mutate("claimedBy", ""),
      mutate("claimedBy", 42),
      mutate("claimedBy", undefined),
      mutate("claimedBy", {}),
    );
    for (const key of ["gameId", "uid", "expiresAt", "claimedBy"]) {
      const missing = valid();
      delete missing[key];
      cases.push(missing);
    }
    for (const body of cases) expect([JSON.stringify(body), parseClaimDoc(body)]).toEqual([JSON.stringify(body), null]);
  });

  test("isExpired fails closed at now >= expiresAt", () => {
    const claim = parsed as ParsedClaim;
    expect(isExpired(claim, 999)).toBe(false);
    expect(isExpired(claim, 1_000)).toBe(true);
    expect(isExpired(claim, 1_001)).toBe(true);
  });
});

describe("U1 held-text mapping and claim adds planning", () => {
  const held = ["Card One", "Caf\u00e9", "CARD-SENTINEL-held"];

  test("resolveHeldTexts matches by cardKey and returns the stored cleaned held text in requested order", () => {
    expect(resolveHeldTexts(held, ["  CAFE\u0301 ", "card   one", "CARD-SENTINEL-HELD"])).toEqual([
      "Caf\u00e9",
      "Card One",
      "CARD-SENTINEL-held",
    ]);
    expect(resolveHeldTexts(held, [])).toEqual([]);
  });

  test("an unheld text or a near-spelling rejects INVALID_ARGUMENT atomically with no detail", () => {
    for (const requested of [["Cafe"], ["Card One", "CARD-SENTINEL-unheld"], ["  "]]) {
      const e = rejection(() => resolveHeldTexts(held, requested));
      expect([e.reason, e.detail, e.version]).toEqual(["INVALID_ARGUMENT", undefined, 0]);
    }
    expect(rejection(() => planClaimAdds(held, [{ deckId: DECK_A, cards: ["Card One", "nope"] }])).reason).toBe("INVALID_ARGUMENT");
  });

  test("planClaimAdds allows empty adds and empty card lists, groups duplicate deckIds in add order, and keeps stored text", () => {
    const empty = planClaimAdds(held, []);
    expect([...empty.textsByDeck.entries()]).toEqual([]);
    expect([...empty.claimedKeys]).toEqual([]);

    const emptyList = planClaimAdds(held, [{ deckId: DECK_A, cards: [] }]);
    expect([...emptyList.textsByDeck.entries()]).toEqual([[DECK_A, []]]);
    expect([...emptyList.claimedKeys]).toEqual([]);

    const planned = planClaimAdds(held, [
      { deckId: DECK_A, cards: ["  card   one "] },
      { deckId: DECK_B, cards: ["CAFE\u0301"] },
      { deckId: DECK_A, cards: ["CARD-SENTINEL-HELD", "card one"] },
    ]);
    expect([...planned.textsByDeck.entries()]).toEqual([
      [DECK_A, ["Card One", "CARD-SENTINEL-held", "Card One"]],
      [DECK_B, ["Caf\u00e9"]],
    ]);
    expect([...planned.claimedKeys].sort()).toEqual(["caf\u00e9", "card one", "card-sentinel-held"]);
  });
});

// U2 (LLD 8 section 3.2; #266 review): startClaim reads the game and writes the claim doc in one transaction, so a
// concurrent deleting marker or deletion conflicts, retries and answers NOT_FOUND without minting a ticket.
class ClaimFakeDb {
  readonly store = new Map<string, unknown>();
  private readonly versions = new Map<string, number>();
  transactionCalls = 0;
  onFirstGameRead: (() => void) | undefined = undefined;

  constructor(initial: Record<string, unknown>) {
    for (const [path, data] of Object.entries(initial)) this.store.set(path, data);
  }

  private write(path: string, data: unknown): void {
    this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
    this.store.set(path, data);
  }

  mutate(path: string, data: unknown): void {
    this.write(path, data);
  }

  doc(path: string) {
    return {
      path,
      get: async () => {
        const data = this.store.get(path);
        const snap = { exists: data !== undefined, data: () => data };
        if (path === gamePath(G) && this.onFirstGameRead !== undefined) {
          const hook = this.onFirstGameRead;
          this.onFirstGameRead = undefined;
          hook();
        }
        return snap;
      },
      set: async (data: unknown) => {
        this.write(path, data);
      },
    };
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    this.transactionCalls += 1;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reads = new Map<string, number>();
      const writes: { path: string; data: unknown }[] = [];
      const tx = {
        get: async (ref: { path: string }) => {
          reads.set(ref.path, this.versions.get(ref.path) ?? 0);
          const data = this.store.get(ref.path);
          const snap = { exists: data !== undefined, data: () => data };
          if (ref.path === gamePath(G) && this.onFirstGameRead !== undefined) {
            const hook = this.onFirstGameRead;
            this.onFirstGameRead = undefined;
            hook();
          }
          return snap;
        },
        set: (ref: { path: string }, data: unknown) => void writes.push({ path: ref.path, data }),
      };
      const out = await fn(tx);
      if ([...reads].some(([path, version]) => (this.versions.get(path) ?? 0) !== version)) continue;
      for (const write of writes) this.write(write.path, write.data);
      return out;
    }
    throw new Error("ABORTED: too much contention");
  }
}

describe("U2 startClaimWrite transaction", () => {
  const OWNER = "host-owner";
  const gameDocPath = gamePath(G);
  const deletingGame = { hostId: OWNER, store: { deleting: { at: 1_000, by: OWNER } } };
  const activeGame = { hostId: OWNER, store: { deleting: null } };

  test("a concurrent deleting marker between read and commit retries and rejects NOT_FOUND with no claim written", async () => {
    const fake = new ClaimFakeDb({ [gameDocPath]: activeGame });
    fake.onFirstGameRead = () => fake.mutate(gameDocPath, deletingGame);
    const result = startClaimWrite(fake as never, { kind: "host", uid: OWNER }, { v: 1, gameId: G }, 1_000);
    await expect(result).rejects.toMatchObject({ reason: "NOT_FOUND", version: 0 });
    expect(fake.transactionCalls).toBe(1);
    expect([...fake.store.keys()].filter((path) => path.startsWith("claims/"))).toEqual([]);
  });

  test("a missing or already deleting game rejects NOT_FOUND and writes no claim", async () => {
    for (const initial of [{}, { [gameDocPath]: deletingGame }]) {
      const fake = new ClaimFakeDb(initial);
      const result = startClaimWrite(fake as never, { kind: "host", uid: OWNER }, { v: 1, gameId: G }, 1_000);
      await expect(result).rejects.toMatchObject({ reason: "NOT_FOUND", version: 0 });
      expect(fake.transactionCalls).toBe(1);
      expect([...fake.store.keys()].filter((path) => path.startsWith("claims/"))).toEqual([]);
    }
  });
});
