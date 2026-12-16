// The seat sprite (LLD 7 section 7.1a, Seat model; sections 9.1 and 10.1, #180): a deterministic 8x8 multi-tone pixel
// character chosen from the player id alone, never from the name or any private value. Hand-authored in code, so there are
// no image assets and no bytes beyond this module.

/** A palette for the framed tile: background, face/skin (foreground), hair/accent and ink for the eyes and mouth. */
export type Pair = { bg: string; fg: string; hair: string };

/**
 * Eight palettes. Each foreground is 4.5:1 on its background, each hair accent and ink is 3:1 on its background, and each
 * background is 3:1 on the seat and tile surfaces in light and dark, checked against the stylesheet by `sprite.test.ts`.
 */
export const PALETTE: readonly Pair[] = [
  { bg: "#2f6fb5", fg: "#ffffff", hair: "#ffd166" },
  { bg: "#1f7a74", fg: "#ffffff", hair: "#9be7b0" },
  { bg: "#b04a7a", fg: "#ffffff", hair: "#ffb4d1" },
  { bg: "#b4552a", fg: "#ffffff", hair: "#ffe08a" },
  { bg: "#6f7d1f", fg: "#ffffff", hair: "#a0e8ff" },
  { bg: "#586a82", fg: "#ffffff", hair: "#d9c2ff" },
  { bg: "#8a5cc0", fg: "#ffffff", hair: "#ffe08a" },
  { bg: "#b23f7e", fg: "#ffffff", hair: "#ffd166" },
];

/** The eye and mouth ink; 3:1 on every palette foreground and background. */
export const INK = "#121212";

/** Each shape is an 8x8 grid in reading order: `.` background, `S` face/skin, `H` hair, `E` eyes and mouth. */
export const SHAPES = ["cat", "bear", "owl", "robot", "frog", "ghost"] as const;
export type Shape = (typeof SHAPES)[number];

export const GRIDS: Record<Shape, string> = {
  cat: ".H....H." + "HHSSSSHH" + ".HSSSSH." + ".SESSES." + ".SSSSSS." + "..SEES.." + "..SSSS.." + "...SS...",
  bear: ".H....H." + "HHHHHHHH" + ".HSSSSH." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + "..SEES.." + "...SS...",
  owl: ".H....H." + ".HSSSSH." + ".SESSES." + ".SSSSSS." + ".HHHHHH." + ".HSSSSH." + "..SEES.." + "...SS...",
  robot: "...HH..." + "..SSSS.." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + ".SEEEES." + ".SSSSSS." + "..S..S..",
  frog: ".HH..HH." + "HSSSSSSH" + ".SSSSSS." + ".SESSES." + ".SSSSSS." + "..SEES.." + ".SSSSSS." + ".S....S.",
  ghost: "..HHHH.." + ".HSSSSH." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + ".SSSSSS." + ".SSSSSS." + ".S.S.S.S",
};

/** Four hair/accessory variants, as extra hair pixels over the grid: none, left tuft, right tuft, both tufts. */
export const VARIANTS: readonly (readonly (readonly [number, number])[])[] = [
  [],
  [[1, 0], [2, 0], [0, 1]],
  [[5, 0], [6, 0], [7, 1]],
  [[1, 0], [2, 0], [5, 0], [6, 0]],
];

export type Sprite = { shape: Shape; pair: Pair; variant: number };

/** FNV-1a over the id's UTF-16 units: a stable 32-bit hash, the same on every client. */
const hash = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

export function spriteFor(id: string): Sprite {
  const h = hash(id);
  const shape = SHAPES[h % SHAPES.length]!;
  const pair = PALETTE[Math.floor(h / SHAPES.length) % PALETTE.length]!;
  const variant = Math.floor(h / (SHAPES.length * PALETTE.length)) % VARIANTS.length;
  return { shape, pair, variant };
}

/** A deterministic 0 to 1599 ms negative phase offset for the idle loop, so seats never bob in lockstep. */
export const phaseFor = (id: string): number => hash(id) % 1600;

/** The three waiting loops (#181), chosen from the id alone so waiting seats never move in lockstep. */
export const BORED = ["foot-tap", "watch-check", "yawn"] as const;
export const boredFor = (id: string): (typeof BORED)[number] => BORED[hash(id) % BORED.length]!;
