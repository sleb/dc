import { beforeEach, expect, test } from "bun:test";
import { VIEW_SCHEMA } from "@dc/contracts";
import { resetSessions, sessionStore } from "../session/sessionStore";
import { checkEnvelope, probeAppCheck } from "./blocked";

beforeEach(resetSessions);

test("T20 checkEnvelope blocks on schema > VIEW_SCHEMA from the raw envelope alone, without parsing", () => {
  expect(checkEnvelope({ schema: VIEW_SCHEMA + 1, view: "not even an object" })).toBe("schema");
  expect(checkEnvelope({ schema: VIEW_SCHEMA, view: null })).toBeNull();
  expect(checkEnvelope({ schema: VIEW_SCHEMA - 1 })).toBeNull();
  expect(checkEnvelope({ schema: "2" })).toBe("schema");
  expect(checkEnvelope(null)).toBe("schema");
});

test("T21 the App Check probe: a throwing getToken blocks with appcheck, success does not", async () => {
  expect(await probeAppCheck(async () => ({ token: "t" }))).toBe(true);
  expect(sessionStore.get().blocked).toBeNull();
  expect(await probeAppCheck(async () => { throw new Error("recaptcha blocked"); })).toBe(false);
  expect(sessionStore.get().blocked).toBe("appcheck");
});
