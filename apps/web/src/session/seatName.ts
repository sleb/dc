// The name in "This device is signed in as {name} in this game" (LLD 7 section 2.4 step 2): one read of the current
// seat's own view. The question must still be asked when the read fails, so every failure is null.
const WAIT_MS = 3_000;

export async function seatName(playerId: string, read: () => Promise<unknown>, wait: (ms: number) => Promise<void>): Promise<string | null> {
  try {
    const doc = await Promise.race([read(), wait(WAIT_MS).then(() => undefined)]);
    const players = (doc as { view?: { players?: unknown } } | undefined)?.view?.players;
    if (!Array.isArray(players)) return null;
    const me = (players as { id?: unknown; name?: unknown }[]).find((p) => p.id === playerId);
    return typeof me?.name === "string" ? me.name : null;
  } catch {
    return null;
  }
}
