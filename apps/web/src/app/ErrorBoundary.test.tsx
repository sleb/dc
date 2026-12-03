import { expect, spyOn, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./ErrorBoundary";
import { rootOptions } from "./rootOptions";

function Boom(): never {
  throw new Error("card text: The Secret Pizza");
}

test("T24 the fallback shows generic copy and nothing from the thrown error (WC5)", () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { container } = render(<ErrorBoundary><Boom /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toBeDefined();
    expect(container.textContent).not.toContain("Pizza");
  } finally {
    quiet.mockRestore();
  }
});

test("the app root logs nothing about a caught error (WC5)", async () => {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  const el = document.createElement("div");
  const root = createRoot(el, rootOptions);
  try {
    await act(async () => root.render(<ErrorBoundary><Boom /></ErrorBoundary>));
    expect(el.textContent).not.toBe("");
    expect(spy.mock.calls.flat().map(String).join()).not.toContain("Pizza");
  } finally {
    await act(async () => root.unmount());
    spy.mockRestore();
  }
});
