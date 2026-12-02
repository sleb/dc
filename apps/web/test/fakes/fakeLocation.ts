export type Replaced = { state: unknown; url: string | null | undefined };

/** A location plus a history whose `replaceState` updates it, with every call recorded. */
export function fakeLocation(url: string) {
  const loc = { pathname: "", search: "", hash: "" };
  const set = (u: string) => {
    const p = new URL(u, "https://dc.test");
    Object.assign(loc, { pathname: p.pathname, search: p.search, hash: p.hash });
  };
  set(url);
  const calls: Replaced[] = [];
  const history = {
    replaceState(state: unknown, _unused: string, u?: string | null) {
      calls.push({ state, url: u });
      if (u) set(u);
    },
  };
  return { location: loc, history, calls };
}
