import { spriteFor, type Shape } from "./sprite";

// Eyes, ears and a mouth in a 16x16 box; the pair's foreground is the ink.
const FACES: Record<Shape, string> = {
  cat: "M3 2l3 3H10l3-3v6H3zM5 8h2v2H5zM9 8h2v2H9zM7 11h2v1H7z",
  bear: "M2 2h4v3H10V2h4v5H2zM5 8h2v2H5zM9 8h2v2H9zM6 11h4v2H6z",
  owl: "M3 3h4v4H3zM9 3h4v4H9zM4 4h2v2H4zM10 4h2v2h-2zM7 8h2v2H7zM3 11h10v2H3z",
  robot: "M7 1h2v2H7zM3 3h10v9H3zM5 6h2v2H5zM9 6h2v2H9zM5 10h6v1H5z",
  frog: "M2 3h4v3H2zM10 3h4v3h-4zM3 4h2v1H3zM11 4h2v1h-2zM2 8h12v4H2z",
  ghost: "M3 2h10v11l-2-2-3 2-3-2-2 2zM5 5h2v2H5zM9 5h2v2H9z",
};

/** The avatar: decoration only, so it is hidden from assistive technology. It depends on the id and nothing else. */
export function Avatar({ id, size = 28 }: { id: string; size?: number }) {
  const { shape, pair } = spriteFor(id);
  return (
    <svg aria-hidden="true" focusable="false" data-avatar={shape} viewBox="0 0 16 16" width={size} height={size} shapeRendering="crispEdges" className="shrink-0 rounded-md">
      <rect width="16" height="16" fill={pair.bg} />
      <path d={FACES[shape]} fill={pair.fg} fillRule="evenodd" />
    </svg>
  );
}
