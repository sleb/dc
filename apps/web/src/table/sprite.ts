// The seat sprite (LLD 7 section 7.1a, Seat model; sections 9.1 and 10.1): a deterministic avatar chosen from the player id
// alone, never from the name or any private value. Procedural, so there are no image assets and no bytes in the entry.

/** A foreground on a background; the pair is the avatar, and the background sits on the seat surface. */
export type Pair = { bg: string; fg: string };

/**
 * Eight pairs. Each foreground is 4.5:1 on its background (text grade) and each background is 3:1 on the seat surface in
 * light (#ffffff) and dark (#1e1e1e), checked against the stylesheet by `sprite.test.ts`.
 */
export const PALETTE: readonly Pair[] = [
  { bg: "#2f6fb5", fg: "#ffffff" },
  { bg: "#1f7a74", fg: "#ffffff" },
  { bg: "#b04a7a", fg: "#ffffff" },
  { bg: "#b4552a", fg: "#ffffff" },
  { bg: "#6f7d1f", fg: "#ffffff" },
  { bg: "#586a82", fg: "#ffffff" },
  { bg: "#8a5cc0", fg: "#ffffff" },
  { bg: "#d46aa0", fg: "#121212" },
];

/** Each shape is SVG markup in a 16x16 box, drawn in the pair's foreground. */
export const SHAPES = ["cat", "bear", "owl", "robot", "frog", "ghost"] as const;
export type Shape = (typeof SHAPES)[number];

export type Sprite = { shape: Shape; pair: Pair };

/** FNV-1a over the id's UTF-16 units: a stable 32-bit hash, the same on every client. */
const hash = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

export function spriteFor(id: string): Sprite {
  const h = hash(id);
  return { shape: SHAPES[h % SHAPES.length]!, pair: PALETTE[Math.floor(h / SHAPES.length) % PALETTE.length]! };
}
