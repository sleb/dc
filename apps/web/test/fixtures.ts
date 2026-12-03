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

export const roundDoc = (round: number): RoundDocLoose => ({
  schema: 1, round, judgeId: "p_aaaaaaaa", winnerId: "p_aaaaaaab", winnerCardId: "c_aaaaaaaaaa",
  green: { id: "c_aaaaaaaaab", text: "Sticky" }, plays: [], absent: [], resolvedAt: 1, redacted: false,
});
