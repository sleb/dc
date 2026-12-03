import { expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { BlockedScreen } from "./BlockedScreen";

test("T19 CLIENT_OUTDATED renders the full-screen Update required, with no app chrome", () => {
  const { container } = render(<BlockedScreen reason="outdated" />);
  expect(screen.getByRole("heading", { name: "Update required" })).toBeDefined();
  expect(container.querySelector("[data-screen=blocked]")).not.toBeNull();
  expect(container.querySelector("nav, header, footer")).toBeNull();
});

test("T19 the schema block uses the same update screen; the appcheck block has a Retry", () => {
  const schema = render(<BlockedScreen reason="schema" />);
  expect(schema.getByRole("heading", { name: "Update required" })).toBeDefined();
  schema.unmount();
  const retry = mock(() => {});
  render(<BlockedScreen reason="appcheck" onRetry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
});
