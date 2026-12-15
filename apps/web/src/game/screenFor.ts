// The only place that reads view enums to choose a screen (LLD 7 section 7.1).
import type { GameViewLoose } from "@dc/contracts";

export type ScreenKey =
  | "departed" | "board" | "lobby" | "write" | "ready" | "hand" | "submitted" | "judgeReveal" | "judgeWait" | "judgingWait" | "sitOut" | "paused" | "over" | "unknown";

/** How a screen is drawn (LLD 7 section 7.2): inside the table scene, as a full-screen page, or beside the table only with a view. */
export type ScreenMode = "table" | "page" | "board-if-view";
/** One map for all 14 keys: `table` draws the scene, `page` has no table, and the Board draws one only when there is a live view. */
export const SCREEN_MAP: Record<ScreenKey, ScreenMode> = {
  departed: "page", unknown: "page", board: "board-if-view",
  lobby: "table", write: "table", ready: "table", hand: "table", submitted: "table",
  judgeReveal: "table", judgeWait: "table", judgingWait: "table", sitOut: "table", paused: "table", over: "table",
};

export function screenFor(v: GameViewLoose): ScreenKey {
  if (v.audience === "departed") return "departed";
  // A host who left the seat keeps the lobby and its controls while the game is still in LOBBY (LLD 7 section 7.1).
  if (v.audience === "host" && v.phase === "LOBBY") return "lobby";
  if (v.audience !== "player") return "board"; // a spectator, or a host with no seat after the lobby
  switch (v.you.turn) {
    case "lobby": return "lobby";
    case "write": return "write";
    case "ready": return "ready";
    case "submit": return "hand";
    case "submitted": return "submitted";
    case "judge": return "judgeReveal";
    case "judge_wait": return "judgingWait";
    case "wait": return v.you.isJudge ? "judgeWait" : "judgingWait";
    case "sit_out": return "sitOut";
    case "paused": return "paused";
    case "over": return "over";
    default: return "unknown"; // WC11: "Update needed"
  }
}
