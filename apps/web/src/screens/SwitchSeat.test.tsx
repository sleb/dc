import { beforeEach, expect, test } from "bun:test";
import { act, fireEvent, render } from "@testing-library/react";
import { askSwitch, resetSessions, sessionStore } from "../session/sessionStore";
import { SwitchSeat } from "./SwitchSeat";

const G = "AbCdEfGhIjKlMnOpQrSt";
beforeEach(resetSessions);

// T4 (LLD 7 section 2.4 step 2): the question names the current seat, or says it generically.
test("T4 the question names the current seat and answers with the button pressed", async () => {
  for (const [button, answer] of [["Switch", true], ["Keep this seat", false]] as const) {
    const asked = askSwitch(G, "Ann");
    const v = render(<SwitchSeat gameId={G} name="Ann" />);
    expect(v.getByRole("heading").textContent).toBe("Switch to this link?");
    expect(v.container.textContent).toContain("This device is signed in as Ann in this game.");
    await act(async () => void fireEvent.click(v.getByRole("button", { name: button })));
    expect(await asked).toBe(answer);
    expect(sessionStore.get().sessions[G]?.status).toBe("redeeming");
    v.unmount();
  }
});

test("T4 with no readable name the question is generic", () => {
  const v = render(<SwitchSeat gameId={G} name={null} />);
  expect(v.container.textContent).toContain("This device already has a seat in this game.");
});
