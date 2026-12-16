// Typed copy for a rejection body (LLD 7 section 9.4, WC13). A new `ErrorCode` or `detail` in contracts is a compile error here.
import type { DETAIL_BY_CODE, ErrorCode } from "@dc/contracts";
import type { MessageKey } from "../i18n/en";

type DetailOf<C> = C extends keyof typeof DETAIL_BY_CODE ? (typeof DETAIL_BY_CODE)[C][number] : never;
type Copy = { [C in ErrorCode]: { text: MessageKey } & ([DetailOf<C>] extends [never] ? unknown : { details: Record<DetailOf<C>, MessageKey> }) };

const COPY: Copy = {
  NOT_AUTHORIZED: { text: "reject.notAuthorized", details: { sitting_out: "reject.sittingOut", own_card: "reject.ownCard", seat_revoked: "reject.seatRevoked" } },
  WRONG_PHASE: { text: "reject.wrongPhase", details: { finished: "reject.finished" } },
  STALE: { text: "reject.stale" },
  NOT_IN_HAND: { text: "reject.notInHand" },
  ALREADY_SUBMITTED: { text: "reject.alreadySubmitted" },
  ALREADY_TALKED: { text: "reject.alreadyTalked" },
  ROOM_FULL: { text: "reject.roomFull", details: { join_cap: "reject.joinCap" } },
  NAME_TAKEN: { text: "reject.nameTaken" },
  CONTENT_REJECTED: { text: "reject.content", details: { EMPTY: "reject.empty", TOO_LONG: "reject.tooLong", INVALID_CHARS: "reject.invalidChars", PROFANITY: "reject.profanity" } },
  PAUSED: { text: "reject.paused" },
  RATE_LIMITED: { text: "reject.rateLimited" },
  // The bare code is a command's: pick, vote or remove a card. Joining and removing a player have their own copy below.
  NOT_FOUND: { text: "reject.cardGone", details: { seat_replaced: "reject.seatReplaced" } },
  NOT_PLAYABLE: {
    text: "reject.notPlayable",
    details: {
      below_minimum: "reject.minimums", players: "reject.players", minimums: "reject.minimums",
      no_submissions: "reject.noSubmissions", incomplete: "reject.incomplete", no_replacement: "reject.noReplacement",
    },
  },
  INVALID_ARGUMENT: { text: "reject.invalidArgument" },
  VARIANT_UNAVAILABLE: { text: "reject.variant", details: { vote_cap: "reject.voteCap" } },
};

/** `reason` and `detail` are any string (a newer server): an unknown reason is generic, an unknown detail is its code's copy. */
export function errorCopy(reason: string, detail?: string, context?: "join" | "removeCard" | "removePlayer" | "reissue"): MessageKey {
  if (!Object.hasOwn(COPY, reason)) return "error.generic";
  if (reason === "NOT_FOUND" && detail === undefined) {
    if (context === "join") return "reject.joinNotFound";
    if (context === "removePlayer") return "reject.playerGone";
    if (context === "reissue") return "reject.reissueNotFound";
  }
  if (context === "removeCard" && reason === "NOT_PLAYABLE" && (detail === "minimums" || detail === "below_minimum")) return "reject.removeCardMinimums";
  const copy: { text: MessageKey; details?: Record<string, MessageKey> } = COPY[reason as ErrorCode];
  return detail !== undefined && copy.details && Object.hasOwn(copy.details, detail) ? copy.details[detail]! : copy.text;
}
