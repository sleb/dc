import { expect, spyOn, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";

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
