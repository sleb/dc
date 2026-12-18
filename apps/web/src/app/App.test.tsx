import { expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { fakeServices } from "../../test/fakes/fakeServices";
import { resetSessions } from "../session/sessionStore";
import { App } from "./App";
import { resetVersion, setNeedRefresh } from "./version";

// V8: runs only under `bun run test:web` (happy-dom preload). The root `test` process stays DOM-free (leak guard T3).
test("V8 the app renders its home route under happy-dom and React Testing Library", async () => {
  resetSessions(); // module state is shared by every test file in the process
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL("https://dc.test/");
  render(<App services={fakeServices().services} />);
  // Home is its own lazy chunk (LLD 7 section 10.1), so its heading arrives after the Suspense fallback.
  expect(await screen.findByRole("heading", { name: "Deep Cuts" })).toBeDefined();
});

// A6 (LLD 7 section 8.4): every route is a `min-h-dvh` main, so a banner after it is below the fold.
test("the update banner sits above the route screen", async () => {
  resetSessions();
  resetVersion();
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL("https://dc.test/");
  setNeedRefresh(true);
  const v = render(<App services={fakeServices().services} />);
  await v.findByRole("heading", { name: "Deep Cuts" });
  const banner = v.getByText("Update available - Reload");
  const main = v.container.querySelector("main");
  expect(main).not.toBeNull();
  expect(banner.compareDocumentPosition(main!) & 4).toBe(4); // DOCUMENT_POSITION_FOLLOWING: main comes after the banner
  setNeedRefresh(false);
});
