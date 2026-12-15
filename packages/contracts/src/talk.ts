// #167: the table-talk catalog (LLD 1 3.2/7.1, LLD 2 4.2, LLD 5 2.4). One flat list of the ruled literal ids,
// shared by contracts and the Engine: no free-text field, slug or label map exists anywhere.
import { z } from "zod";

export const TALK_EMOTES = ["Ha!", "Nice", "Ouch", "Hmm…", "Hurry up", "Good luck", "Wow", "GG"] as const;
export const TalkEmoteSchema = z.enum(TALK_EMOTES);
export type TalkEmoteId = z.infer<typeof TalkEmoteSchema>;
