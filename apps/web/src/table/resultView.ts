// The live round result state (#226; LLD 7 section 7.1a, Scene result): the pure projection of `rounds/{resolved}` into the
// felt result card, paired green, owner caption and winner/judge seat ids, plus the #241 result-card lifetime hook shared by
// `Pool` and `TableScene`. Public post-pick fields only: never a pending card, pitch or private view field.
import { useEffect, useState } from "react";
import { RESULT_TOAST_MS } from "../lib/resultToast";

export type ResultDoc = {
  winnerCardId: string;
  winnerId: string;
  judgeId: string;
  green: { text: string | null };
  plays: ReadonlyArray<{ playerId: string; cardId: string; text: string | null }>;
};
export type TableResult = {
  submissionId: string;
  text: string;
  greenText: string;
  ownerName: string | null;
  winnerSeatId: string;
  judgeSeatId: string;
};

/** Maps the round doc to the felt result once the doc exists; absent until then, and redacted text becomes `removed`. */
export function tableResult(doc: ResultDoc | null, names: Readonly<Record<string, string>>, removed: string): TableResult | null {
  if (doc === null) return null;
  const winningPlay = doc.plays.find((p) => p.cardId === doc.winnerCardId) ?? null;
  const ownerId = winningPlay?.playerId ?? null;
  const winnerSeatId = ownerId !== null && names[ownerId] !== undefined ? ownerId : doc.winnerId;
  return {
    submissionId: doc.winnerCardId,
    text: winningPlay?.text ?? removed,
    greenText: doc.green.text ?? removed,
    ownerName: ownerId === null ? null : names[ownerId] ?? null,
    winnerSeatId,
    judgeSeatId: doc.judgeId,
  };
}

/** #241: the result stays drawn RESULT_TOAST_MS after it is first drawn for `resolved` (reconnect and reduced motion too). */
export function useResultExpired(drawn: boolean, resolved: number): boolean {
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!drawn) return;
    const id = setTimeout(() => setExpired(resolved), RESULT_TOAST_MS);
    return () => clearTimeout(id);
  }, [drawn, resolved]);
  return drawn && expired === resolved;
}
