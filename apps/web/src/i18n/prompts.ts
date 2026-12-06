// Writing examples (LLD 7 section 6.3). Display only, no game state; `screens/Write` imports this dynamically so the list is
// a lazy chunk of the production build (LLD 7 section 10.1, V6): the entry must not carry it.
export const RED_PROMPTS = [
  "A surprisingly aggressive pigeon",
  "My first car",
  "The DMV",
  "Tax day",
  "A disappointing birthday cake",
  "My neighbour's mower",
  "The last slice of pizza",
  "A haunted vending machine",
  "Monday morning",
  "An overly honest haircut",
  "The office fridge",
  "A cursed group chat",
  "My lucky socks",
  "Airport security",
  "A very small horse",
  "The family group photo",
  "A suspiciously cheap cruise",
  "My childhood imaginary friend",
  "The world's loudest sneeze",
  "A motivational poster",
  "Expired milk",
  "The school bus",
  "A secret handshake",
  "My search history",
  "A dramatic houseplant",
  "The neighbour's dog",
  "A questionable life choice",
  "The last donut",
  "A very long queue",
  "My phone at 1%",
] as const;

export const GREEN_PROMPTS = [
  "Sticky",
  "Aggressively polite",
  "Slightly haunted",
  "Deeply unnecessary",
  "Suspiciously confident",
  "Unreasonably expensive",
  "Mildly radioactive",
  "Painfully sincere",
  "Extremely online",
  "Delightfully odd",
  "Legally questionable",
  "Surprisingly aerodynamic",
  "Emotionally unavailable",
  "Surprisingly fast",
  "Dangerously cheesy",
  "Quietly furious",
  "Overly caffeinated",
  "Tragically fashionable",
  "Suspiciously calm",
  "Wildly optimistic",
  "Aggressively nostalgic",
  "Slightly damp",
  "Unnecessarily dramatic",
  "Perfectly mediocre",
  "Somehow still frozen",
  "Impossibly smug",
  "Vaguely cursed",
  "Extremely temporary",
  "Weirdly specific",
  "Bafflingly sincere",
] as const;

export type PromptColour = "red" | "green";

/** Three prompts of one colour, shuffled locally (display only). */
export function pickPrompts(colour: PromptColour, pick: () => number = Math.random): string[] {
  const pool = [...(colour === "red" ? RED_PROMPTS : GREEN_PROMPTS)];
  const out: string[] = [];
  while (out.length < 3 && pool.length > 0) {
    const [text] = pool.splice(Math.floor(pick() * pool.length), 1);
    if (text !== undefined) out.push(text);
  }
  return out;
}
