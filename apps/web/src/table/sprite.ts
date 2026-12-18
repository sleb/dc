// The seat sprite (LLD 7 section 7.1a, Seat model; sections 9.1 and 10.1, #180, #212): a deterministic 8x8 pixel character with
// hair, face and shirt regions, chosen from the player id alone, never from the name or any private value. Hand-authored in
// code, so there are no image assets and no bytes beyond this module.

/** A palette for the framed tile: background, skin (the face), hair (the top rows and down the sides) and shirt (the bottom two rows). */
export type Pair = { bg: string; skin: string; hair: string; shirt: string };

/**
 * Eight palettes. Skin, hair and shirt are each 3:1 on the background and pairwise at least 1.3:1 apart, the ink is 4.5:1 on
 * the skin and 3:1 on the background, and each background is 3:1 on the seat and tile surfaces in light and dark, checked
 * against the stylesheet by `sprite.test.ts`. Palettes pair dark hair with a light shirt or light hair with a dark shirt.
 */
export const PALETTE: readonly Pair[] = [
  { bg: "#2f6fb5", skin: "#f2c9a0", hair: "#1a1008", shirt: "#fff6c8" },
  { bg: "#1f7a74", skin: "#f0c8a0", hair: "#fff2a8", shirt: "#0a121c" },
  { bg: "#b04a7a", skin: "#f0c4a0", hair: "#1c1020", shirt: "#e2ffe8" },
  { bg: "#b4552a", skin: "#f3cfa8", hair: "#fffbe8", shirt: "#0c1320" },
  { bg: "#6f7d1f", skin: "#f6d2a8", hair: "#1c1208", shirt: "#fff0ff" },
  { bg: "#586a82", skin: "#f8d6b8", hair: "#ffffff", shirt: "#0a0c14" },
  { bg: "#8a5cc0", skin: "#f5d0b0", hair: "#1a0f24", shirt: "#ffffff" },
  { bg: "#b23f7e", skin: "#f3cfae", hair: "#fffde8", shirt: "#0c1424" },
];

/** The eye and mouth ink; 4.5:1 on every palette skin and 3:1 on every palette background. */
export const INK = "#121212";

/**
 * Each shape is an 8x8 grid in reading order: `.` background, `H` hair (the top rows, and down the sides of the face), `S` skin (the face, rows 2 to 5),
 * `T` shirt (rows 6 and 7, joined to the face) and `E` eyes and mouth. The six outlines differ.
 */
export const SHAPES = ["cat", "bear", "owl", "robot", "frog", "ghost"] as const;
export type Shape = (typeof SHAPES)[number];

export const GRIDS: Record<Shape, string> = {
  cat: ".H....H." + ".HH..HH." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + "..SEES.." + "..TTTT.." + ".TTTTTT.",
  bear: "HH....HH" + "HHHHHHHH" + ".SSSSSS." + ".SESSES." + ".SSEESS." + ".SSSSSS." + "..TTTT.." + ".TTTTTT.",
  owl: "H......H" + "HHHHHHHH" + ".SSSSSS." + "SSESSESS" + ".SSEESS." + ".SSSSSS." + ".TTTTTT." + "TTTTTTTT",
  robot: "...HH..." + ".HHHHHH." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + ".SEEEES." + "TTTTTTTT" + "TT....TT",
  frog: ".HH..HH." + ".HHHHHH." + ".SESSES." + "SSSSSSSS" + "SSEEEESS" + ".SSSSSS." + ".TTTTTT." + ".T....T.",
  ghost: "..HHHH.." + ".HHHHHH." + ".SSSSSS." + ".SESSES." + ".SSSSSS." + ".SSEESS." + "TTTTTTTT" + "T.TT.TT.",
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
