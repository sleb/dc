import { describe, expect, test } from "bun:test";
import { RejectionError } from "../api/reject";
import type { CommandInput, CommandOutcome, Deps } from "../store";
import { deleteGameBody } from "./delete";
import type { DeleteGameSeam } from "./delete";

// V10 (LLD 5 sections 3.1 and 3.3, LLD 4 section 6.4; ID12, API15): the deleteGame body is `{ok:true, deleting:true}` for
// phase 0, the store's `NOT_FOUND` passes through as a rejection body (never `replay:true`), and a host session older than
// `tokensValidAfterTime` is refused before `runCommand`.

const GAME = "g".repeat(20);
const NOW = 1_000;
const DEPS: Deps = { clock: () => NOW, newSeed: () => "s", mintId: () => "c_aaaaaaaaaa" };

function seam(out: CommandOutcome, over: { validAfter?: string } = {}): { seam: DeleteGameSeam; calls: CommandInput[] } {
  const calls: CommandInput[] = [];
  return {
    calls,
    seam: {
      run: async (_db, _d, i) => {
        calls.push(i);
        return out;
      },
      db: () => ({}) as never,
      hostSession: async () => (over.validAfter === undefined ? {} : { tokensValidAfterTime: over.validAfter }),
    },
  };
}

const reason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof RejectionError ? `${e.reason}:${e.version}` : `other:${String(e)}`;
  }
};

describe("V10 deleteGame body", () => {
  const input = { v: 1, gameId: GAME, idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } as const;

  test("phase 0 answers deleting:true and carries no replay field", async () => {
    const { seam: s } = seam({ kind: "deleting" });
    const body = await deleteGameBody(s, input, { uid: "host", authTime: 10_000 }, DEPS);
    expect(body).toEqual({ ok: true, deleting: true });
    expect(JSON.stringify(body)).not.toContain("replay");
  });

  test("the store's NOT_FOUND passes through as the rejection body, version 0", async () => {
    const { seam: s } = seam({ kind: "rejected", rejection: { code: "NOT_FOUND" }, version: 0 });
    const p = deleteGameBody(s, input, { uid: "host", authTime: 10_000 }, DEPS);
    expect(await reason(p)).toBe("NOT_FOUND:0");
  });

  test("a host session older than tokensValidAfterTime is NOT_AUTHORIZED before the store runs", async () => {
    const { seam: s, calls } = seam({ kind: "deleting" }, { validAfter: new Date(10_000 * 1000).toISOString() });
    expect(await reason(deleteGameBody(s, input, { uid: "host", authTime: 9_000 }, DEPS))).toBe("NOT_AUTHORIZED:0");
    expect(calls).toEqual([]);
  });

  test("a session exactly at the boundary is live; one a second older is refused", async () => {
    const validAfter = new Date(10_000 * 1000).toISOString();
    const { seam: ok } = seam({ kind: "deleting" }, { validAfter });
    expect(await deleteGameBody(ok, input, { uid: "host", authTime: 10_000 }, DEPS)).toEqual({ ok: true, deleting: true });
    const { seam: older } = seam({ kind: "deleting" }, { validAfter });
    expect(await reason(deleteGameBody(older, input, { uid: "host", authTime: 9_999 }, DEPS))).toBe("NOT_AUTHORIZED:0");
  });

  test("a replay of a key this host already spent is NOT_FOUND, never a success", async () => {
    // `idemId` does not include the command type, so a key already spent on any command for this game reaches
    // planCommand's replay branch (`kind: "accepted"`, `replay: true`). A deleteGame must never replay another
    // command's outcome: it answers the Store's NOT_FOUND body like a repeat (LLD 5 3.1, API15).
    const { seam: s, calls } = seam({ kind: "accepted", version: 1, view: null, replay: true });
    expect(await reason(deleteGameBody(s, input, { uid: "host", authTime: 10_000 }, DEPS))).toBe("NOT_FOUND:0");
    expect(calls).toHaveLength(1);
  });

  test("a host whose Auth user is gone is a refused session, not internal", async () => {
    const { seam: s, calls } = seam({ kind: "deleting" });
    const gone: DeleteGameSeam = {
      ...s,
      hostSession: async () => {
        throw Object.assign(new Error("no user record"), { code: "auth/user-not-found" });
      },
    };
    expect(await reason(deleteGameBody(gone, input, { uid: "host", authTime: 10_000 }, DEPS))).toBe("NOT_AUTHORIZED:0");
    expect(calls).toEqual([]);
    // Any other Auth failure is still the call's failure, not a refusal.
    const broken: DeleteGameSeam = {
      ...s,
      hostSession: async () => {
        throw Object.assign(new Error("auth backend down"), { code: "auth/internal-error" });
      },
    };
    expect(await reason(deleteGameBody(broken, input, { uid: "host", authTime: 10_000 }, DEPS))).toMatch(/^other:/);
  });

  test("it runs the deleteGame command with the caller's uid and the wire key", async () => {
    const { seam: s, calls } = seam({ kind: "deleting" });
    await deleteGameBody(s, input, { uid: "host", authTime: 10_000 }, DEPS);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ gameId: GAME, cmd: { type: "deleteGame" }, actor: { kind: "user", uid: "host" }, idemKey: input.idempotencyKey });
  });
});
