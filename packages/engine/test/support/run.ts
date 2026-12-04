// The actor and command helpers every Engine test repeats: the registry's command cast and the standard seat map
// (seat 0 is the host; seat n is player n). Lobby and delete-game tests keep their own seat maps because there seat 0
// is deliberately not the host.
import type { Command } from "@dc/contracts";
import type { Actor } from "../../src/types";
import { GAME_ID, HOST_UID, pid, seatUidOf, userActor } from "./factories";

export const cmd = (c: object): Command => c as unknown as Command;

export const host: Actor = userActor(HOST_UID);

export const seat = (n: number): Actor => userActor(n === 0 ? HOST_UID : seatUidOf(GAME_ID, pid(n)));
