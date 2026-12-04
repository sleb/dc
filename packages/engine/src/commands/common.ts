// The scaffolding every command module shares (LLD 1 section 7): the per-command type, the default effect tail, the
// invalid-payload rejection, a raw field read and the actor's seat. Extracted so a new command row does not copy them.
import type { Command } from "@dc/contracts";
import { reject } from "../errors";
import type { Input } from "../registry";
import type { Handled, Player, Rejection } from "../types";

/** The command variant with `type` narrowed: `CommandSpec<Of<"leave">>` checks the handler against that one shape. */
export type Of<T extends Command["type"]> = Extract<Command, { type: T }>;

/** A fresh default effect tail: no draft or round writes, no envelope redaction, the aggregate changed. */
export const effects = (): Pick<Handled, "draftChanges" | "roundRecords" | "redactEnvelope" | "aggregateChanged"> =>
  ({ draftChanges: [], roundRecords: [], redactEnvelope: false, aggregateChanged: true });

/** A malformed payload (guard 7). */
export const invalid = (): Rejection => reject("INVALID_ARGUMENT");

/** Read one field from a command the registry has not narrowed yet. */
export const field = (cmd: object, key: string): unknown => (cmd as Record<string, unknown>)[key];

/** The actor's seat. Guard 2 has already established that a seat exists for the commands that call this. */
export const seatOf = (i: Input<Command>): Player => i.state.players.find((p) => p.id === i.roles.playerId) as Player;
