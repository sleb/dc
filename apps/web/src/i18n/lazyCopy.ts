// Copy read only by lazy routes (LLD 7 sections 7.5, 7.2 and 10.1, #165): the host console and History own these strings, so they
// live in this module (shared by both lazy chunks) rather than in `en.ts`, and a route no first paint needs does not spend the
// entry budget. Same keys and same words as `en.ts` otherwise carries.
import { format } from "./t";

const COPY = {
  "host.waiting": "Waiting on: {names}",
  "host.playability": "{n} players. {red} red cards in play. {green} green cards from the pack. Target {target}.",
  "host.targetFixed": "Score target {n} is fixed for this game.",
  "host.cardsOnTable": "Cards on the table",
  "host.reveal": "Reveal what's in",
  "host.passJudging": "Pass judging",
  "host.passTitle": "Pass judging?",
  "host.passBody": "The next player judges using the same cards. If they played a card, it returns to their hand.",
  "host.endGame": "End game",
  "host.endTitle": "End this game?",
  "host.endBody": "The game ends for everyone now.",
  "host.deleteGame": "Delete game...",
  "host.deleteTitle": "Delete this game?",
  "host.deleteBody": "Permanently removes the game and its history for everyone. Backups may keep it for up to 14 days.",
  "host.deleteCode": "Type the room code to confirm.",
  "host.deleteAction": "Delete game",
  "host.deleting": "Deleting the game...",
  "host.reissueLink": "Reissue link for {name}",
  "host.reissueTitle": "Reissue link for {name}",
  "host.reissueBody": "The old link stops working. You'll get the new link to send. You'll be able to see it, so only do this for someone who asked.",
  "host.reissueAction": "Reissue link",
  "host.reissueNew": "New link for {name}",
  "host.copyLink": "Copy link",
  "host.removeCard": "Remove card \"{text}\"",
  "host.removeCardTitle": "Remove \"{text}\"?",
  "host.removeCardBody": "The card leaves the game for everyone.",
  "host.removeCardAction": "Remove card",
} as const;

/** Lazy routes' `t()`: same shape and format, their own catalogue. */
export const h = (key: keyof typeof COPY, params?: Record<string, string | number>): string => format(COPY[key], params);
