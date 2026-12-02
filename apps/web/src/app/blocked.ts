import { VIEW_SCHEMA } from "@dc/contracts";
import { blockApp } from "../session/sessionStore";

/** WC11: read the raw envelope's `schema` before any parse; a newer one (or no readable one) is a hard block. */
export function checkEnvelope(raw: unknown): "schema" | null {
  const schema = typeof raw === "object" && raw !== null ? (raw as { schema?: unknown }).schema : undefined;
  return typeof schema === "number" && schema <= VIEW_SCHEMA ? null : "schema";
}

/** LLD 7 section 3.1: after a denial, `getToken` once; if it throws the browser failed App Check, not rules. */
export async function probeAppCheck(getToken: () => Promise<unknown>): Promise<boolean> {
  try {
    await getToken();
    return true;
  } catch {
    blockApp("appcheck");
    return false;
  }
}
