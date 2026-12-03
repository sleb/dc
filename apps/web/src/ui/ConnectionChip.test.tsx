import { expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { ConnectionChip } from "./ConnectionChip";

test("T18 the chip names each non-live state in text and renders nothing when live or connecting", () => {
  for (const [conn, text] of [["saved", "Saved copy"], ["offline", "Offline"], ["reconnecting", "Reconnecting"]] as const) {
    const v = render(<ConnectionChip conn={conn} />);
    expect(v.getByRole("status").textContent).toBe(text);
    v.unmount();
  }
  for (const conn of ["live", "connecting"] as const) {
    const v = render(<ConnectionChip conn={conn} />);
    expect(v.container.innerHTML).toBe("");
    v.unmount();
  }
});
