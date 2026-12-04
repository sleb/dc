import { expect, test } from "bun:test";
import { raw } from "../../test/fixtures";
import { seatName } from "./seatName";

const doc = raw("lobby__player");
const never = () => new Promise<void>(() => {});

// T13 (#48): the "Switch to this link?" question names the current seat from one read of its own view.
test("T13 the name is the player's own entry in the view; anything else gives null", async () => {
  expect(await seatName("p_aaaaaaab", async () => doc, never)).toBe("Name1");
  expect(await seatName("p_zzzzzzzz", async () => doc, never)).toBeNull();
  for (const bad of [undefined, null, {}, { view: null }, { view: { players: "x" } }, { view: { players: [{ id: "p_aaaaaaab" }] } }]) {
    expect(await seatName("p_aaaaaaab", async () => bad, never)).toBeNull();
  }
});

test("T13 a read that fails, or hangs past the wait, gives null", async () => {
  expect(await seatName("p_aaaaaaab", async () => Promise.reject(new Error("denied")), never)).toBeNull();
  expect(await seatName("p_aaaaaaab", () => new Promise(() => {}), async () => {})).toBeNull();
});
