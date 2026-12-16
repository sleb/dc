// #167: the table-talk catalog and strict setTableTalk payload (LLD 1 3.2/7.1, LLD 5 1/2.4).
import { describe, expect, test } from "bun:test";
import * as contracts from "../src";
import { CommandEnvelopeSchema, TALK_EMOTES, TalkEmoteSchema, toEngineCommand } from "../src";

const uuid = (...p: string[]) => p.join("-");
const base = {
  v: 1,
  gameId: "a".repeat(20),
  idempotencyKey: uuid("123e4567", "e89b", "42d3", "a456", "426614174000"),
};
const envelope = (payload: unknown, extra: Record<string, unknown> = {}) => ({ ...base, type: "setTableTalk", payload, ...extra });
const ok = (v: unknown) => CommandEnvelopeSchema.safeParse(v).success;

describe("#167 table-talk catalog", () => {
  test("exactly the eight ruled literal ids, in order", () => {
    expect([...TALK_EMOTES]).toEqual(["Ha!", "Nice", "Ouch", "Hmm…", "Hurry up", "Good luck", "Wow", "GG"]);
    expect(TALK_EMOTES.every((x) => typeof x === "string")).toBe(true);
  });

  test("the catalog is one flat shared const, with no slug or label map exported beside it", () => {
    const runtime = Object.keys(contracts).filter((k) => /talk|emote/i.test(k)).sort();
    expect(runtime).toEqual(["TALK_EMOTES", "TalkEmoteSchema"]);
  });

  test("TalkEmoteSchema accepts every catalog id and nothing else", () => {
    for (const id of TALK_EMOTES) expect(TalkEmoteSchema.safeParse(id).success).toBe(true);
    for (const bad of ["Dance", "ha!", "Hmm...", "", "Nice ", 1, null, undefined, {}, [], true]) {
      expect([String(bad), TalkEmoteSchema.safeParse(bad).success]).toEqual([String(bad), false]);
    }
  });
});

describe("#167 setTableTalk payload is strict", () => {
  test("every catalog id parses and maps to the Engine command", () => {
    for (const id of TALK_EMOTES) {
      const env = CommandEnvelopeSchema.parse(envelope({ emote: id }));
      expect(toEngineCommand(env)).toEqual({ type: "setTableTalk", emote: id });
      const withVersion = CommandEnvelopeSchema.parse(envelope({ emote: id }, { expectedVersion: 7 }));
      expect(toEngineCommand(withVersion)).toEqual({ type: "setTableTalk", emote: id, expectedVersion: 7 });
    }
  });

  test("an unknown id, a wrong type, a missing emote and any extra payload key fail the shape", () => {
    for (const payload of [
      { emote: "Dance" },
      { emote: 5 },
      { emote: null },
      { emote: ["Nice"] },
      {},
      { text: "hello" },
      { emote: "Nice", text: "hello" },
      { emote: "Nice", slug: "nice" },
      { emote: "Nice", label: "Nice" },
      { emote: "Nice", extra: true },
    ]) {
      expect([JSON.stringify(payload), ok(envelope(payload))]).toEqual([JSON.stringify(payload), false]);
    }
  });

  test("the payload arm names only emote, and the envelope itself stays non-strict as before", () => {
    const arm = CommandEnvelopeSchema.options.find((o) => o.shape.type.value === "setTableTalk");
    expect(arm).toBeDefined();
    const payload = (arm as unknown as { shape: { payload: { shape: Record<string, unknown> } } }).shape.payload;
    expect(Object.keys(payload.shape)).toEqual(["emote"]);
    expect(ok(envelope({ emote: "Nice" }, { futureEnvelopeKey: "kept-out" }))).toBe(true);
  });
});
