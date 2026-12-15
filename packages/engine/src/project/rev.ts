// The revision of the projector's output (LLD 2 8.2). Bump it with any change that alters a view for the same state, and pin the new golden fingerprint in
// `privacy-test/rev-pins.json` in the same change: `privacy-test/rev.test.ts` fails on a changed corpus without a bump and on a bump without a pin. Only ever increases.
export const PROJECTOR_REV = 7;
// #123: JUDGING non-judges are `judge_wait` (not `wait`), so a client can tell waiting-on-the-judge apart from others still submitting.
// #126: players[].departure (who left mid-game, the round, and whether their card was withdrawn), after cardsLeft.
// #129: pause ({cause, needed} or null, why the game is paused), right after paused.
// #132: players[].progress ({saved, target} counts while writing, or null), after departure.
// #167: players[].talk (the live emote id, or null), after progress, at PROJECTOR_REV 7.
