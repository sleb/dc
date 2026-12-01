import { expect, test } from "bun:test";
import { CONTRACT_V, RejectionSchema, SignOutEverywhereResponseSchema } from "@dc/contracts";
import { authAdmin, hostSession } from "./support";

// H12 (LLD 5 section 3.1, LLD 4 section 3.2): signOutEverywhere is host-only and `{ok:true}`, twice idempotent, and the
// 6th call in the hour is RATE_LIMITED (`signout_uid` is 5). The Phase 0 spike proved the Auth emulator supports
// `revokeRefreshTokens` and advances `tokensValidAfterTime`, so this row is asserted rather than deferred.

test("H12 signOutEverywhere is idempotent, revokes, and denies the 6th call", async () => {
  const host = await hostSession();
  const before = await authAdmin.getUser(host.uid);
  // `tokensValidAfterTime` has one-second resolution; a later revocation must be observably later.
  await new Promise((r) => setTimeout(r, 1100));

  const first = SignOutEverywhereResponseSchema.parse(await host.call("signOutEverywhere", { v: CONTRACT_V }));
  expect(first).toEqual({ ok: true, sv: CONTRACT_V });
  const after = await authAdmin.getUser(host.uid);
  expect(after.tokensValidAfterTime).toBeDefined();
  expect(after.tokensValidAfterTime).not.toBe(before.tokensValidAfterTime);

  const second = SignOutEverywhereResponseSchema.parse(await host.call("signOutEverywhere", { v: CONTRACT_V }));
  expect(second).toEqual({ ok: true, sv: CONTRACT_V });

  // Calls 3 to 5 still pass; the 6th is over the bucket.
  for (let i = 0; i < 3; i += 1) await host.call("signOutEverywhere", { v: CONTRACT_V });
  const sixth = RejectionSchema.parse(await host.call("signOutEverywhere", { v: CONTRACT_V }));
  expect(sixth).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0 });
  expect(sixth.retryAfterMs).toBeGreaterThan(0);
});
