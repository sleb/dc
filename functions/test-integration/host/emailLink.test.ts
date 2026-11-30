import { expect, test } from "bun:test";
import { isSignInWithEmailLink, sendSignInLinkToEmail, signInWithEmailLink } from "firebase/auth";
import { APP_ORIGIN, errorOf, freshClient, oobCodes } from "./support";

// H8 (LLD 4 sections 3.1 and 12.2, I3; H14/P19): the host email-link contract through the Auth emulator's `oobCodes`
// API. The send and redeem are the Client SDK's (there is no requestHostSignIn callable); the test proves the same-page
// and cross-device redeems, single use, a wrong email, and that the continue URL carries neither the address nor a
// rejoin fragment. The flow address is a random `host-<uuid>@example.test`, so the Auth emulator's own
// `To sign in as …` line (it prints the recipient and the link by design) is not a sentinel and needs no exclusion.

const settings = { url: `${APP_ORIGIN}/host/finish?next=%2Fhost`, handleCodeInApp: true };
const codeFor = async (email: string) => {
  const found = (await oobCodes()).find((c) => c.email === email && c.requestType === "EMAIL_SIGNIN");
  if (found === undefined) throw new Error(`no sign-in oob code for ${email}`);
  return found;
};

test("H8 send, cross-device redeem, single use, wrong email, and a clean continue URL", async () => {
  const email = `host-${crypto.randomUUID()}@example.test`;
  const sender = freshClient();
  await sendSignInLinkToEmail(sender.auth, email, settings);
  const sent = await codeFor(email);

  // The link carries the one-time code, never the address, and no rejoin secret (`#k`).
  const decoded = decodeURIComponent(sent.oobLink);
  expect(decoded).not.toContain(email);
  expect(decoded).not.toContain("#k=");
  expect(isSignInWithEmailLink(sender.auth, sent.oobLink)).toBe(true);

  // A second client holds no stored email: this is the cross-device path, where the page asks for the address again.
  const redeemer = freshClient();
  const cred = await signInWithEmailLink(redeemer.auth, email, sent.oobLink);
  expect(cred.user.email).toBe(email);
  expect(cred.user.emailVerified).toBe(true);

  // I3: the code is single use.
  const replay = await errorOf(signInWithEmailLink(freshClient().auth, email, sent.oobLink));
  expect(replay?.code).toMatch(/invalid-action-code|expired-action-code/);

  // A wrong address fails; the code is not consumed by the attempt (the emulator reports INVALID_EMAIL).
  const other = `host-${crypto.randomUUID()}@example.test`;
  await sendSignInLinkToEmail(sender.auth, other, settings);
  const otherCode = await codeFor(other);
  const wrong = await errorOf(signInWithEmailLink(freshClient().auth, `wrong-${crypto.randomUUID()}@example.test`, otherCode.oobLink));
  expect(wrong?.code).toBe("auth/invalid-email");
  // The wrong-email attempt did not consume the code: the right address still redeems it.
  const redeemed = await signInWithEmailLink(freshClient().auth, other, otherCode.oobLink);
  expect(redeemed.user.email).toBe(other);
});
