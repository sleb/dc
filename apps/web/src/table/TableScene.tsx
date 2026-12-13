import type { ReactNode } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { TableContext } from "../ui/TableContext";
import { Seat } from "./Seat";
import { selectTable } from "./selectTable";
import { layoutFor, TABLE_BOX_PX } from "./slots";

const HEIGHT = `${TABLE_BOX_PX.landscape.h / 16}rem`;

/**
 * The table scene shell (LLD 7 section 7.1a, #158). Seats around a felt table, with the existing screen below it. DOM order
 * is the reading order: the header slot (6.3 mounts the standings), the decorative felt, the screen, the Spectating banner,
 * then the seats. The grid places them: the header and banner on top, the felt and seats sharing the table row, the screen
 * under it. The green and pool areas and the pause, departure and result layers are inert here (6.5, 6.7, 6.8). With no
 * live view it draws the children alone.
 */
export function TableScene({ header, children }: { header?: ReactNode; children: ReactNode }) {
  const view = useGame((s) => s.view);
  const model = view === null ? null : selectTable(view);
  if (model === null) return <>{children}</>;
  const landscape = layoutFor(model.n, "landscape", model.viewerSlot);
  const portrait = layoutFor(model.n, "portrait", model.viewerSlot);
  const active = (layer: string) => (model.layers as string[]).includes(layer);
  return (
    <TableContext value>
      <div data-table-scene data-base={model.base} className="mx-auto grid w-full max-w-4xl grid-cols-1">
        {header !== undefined && <div className="col-start-1 row-start-1">{header}</div>}
        <div
          data-felt
          aria-hidden="true"
          style={{ height: HEIGHT }}
          className="col-start-1 row-start-3 mx-4 my-2 grid place-items-center rounded-[50%] border-4 border-felt-edge bg-felt"
        >
          <div data-area="green" />
          <div data-area="pool" />
        </div>
        <div className="col-start-1 row-start-4">{children}</div>
        {model.layers.includes("spectator") && (
          <p data-banner="spectating" className="col-start-1 row-start-2 px-4 text-center text-sm font-medium">{t("table.spectating")}</p>
        )}
        <ol aria-label={t("table.players")} style={{ height: HEIGHT }} className="relative col-start-1 row-start-3">
          {model.seats.map((seat) => (
            <Seat key={seat.id} seat={seat} base={model.base} landscape={landscape[seat.slot]!} portrait={portrait[seat.slot]!} />
          ))}
        </ol>
        {(["pause", "departure", "result"] as const).map((layer) => (
          <div key={layer} data-layer={layer} data-active={active(layer)} hidden />
        ))}
      </div>
    </TableContext>
  );
}
