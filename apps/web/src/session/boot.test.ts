import { beforeEach, describe, expect, test } from "bun:test";
import { fakeLocation } from "../../test/fakes/fakeLocation";
import { captureBoot, clearPendingRejoin, getPendingRejoin, parseRejoinLink, reloadOnRejoinLink } from "./boot";
import { parsePastedLink } from "../screens/PasteLink";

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

test("a rejoin link pasted into the open tab (hash change only) reloads, so boot handles it; other hashes do not", () => {
  const f = fakeLocation(`/g/${G}`);
  let reloads = 0;
  let onHash = () => {};
  reloadOnRejoinLink({
    location: Object.assign(f.location, { reload: () => void reloads++ }),
    addEventListener: (_type, cb) => void (onHash = cb),
  });
  f.history.replaceState(null, "", `/g/${G}#top`);
  onHash();
  expect(reloads).toBe(0);
  f.history.replaceState(null, "", `/g/${G}#k=${K}`);
  onHash();
  expect(reloads).toBe(1);
});

test("a pasted link gives its game and secret; a bare secret only for a known game", () => {
  expect(parsePastedLink(` https://any.example/g/${G}#k=${K} `)).toEqual({ gameId: G, secret: K });
  expect(parsePastedLink(K, G)).toEqual({ gameId: G, secret: K });
  for (const text of [K, "", "https://any.example/", `/g/${G}#k=${K}`, `${K}x`]) expect(parsePastedLink(text)).toBeNull();
});
