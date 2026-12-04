// Shared ids and names for the emulator suites (LLD 3 sections 2.4 and 10.1, #37): the shapes production uses, generated the same way.
// Catalogue fixtures and the crafted-state helper both import them; nothing here touches Firestore.
import { randomBytes } from "node:crypto";
import { pid } from "../../../src/store/test-support";

export { pid };

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const CODE = "BCDFGHJKLMNPQRSTVWXZ";

/** A 20-character id, the shape of a Firestore auto-id (GameIdSchema). */
export const newGameId = (): string => [...randomBytes(20)].map((b) => ALNUM[b % ALNUM.length]).join("");
export const newRoomCode = (): string => [...randomBytes(4)].map((b) => CODE[b % CODE.length]).join("");
export const seatUid = (gameId: string, playerId: string): string => `seat:${gameId}:${playerId}`;
export const newKey = (): string => crypto.randomUUID();
export const HOST_NAME = "NAME-SENTINEL-host";