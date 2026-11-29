// The limiter's keyed hashes (LLD 5 sections 7.1 and 7.2, API7): HMAC-SHA256 with a secret salt, never the raw value.
// `keyHash` names a counter document (`rateLimits/{kind}_{hash}`); `logHash` is the 12-hex id in a log line, so a log
// line cannot be joined to a counter document (LLD 0 section 9). Both refuse an empty salt: an IPv4 address is a 32-bit
// space, so an unsalted hash is reversible, and a banked privacy claim needs the salt. A missing salt is a deploy bug,
// so the call fails closed instead of writing a weak key.

import { createHmac } from "node:crypto";

const hmac = (salt: string, data: string, chars: number, name: string): string => {
  if (salt === "") throw new Error(`${name} is empty: refusing to write an unsalted hash`);
  return createHmac("sha256", salt).update(data, "utf8").digest("hex").slice(0, chars);
};

/** 32 hex of HMAC-SHA256(salt, `${kind}\0${raw}`): the counter's doc-id suffix. `raw` is a normalized IP, room code, gameId, uid or email. */
export const keyHash = (salt: string, kind: string, raw: string): string => hmac(salt, `${kind}\0${raw}`, 32, "RATE_LIMIT_HASH_SALT");

/** 12 hex of HMAC-SHA256(salt, raw): the `ipHash`/`uidHash` fields of a log line (LLD 5 section 9). */
export const logHash = (salt: string, raw: string): string => hmac(salt, raw, 12, "LOG_HASH_SALT");
