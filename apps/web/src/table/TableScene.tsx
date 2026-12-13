import type { ReactNode } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { TableContext } from "../ui/TableContext";
import { Seat } from "./Seat";
import { selectTable } from "./selectTable";
import { layoutFor, TABLE_BOX_PX } from "./slots";

const HEIGHT = `${TABLE_BOX_PX.phone.h / 16}rem`;

/**
 * The table scene shell (LLD 7 section 7.1a, #158). Seats around a felt table, with the existing screen below it. DOM order
 * is the reading order: the header slot (6.3 mounts the standings), the decorative felt, the screen, the Spectating banner,
 * then the seats. The grid places them: the header and banner on top, the felt and seats sharing the table row, the screen
 * under it, or, in landscape, beside it (a 22.5 rem table column on the right), so a short wide viewport keeps the screen's
 * first block above the result toast (measured in `slots.ts`). With no table (no live view, or `table` false) the wrappers are `display: contents`, so the tree is the same and the screen lays out as if bare. The green and pool areas and the pause, departure and result layers are inert here (6.5, 6.7, 6.8). 
 */
export function TableScene({ header, table = true, children }: { header?: ReactNode; /** False for a screen with no table (unknown); the scene then draws the children alone. */ table?: boolean; children: ReactNode }) {
  const view = useGame((s) => s.view);
  const model = view === null || !table ? null : selectTable(view);
  const layout = model === null ? [] : layoutFor(model.n, "portrait", model.viewerSlot);
  const active = (layer: string) => (model?.layers as string[] | undefined)?.includes(layer) ?? false;
  // `GameBody` always mounts this, so the scene wrapper (and any child of the same type) keeps its tree position across keys;
  // only the siblings around the screen come and go.
  return (
    <TableContext value={model !== null}>
      <div {...(model !== null && { "data-table-scene": "", "data-base": model.base })} className={model === null ? "contents" : "mx-auto grid w-full max-w-4xl grid-cols-1 landscape:max-w-6xl landscape:grid-cols-[minmax(0,1fr)_22.5rem]"}>
        {model !== null && header !== undefined && <div className="col-start-1 row-start-1 landscape:col-span-2">{header}</div>}
        {model !== null && (
          <div
            data-felt
            aria-hidden="true"
            style={{ height: HEIGHT }}
            className="col-start-1 row-start-3 mx-4 grid landscape:col-start-2 place-items-center rounded-[50%] border-4 border-felt-edge bg-felt"
          >
            <div data-area="green" />
            <div data-area="pool" />
          </div>
        )}
        <div className={model === null ? "contents" : "col-start-1 row-start-4 landscape:row-start-3"}>{children}</div>
        {model !== null && model.layers.includes("spectator") && (
          <p data-banner="spectating" className="col-start-1 row-start-2 px-4 text-center landscape:col-span-2 text-sm font-medium">{t("table.spectating")}</p>
        )}
        {model !== null && (
          <ol aria-label={t("table.players")} style={{ height: HEIGHT }} className="relative col-start-1 row-start-3 landscape:col-start-2">
            {model.seats.map((seat) => (
              <Seat key={seat.id} seat={seat} base={model.base} at={layout[seat.slot]!} />
            ))}
          </ol>
        )}
        {model !== null && (["pause", "departure", "result"] as const).map((layer) => (
          <div key={layer} data-layer={layer} data-active={active(layer)} hidden />
        ))}
      </div>
    </TableContext>
  );
}
