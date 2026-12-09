// The only place that reads view enums to choose a screen (LLD 7 section 7.1).
import type { GameViewLoose } from "@dc/contracts";

export type ScreenKey =
  | "departed" | "board" | "lobby" | "write" | "ready" | "hand" | "submitted" | "judgeReveal" | "judgeWait" | "judgingWait" | "sitOut" | "paused" | "over" | "unknown";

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
