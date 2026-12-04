import { expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { fakeServices } from "../../test/fakes/fakeServices";
import { resetSessions } from "../session/sessionStore";
import { App } from "./App";

// V8: runs only under `bun run test:web` (happy-dom preload). The root `test` process stays DOM-free (leak guard T3).
test("V8 the app renders its home route under happy-dom and React Testing Library", () => {
  resetSessions(); // module state is shared by every test file in the process
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL("https://dc.test/");
  render(<App services={fakeServices().services} />);
  expect(screen.getByRole("heading", { name: "Deep Cuts" })).toBeDefined();
});
