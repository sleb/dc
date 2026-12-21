import type { CSSProperties } from "react";
import { boredFor, GRIDS, INK, phaseFor, spriteFor, VARIANTS } from "./sprite";
import type { AvatarState } from "./avatarState";

const NEUTRAL: AvatarState = { expression: "neutral", oneShot: null, loop: "idle", pose: "idle" };
const ACCENTS: Record<string, { name: string; cells: Array<[number, number, string]> }> = {
  writing: { name: "pencil", cells: [[6, 2, "H"], [7, 3, "I"], [6, 3, "H"]] },
  thinking: { name: "chin", cells: [[3, 6, "S"], [4, 6, "S"], [4, 7, "S"]] },
  waiting: { name: "arms", cells: [[1, 6, "S"], [2, 7, "S"], [6, 6, "S"], [5, 7, "S"]] },
};

/** The framed avatar tile: an 8x8 pixel sprite in a cream matte with an ink border and hard shadow, decoration only. The optional ring recolours the tile's own 2 px border (viewer/judge) so it moves with the sprite (#222). */
export function Avatar({ id, size = 24, state = NEUTRAL, ring = null }: { id: string; size?: number; state?: AvatarState | undefined; ring?: "viewer" | "judge" | null }) {
  const { shape, pair, variant } = spriteFor(id);
  const grid = GRIDS[shape];
  const bored = state.loop === "bored" ? boredFor(id) : null;
  const loopClass =
    state.loop === "idle" ? " avatar-idle"
    : state.loop === "writing" ? " avatar-writing"
    : state.loop === "thinking" ? " avatar-think"
    : bored !== null ? ` avatar-bored-${bored}`
    : state.loop === "impatient" ? " avatar-impatient"
    : state.loop === "toss" ? " avatar-toss"
    : "";
  const frame = ring === "viewer" ? "border-ring-v" : ring === "judge" ? "border-ring-j" : "border-tile-frame";
  const classes = `avatar-tile relative inline-block shrink-0 rounded-[3px] border-2 ${frame} bg-tile p-0.5 ${loopClass}${state.oneShot !== null ? " avatar-shot" : ""}`;
  const fill = (ch: string): string => (ch === "S" ? pair.skin : ch === "H" ? pair.hair : ch === "T" ? pair.shirt : INK);
  const accent = ACCENTS[state.pose];
  const pose = bored !== null ? `bored-${bored}` : state.loop === "still" ? state.pose : state.loop;
  return (
    <span
      data-avatar={shape}
      data-expression={state.expression}
      data-variant={variant}
      data-loop={state.loop}
      data-pose={pose}
      {...(state.oneShot !== null && { "data-one-shot": state.oneShot })}
      aria-hidden="true"
      style={{ width: size, height: size, "--avatar-delay": `-${phaseFor(id)}ms` } as CSSProperties}
      className={classes}
    >
      <svg aria-hidden="true" focusable="false" viewBox="0 0 8 8" width="100%" height="100%" shapeRendering="crispEdges" style={{ imageRendering: "pixelated" }} className="block h-full w-full">
        <rect width="8" height="8" fill={pair.bg} />
        {[...grid].map((c, i) => (c === "." ? null : <rect key={i} x={i % 8} y={Math.floor(i / 8)} width="1" height="1" fill={fill(c)} />))}
        {VARIANTS[variant]!.map(([x, y], i) => <rect key={`v${i}`} x={x} y={y} width="1" height="1" fill={pair.hair} />)}
        {accent !== undefined && (
          <g data-pose-accent={accent.name} aria-hidden="true">
            {accent.cells.map(([x, y, c], i) => <rect key={`a${i}`} x={x} y={y} width="1" height="1" fill={fill(c)} />)}
          </g>
        )}
      </svg>
    </span>
  );
}
