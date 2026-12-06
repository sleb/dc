// The contract view fixtures (LLD 7 section 11.1), read raw; `parsed` also runs the loose schema so drift fails here.
import { readdirSync, readFileSync } from "node:fs";
import { ViewDocLooseSchema, type RoundDocLoose, type ViewDocLoose } from "@dc/contracts";

const dir = `${import.meta.dir}/../../../packages/contracts/fixtures/views`;
export const FIXTURE_NAMES = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
export const raw = (name: string): Record<string, unknown> => JSON.parse(readFileSync(`${dir}/${name}.json`, "utf8")) as Record<string, unknown>;
export const parsed = (name: string): ViewDocLoose => ViewDocLooseSchema.parse(raw(name));

/** A fixture with the envelope or view fields a test cares about replaced. */
export function variant(name: string, over: { viewsRev?: number; version?: number; resolved?: number; draftSeq?: number; draft?: { red: string[]; green: string[] } } = {}): ViewDocLoose {
  const d = parsed(name);
  const { version, resolved, ...envelope } = over;
  const view = d.view && { ...d.view, ...(version === undefined ? {} : { version }), ...(resolved === undefined ? {} : { resolved }) };
  return { ...d, ...envelope, view } as ViewDocLoose;
}

/** A resolved round for the result panel and Over's podium: composed in tests, never a committed fixture. */
export const roundDoc = (round: number, over: Partial<RoundDocLoose> = {}): RoundDocLoose => {
  const cardId = `c_0000000w${String(round).padStart(2, "0")}`;
  return {
    schema: 1, round, judgeId: "p_aaaaaaab", winnerId: "p_aaaaaaac", winnerCardId: cardId,
    green: { id: `c_0000000g${String(round).padStart(2, "0")}`, text: `Green ${round}` },
    plays: [
      { playerId: "p_aaaaaaac", cardId, text: `Winning ${round}`, pitch: null },
      { playerId: "p_aaaaaaaa", cardId: `c_0000000p${String(round).padStart(2, "0")}`, text: `Other ${round}`, pitch: null },
    ],
    absent: ["p_aaaaaaad"], resolvedAt: round, redacted: false, ...over,
  };
};
