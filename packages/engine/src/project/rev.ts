// The revision of the projector's output (LLD 2 8.2). Bump it with any change that alters a view for the same state, and pin the new golden fingerprint in
// `privacy-test/rev-pins.json` in the same change: `privacy-test/rev.test.ts` fails on a changed corpus without a bump and on a bump without a pin. Only ever increases.
export const PROJECTOR_REV = 3;
// #28: you.turn (LLD 2 section 4.4). Precedence: LOBBY, over, writing/ready, paused, sit_out, then judge or submission.
// #123: JUDGING non-judges are `judge_wait` (not `wait`), so a client can tell waiting-on-the-judge apart from others still submitting.
