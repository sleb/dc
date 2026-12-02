import { beforeEach, describe, expect, test } from "bun:test";
import { fakeLocation } from "../../test/fakes/fakeLocation";
import { captureBoot, clearPendingRejoin, getPendingRejoin, parseRejoinLink } from "./boot";

const G = "AbCdEfGhIjKlMnOpQrSt";
const K = "abcdefghij_klmnopq-rst".slice(0, 22);
beforeEach(clearPendingRejoin);

describe("session/boot", () => {
  test("T8 parseRejoinLink accepts only #k= of 22 URL-safe chars on /g/{20 alnum}", () => {
    expect(parseRejoinLink(`/g/${G}`, `#k=${K}`)).toEqual({ gameId: G, secret: K });
    expect(parseRejoinLink(`/g/${G}/`, `#k=${K}`)).toEqual({ gameId: G, secret: K });
    for (const [path, hash] of [
      [`/g/${G}`, `#k=${K}x`],
      [`/g/${G}`, `#k=${K.slice(1)}`],
      [`/g/${G}`, `#k=${K.slice(1)}!`],
      [`/g/${G}`, `#x=${K}`],
      [`/g/${G}`, ""],
      [`/g/${G.slice(1)}`, `#k=${K}`],
      [`/g/${G}/me`, `#k=${K}`],
      [`/`, `#k=${K}`],
    ] as const) expect(parseRejoinLink(path, hash)).toBeNull();
  });

  test("T8 captureBoot keeps a valid fragment in module memory and does not touch the URL", () => {
    const f = fakeLocation(`/g/${G}#k=${K}`);
    captureBoot(f.location, f.history);
    expect(getPendingRejoin()).toEqual({ gameId: G, secret: K });
    expect(f.calls).toEqual([]);
    clearPendingRejoin();
    expect(getPendingRejoin()).toBeNull();
  });

  test("T9 a stray fragment is dropped with replaceState(null, ..), keeping path and query", () => {
    const f = fakeLocation(`/g/${G}?x=1#k=short`);
    captureBoot(f.location, f.history);
    expect(getPendingRejoin()).toBeNull();
    expect(f.calls).toEqual([{ state: null, url: `/g/${G}?x=1` }]);
    const g = fakeLocation(`/#k=${K}`);
    captureBoot(g.location, g.history);
    expect(getPendingRejoin()).toBeNull();
    expect(g.calls).toHaveLength(1);
  });

  test("T9 no fragment: nothing captured, nothing rewritten", () => {
    const f = fakeLocation(`/g/${G}`);
    captureBoot(f.location, f.history);
    expect(getPendingRejoin()).toBeNull();
    expect(f.calls).toEqual([]);
  });
});
