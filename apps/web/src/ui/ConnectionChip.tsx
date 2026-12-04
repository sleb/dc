import type { ConnState } from "../game/viewReducer";
import type { MessageKey } from "../i18n/en";
import { t } from "../i18n/t";

// Nothing while live, nor before the first view (LLD 7 sections 7.3, 10.3).
const LABEL: Partial<Record<ConnState, MessageKey>> = { saved: "conn.saved", offline: "conn.offline", reconnecting: "conn.reconnecting" };

export function ConnectionChip({ conn }: { conn: ConnState }) {
  const key = LABEL[conn];
  return key ? (
    <p role="status" className="inline-block rounded-full border px-3 py-1 text-sm">
      {t(key)}
    </p>
  ) : null;
}
