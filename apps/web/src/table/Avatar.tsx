import type { CSSProperties } from "react";
import { GRIDS, INK, phaseFor, spriteFor, VARIANTS } from "./sprite";
import type { AvatarState } from "./avatarState";

const NEUTRAL: AvatarState = { expression: "neutral", oneShot: null, loop: "idle" };

/** The framed avatar tile: an 8x8 pixel sprite in a cream matte with an ink border and hard shadow, decoration only. */
export function Avatar({ id, size = 24, state = NEUTRAL }: { id: string; size?: number; state?: AvatarState | undefined }) {
  const { shape, pair, variant } = spriteFor(id);
  const grid = GRIDS[shape];
  const classes = `avatar-tile relative inline-block shrink-0 rounded-[3px] border-2 border-tile-frame bg-tile p-0.5${state.loop === "idle" ? " avatar-idle" : ""}${state.oneShot !== null ? " avatar-shot" : ""}`;
  const fill = (ch: string): string => (ch === "S" ? pair.fg : ch === "H" ? pair.hair : INK);
  return (
    <span
      data-avatar={shape}
      data-expression={state.expression}
      data-variant={variant}
      data-loop={state.loop}
      {...(state.oneShot !== null && { "data-one-shot": state.oneShot })}
      aria-hidden="true"
      style={{ width: size, height: size, "--avatar-delay": `-${phaseFor(id)}ms` } as CSSProperties}
      className={classes}
    >
      <svg aria-hidden="true" focusable="false" viewBox="0 0 8 8" width="100%" height="100%" shapeRendering="crispEdges" style={{ imageRendering: "pixelated" }} className="block h-full w-full">
        <rect width="8" height="8" fill={pair.bg} />
        {[...grid].map((c, i) => (c === "." ? null : <rect key={i} x={i % 8} y={Math.floor(i / 8)} width="1" height="1" fill={fill(c)} />))}
        {VARIANTS[variant]!.map(([x, y], i) => <rect key={`v${i}`} x={x} y={y} width="1" height="1" fill={pair.hair} />)}
      </svg>
    </span>
  );
}
