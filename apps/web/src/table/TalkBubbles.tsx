import { BUBBLE_PX, bubblePlacement } from "./bubbles";
import type { Point } from "./slots";
import type { SeatModel } from "./selectTable";

/**
 * The visible talk bubbles of a compact table (#203, LLD 7 section 7.1a): one line of the raw emote text beside each talking
 * plate, in a layer over the seat list's box because a plate clips its own overflow. Purely visual and `aria-hidden`: the plate's
 * screen-reader caption and `title` are the accessible text and the route's one live region announces it, so this adds no
 * announcement. There is no client timer, and a pause fades only its frame like a plate's avatar (the text keeps full contrast): a bubble is there while `players[].talk` is set and goes with the view.
 */
export function TalkBubbles({ seats, layout, n, viewerSlot, box, dimmed = false }: { seats: readonly SeatModel[]; layout: readonly Point[]; n: number; viewerSlot: number; box: string; dimmed?: boolean }) {
  const spots = bubblePlacement(n, viewerSlot);
  return (
    <div data-talk-layer aria-hidden="true" className={`${box} pointer-events-none`}>
      {seats.map((seat) => {
        const { talk } = seat;
        const at = layout[seat.slot];
        const spot = spots[seat.slot];
        if (talk === null || at === undefined || spot === undefined) return null;
        return (
          <span
            key={seat.id}
            data-talk-bubble
            data-seat-id={seat.id}
            data-bubble-kind={spot.kind}
            {...(dimmed && { "data-dimmed": "" })}
            style={{ width: BUBBLE_PX.w, height: BUBBLE_PX.h, left: `calc(${at.x}% + ${spot.dx}px)`, top: `calc(${at.y}% + ${spot.dy}px)` }}
            className={`absolute block -translate-x-1/2 -translate-y-1/2 truncate whitespace-nowrap rounded-md border ${dimmed ? "border-muted/50" : "border-muted"} bg-seat px-1 text-center text-[10px] leading-[14px] text-fg`}
          >
            {talk}
          </span>
        );
      })}
    </div>
  );
}
