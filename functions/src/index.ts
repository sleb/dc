import { PingRequestSchema as PingRequest, PingResponseSchema as PingResponse } from "@dc/contracts";
import { defineCallable, RT } from "./api/callable";
import { noLimits } from "./api/limits";

// Every name exported here is also in exports.json (check-bundle), except the emulator-only names of
// exports.emulator.json, which are `undefined` outside the Functions emulator and so never deploy (#33).

// `ping` (LLD 5 section 3.1): proves the Node bundle, the runtime options and the wrapper's pipeline on the deployed runtime.
// Since #40 it carries the small probe shape (no secrets): it has no bucket and must not need a limiter salt.
export const ping = defineCallable({
  name: "ping",
  input: PingRequest,
  output: PingResponse,
  allow: ["guest"],
  limits: noLimits,
  runtime: RT.probe,
  handler: () => Promise.resolve({ ok: true as const, node: process.version }),
});

// `command` (LLD 5 section 6, #40): every in-game command; the deploy shape of section 3.2 and both limiter salts.
export { command } from "./command";
// The deck library callables (LLD 8 sections 3.1, 3.2 and 4, #265 and #266): `saveCard`, `editDeck` and the three claim
// callables, all on the host shape.
export { claimCards, editDeck, previewClaim, saveCard, startClaim } from "./deck";
export { createGame, hostProfile, listGamesByHost, signOutEverywhere } from "./identity/host";
export { joinGame, lobbyInfo } from "./identity/join";
export { rejoin } from "./identity/rejoin";
export { reissueRejoinLink } from "./identity/reissue";
export { identityOutbox } from "./identity/revoke";
export { deleteGame, deletionRunner } from "./identity/delete";
export { spectate } from "./identity/spectate";
export { beforeEmailSent } from "./api/emailGuard";
export { gate } from "./gate";
export { storeHarness } from "./harness/store";
