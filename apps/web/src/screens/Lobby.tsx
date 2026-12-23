import type { GameViewLoose } from "@dc/contracts";
import { lazy, Suspense, useState } from "react";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Note, Screen } from "../ui/kit";
import { PitchSwitch } from "../ui/PitchSwitch";
import { SceneHeading } from "../ui/SceneHeading";
import { SlotStatus, useLocked, useSend } from "./commandUi";
import { CHIP, packText, SettingsChips } from "./SettingsChips";

const ShareSheet = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.ShareSheet })));
const Confirm = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.Confirm })));

/** The Engine's minimum to start (gameplay.md); the server refuses below it whatever the client shows. */
const MIN_PLAYERS = 3;
const TARGETS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
type LiveView = Extract<GameViewLoose, { kind: "live" }>;

/** A player's lobby, or the host-audience lobby of a host who left their seat (LLD 7 sections 7.1 and 7.2). The host gets
 * editable settings plus one static pack chip and a sticky confirm bar (need-more, slot statuses, error and Start, #233); a
 * seated player gets the shared read-only settings chip row and the waiting note. The Players roster stays host-only. */
export function Lobby() {
  const view = useGame((s) => s.view) as LiveView;
  const game = useGameSession();
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const { send, error } = useSend();
  const hostLocked = useLocked("host");
  const startLocked = useLocked("lifecycle");

  const seated = view.players.filter((p) => p.status !== "left" && p.status !== "removed");
  const player = view.audience === "player" ? view.you : null;
  const isHost = view.audience === "host" || (player?.isHost ?? false);
  const roomCode = view.audience === "player" ? view.you.roomCode : view.audience === "host" ? view.host.roomCode : "";
  const short = MIN_PLAYERS - seated.length;

  return (
    <Screen id="lobby">
      <SceneHeading screen="lobby" title={t("scene.lobby")} subtitle={t("scene.lobbySub", { code: roomCode })} />
      <Button look="ghost" className="self-start" onClick={() => setSharing(true)}>{t("lobby.share")}</Button>
      {isHost ? (
        <>
          <ul aria-label={t("lobby.players")} className="flex flex-col gap-2">
            {seated.map((p) => (
              <li key={p.id} className="flex min-h-11 items-center gap-2">
                <span data-name className="grow break-all">{p.name}</span>
                {player && p.id === player.playerId && <span className="text-sm text-muted">{t("lobby.you")}</span>}
                {p.isHost && <span className="text-sm text-muted">{t("lobby.host")}</span>}
                {p.id !== player?.playerId && (
                  <Button look="danger" disabled={hostLocked} aria-label={t("lobby.removeName", { name: p.name })} onClick={() => setRemoving({ id: p.id, name: p.name })}>
                    {t("lobby.remove")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span>{t("settings.target")}</span>
            <select
              value={view.settings.targetOverride ?? ""}
              disabled={hostLocked || view.targetFrozen}
              onChange={(e) => void send("updateSettings", { patch: { targetOverride: e.target.value ? Number(e.target.value) : null } })}
              className="min-h-11 rounded-lg border border-muted bg-bg px-3"
            >
              <option value="">{t("settings.targetAuto")} ({view.target})</option>
              {TARGETS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span>{t("settings.profanity")}</span>
            <input type="checkbox" className="size-6" checked={view.settings.profanity === "on"} disabled={hostLocked} onChange={(e) => void send("updateSettings", { patch: e.target.checked ? { profanity: "on", pack: "family" } : { profanity: "off" } })} />
          </label>
          <PitchSwitch variants={view.settings.variants} disabled={hostLocked} send={send} />
          <span data-pack-chip className={CHIP}>{packText(view.settings.pack)}</span>
          <div data-confirm-region className="sticky bottom-0 mt-auto flex flex-col gap-2 bg-bg pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
            {short > 0 && <p>{t("lobby.needMore", { n: short })}</p>}
            <SlotStatus slot="host" />
            {error}
            <SlotStatus slot="lifecycle" />
            <div data-confirm-bar className="flex flex-col gap-2">
              <Button disabled={startLocked || short > 0} onClick={() => void send("startGame", {})}>{t("lobby.start")}</Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <SettingsChips view={view} />
          <Note>{t("lobby.waiting")}</Note>
        </>
      )}
      {sharing && <Suspense fallback={null}><ShareSheet gameId={game.gameId} roomCode={roomCode} onClose={() => setSharing(false)} /></Suspense>}
      {removing && (
        <Suspense fallback={null}>
          <Confirm
            title={t("lobby.removeName", { name: removing.name })}
            body={t("lobby.removeBody")}
            action={t("lobby.remove")}
            onConfirm={() => void send("removePlayer", { playerId: removing.id })}
            onClose={() => setRemoving(null)}
          />
        </Suspense>
      )}
    </Screen>
  );
}
