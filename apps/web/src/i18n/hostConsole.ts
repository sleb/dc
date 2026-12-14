// The host console's copy (LLD 7 sections 7.5 and 10.1, #165): it lives with the lazy `HostConsole` chunk, not in `en.ts`, so the
// words of a route no first paint needs stay out of the entry budget. Same keys and same words as `en.ts` would carry.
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
} as const;

/** The host console's `t()`: same shape, its own catalogue. */
export const h = (key: keyof typeof COPY, params?: Record<string, string | number>): string => format(COPY[key], params);
