import { expect, test } from "bun:test";
import { CONTRACT_V, HostProfileResponseSchema } from "@dc/contracts";
import { db, hostSession } from "./support";

// H9 (LLD 4 section 3.2): `hostProfile`, `createGame` and `listGamesByHost` all call `ensureHostProfile`; each creates
// `hosts/{uid}` exactly once as `{schema: 1, createdAt}` with no email, and every call returns the original stamp.

const profileOf = async (uid: string) => (await db.doc(`hosts/${uid}`).get()).data();

test("H9 hostProfile creates hosts/{uid} once and returns {hostId, createdAt}", async () => {
  const host = await hostSession();
  const first = HostProfileResponseSchema.parse(await host.call("hostProfile", { v: CONTRACT_V }));
  expect(first).toMatchObject({ ok: true, hostId: host.uid, sv: CONTRACT_V });
  if (!first.ok) throw new Error("unreachable");
  expect(await profileOf(host.uid)).toEqual({ schema: 1, createdAt: first.createdAt });
  // No email is copied into the profile (Auth owns it).
  expect(await profileOf(host.uid)).not.toHaveProperty("email");

  const again = HostProfileResponseSchema.parse(await host.call("hostProfile", { v: CONTRACT_V }));
  expect(again.ok && again.createdAt).toBe(first.createdAt);
  expect(await profileOf(host.uid)).toEqual({ schema: 1, createdAt: first.createdAt });
});

test("H9 concurrent first hostProfile calls create one profile and agree on createdAt", async () => {
  const host = await hostSession();
  const [one, two] = await Promise.all([host.call("hostProfile", { v: CONTRACT_V }), host.call("hostProfile", { v: CONTRACT_V })]);
  const a = HostProfileResponseSchema.parse(one);
  const b = HostProfileResponseSchema.parse(two);
  expect(a.ok && b.ok && a.createdAt === b.createdAt).toBe(true);
  if (!a.ok) throw new Error("unreachable");
  expect(await profileOf(host.uid)).toEqual({ schema: 1, createdAt: a.createdAt });
});

test("H9 createGame and listGamesByHost create the profile too, and keep the same createdAt", async () => {
  const created = await hostSession();
  const create = await created.call("createGame", { v: CONTRACT_V, idempotencyKey: crypto.randomUUID(), hostName: "HOST-SENTINEL-profile" });
  expect(create).toMatchObject({ ok: true });
  const afterCreate = await profileOf(created.uid);
  expect(afterCreate).toMatchObject({ schema: 1 });
  const createdAt = (afterCreate as { createdAt: number }).createdAt;

  await created.call("listGamesByHost", { v: CONTRACT_V });
  expect(await profileOf(created.uid)).toEqual({ schema: 1, createdAt });

  const listed = await hostSession();
  await listed.call("listGamesByHost", { v: CONTRACT_V });
  const afterList = await profileOf(listed.uid);
  expect(afterList).toMatchObject({ schema: 1 });
  expect(Object.keys(afterList as Record<string, unknown>).sort()).toEqual(["createdAt", "schema"]);
});
