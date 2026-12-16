// #167: table talk (LLD 1 3.2, 7.1, 7.2, 8.3, 8.5): setTableTalk, one emote per player per round/epoch.
import { TALK_EMOTES } from "@dc/contracts";
import { reject } from "../errors";
import type { CommandSpec } from "../registry";
import type { TalkEmoteId } from "../types";
import { effects, field, invalid, seatOf } from "./common";
import type { Of } from "./common";

const ALLOWED_KEYS = new Set(["type", "emote", "expectedVersion"]);
const isEmote = (v: unknown): v is TalkEmoteId => typeof v === "string" && (TALK_EMOTES as readonly string[]).includes(v);

/**
 * Any seated, non-departed player in an unpaused WRITING or PLAYING game may emote once per round/epoch. The aggregate
 * stores `Player.talk`; it emits no event (the EventDoc carries `events: []`, like `markReminded`), is not stale-checked
 * and ignores `expectedVersion`. A second emote before the next `openRound` or eviction is `ALREADY_TALKED` with no detail.
 */
export const setTableTalk: CommandSpec<Of<"setTableTalk">> = {
  type: "setTableTalk",
  phases: ["WRITING", "PLAYING"],
  needsPlay: true,
  actor: (i) => i.roles.playerId !== null,
  // Guard 4 beyond `phases`: WRITING can be paused too (fewer than 3 seated); PLAYING is covered by needsPlay at guard 5.
  phase: (i) => (i.state.phase === "WRITING" && i.state.paused ? reject("PAUSED") : null),
  payload: (i) => {
    const keys = Object.keys(i.cmd);
    if (!keys.every((k) => ALLOWED_KEYS.has(k))) return invalid();
    return isEmote(field(i.cmd, "emote")) ? null : invalid();
  },
  preconditions: (i) => (seatOf(i).talk === undefined ? null : reject("ALREADY_TALKED")),
  handle: (i) => {
    const me = seatOf(i);
    const players = i.state.players.map((p) => (p.id === me.id ? { ...p, talk: i.cmd.emote } : p));
    return { ...effects(), state: { ...i.state, players }, events: [] };
  },
};
