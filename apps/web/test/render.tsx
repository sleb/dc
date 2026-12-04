import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ServicesContext } from "../src/app/services";
import { flush, snap } from "./fakes/fakeGameDeps";
import { fakeServices } from "./fakes/fakeServices";

/** Renders under a memory router and the fake services; `settle` lets pending promises and effects run. */
export async function renderWith(ui: ReactNode, { path = "/", fake = fakeServices() } = {}) {
  const loc = memoryLocation({ path, record: true });
  const view = render(
    <ServicesContext value={fake.services}>
      <Router hook={loc.hook}>{ui}</Router>
    </ServicesContext>,
  );
  const settle = () => act(flush);
  await settle();
  return { ...view, fake, loc, settle, at: () => loc.history.at(-1) };
}
export { snap };
