// The only place that reads view enums to choose a screen (LLD 7 section 7.1).
import type { GameViewLoose } from "@dc/contracts";

export type ScreenKey =
  | "departed" | "board" | "lobby" | "write" | "ready" | "hand" | "submitted" | "judgeReveal" | "judgeWait" | "judgingWait" | "sitOut" | "paused" | "over" | "unknown";

export function screenFor(v: GameViewLoose): ScreenKey {
  if (v.audience === "departed") return "departed";
  if (v.audience !== "player") return "board"; // a spectator, or a host with no seat
  switch (v.you.turn) {
    case "lobby": return "lobby";
    case "write": return "write";
    case "ready": return "ready";
    case "submit": return "hand";
    case "submitted": return "submitted";
    case "judge": return "judgeReveal";
    case "wait": return v.you.isJudge ? "judgeWait" : "judgingWait";
    case "sit_out": return "sitOut";
    case "paused": return "paused";
    case "over": return "over";
    default: return "unknown"; // WC11: "Update needed"
  }
}
