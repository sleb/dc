// The leave notice (#126, LLD 7 sections 7.1, 7.4 and 9.2): "<name> left; their card was withdrawn", or the plain left and
// removed variants, for each player who left the open round. Shown to the remaining players, the host and spectators until
// dismissed or the round changes. The one LiveRegion announces it (announce.ts); this toast is not a second live region.
// Dismissal is kept in the registry's `seenDepartures`, so a reload does not bring it back; it is hidden until that read
// settles, like the result toast.
import { useEffect, useState } from "react";
import { useServices } from "../app/services";
import { departureLines } from "../game/departures";
import { useGame } from "../game/GameSession";
import { Toast } from "../ui/Toast";

export function DepartureNotice({ gameId }: { gameId: string }) {
  const services = useServices();
  const view = useGame((s) => s.view);
  const [seen, setSeen] = useState<ReadonlySet<string> | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    let stale = false;
    setSeen(null);
    void services.registry.getGame(gameId).then(
      (record) => !stale && setSeen(new Set(record?.seenDepartures ?? [])),
      () => !stale && setSeen(new Set()),
    );
    return () => void (stale = true);
  }, [services, gameId]);

  if (seen === null) return null;
  const pending = departureLines(view).filter((d) => !seen.has(d.id) && !dismissed.has(d.id));
  if (pending.length === 0) return null;
  const dismiss = (id: string) => {
    setDismissed((s) => new Set([...s, id]));
    void services.registry.markSeenDeparture(gameId, id).catch(() => {});
  };
  return (
    <div data-departure-notices className="mx-auto flex w-full max-w-xl flex-col gap-2 px-4">
      {pending.map((d) => (
        <div key={d.id} data-departure-notice>
          <Toast announced onDismiss={() => dismiss(d.id)}>{d.line}</Toast>
        </div>
      ))}
    </div>
  );
}
