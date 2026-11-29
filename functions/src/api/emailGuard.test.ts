import { describe, expect, test } from "bun:test";
import { HttpsError } from "firebase-functions/v2/https";
import type { LogFields } from "../log";
import { emailGuardHandler } from "./emailGuard";
import { reject } from "./reject";

// H6 (LLD 5 section 8.1, LLD 4 section 3.3): `beforeEmailSent` fails open on infrastructure errors, closed only on the
// cap, and never reads or logs the recipient. The event's `data` carries the user record (and its email); the handler's
// signature takes only `ipAddress`, so the address is not reachable from the code path at all.

const event = (over: Record<string, unknown> = {}) => ({ ipAddress: "203.0.113.7", ...over });
const reasonOf = async (p: Promise<unknown>): Promise<{ code?: string; message?: string } | null> => p.then(() => null, (e: unknown) => e as { code?: string; message?: string });

describe("H6 emailGuardHandler", () => {
  test("H6 under the cap the send is allowed", async () => {
    const seen: string[] = [];
    const guard = emailGuardHandler({ consume: async (ip) => void seen.push(ip), log: () => undefined });
    await guard(event());
    expect(seen).toEqual(["203.0.113.7"]);
  });

  test("H6 a cap hit is resource-exhausted/LIMIT_REACHED, the one failure that blocks the send", async () => {
    const guard = emailGuardHandler({ consume: async () => void (() => { throw reject("RATE_LIMITED", undefined, 1000); })(), log: () => undefined });
    const err = await reasonOf(guard(event()));
    expect(err).toBeInstanceOf(HttpsError);
    expect(err?.code).toBe("resource-exhausted");
    expect(err?.message).toBe("LIMIT_REACHED");
  });

  test("H6 a limiter/salt/Firestore throw allows the send and logs email.guard.error", async () => {
    const lines: LogFields[] = [];
    const guard = emailGuardHandler({ consume: async () => { throw new Error("RATE_LIMIT_HASH_SALT is empty"); }, log: (f) => void lines.push(f) });
    await guard(event());
    expect(lines).toEqual([{ event: "email.guard.error" }]);
  });

  test("H6 a throwing log sink still allows the send", async () => {
    const guard = emailGuardHandler({ consume: async () => { throw new Error("firestore down"); }, log: () => { throw new Error("log down"); } });
    await expect(guard(event())).resolves.toBeUndefined();
  });

  test("H6 the recipient address is never read or logged", async () => {
    const lines: LogFields[] = [];
    const seen: string[] = [];
    const guard = emailGuardHandler({ consume: async (ip) => void seen.push(ip), log: (f) => void lines.push(f) });
    await guard(event({ data: { email: "EMAIL-SENTINEL-recipient", displayName: "NAME-SENTINEL" } }));
    // The handler hands the limiter the IP only; nothing it logs names the user record.
    expect(seen).toEqual(["203.0.113.7"]);
    expect(JSON.stringify(lines)).not.toContain("EMAIL-SENTINEL");
    expect(JSON.stringify(lines)).not.toContain("NAME-SENTINEL");
  });
});
