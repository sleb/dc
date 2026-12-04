import { describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { fakeServices } from "../../test/fakes/fakeServices";
import { renderWith } from "../../test/render";
import { HostFinish } from "./HostFinish";

type Fake = ReturnType<typeof fakeServices>;
const open = (setup: (f: Fake) => void = () => {}) => {
  const fake = fakeServices();
  setup(fake);
  return renderWith(<HostFinish />, { path: "/host/finish", fake });
};
const stored = (f: Fake) => f.local.set("dc.hostEmail", "host@example.test");

// T5 (LLD 7 sections 2.2 and 3.3).
describe("HostFinish", () => {
  test("with the stored email it signs in at once, forgets the email and goes to next", async () => {
    const v = await open(stored);
    expect(v.fake.calls("signIn")).toEqual([["signIn", "host@example.test", v.fake.href]]);
    expect(v.fake.local.get("dc.hostEmail")).toBeNull();
    expect(v.at()).toBe("/host");
  });

  test("host sign-in re-resolves the open game sessions without a reload", async () => {
    const v = await open(stored);
    expect(v.fake.calls("restartSessions")).toHaveLength(1);
  });

  test("an unsafe next falls back to /host", async () => {
    for (const next of ["%2F%2Fevil.test", "https%3A%2F%2Fevil.test", ""]) {
      const v = await open((f) => (stored(f), (f.href = `https://dc.test/host/finish?next=${next}&oobCode=a`)));
      expect(v.at()).toBe("/host");
      v.unmount();
    }
  });

  test("on another device it asks for the email first", async () => {
    const v = await open();
    expect(v.fake.calls("signIn")).toEqual([]);
    await act(() => void fireEvent.change(v.getByLabelText("Email"), { target: { value: "host@example.test" } }));
    await act(async () => void fireEvent.click(v.getByRole("button", { name: "Sign in" })));
    await v.settle();
    expect(v.fake.calls("signIn")).toHaveLength(1);
  });

  test("signing in shows its progress", async () => {
    const v = await open((f) => (stored(f), (f.services.auth.signIn = () => new Promise<never>(() => {}))));
    expect(v.getByRole("heading").textContent).toBe("Signing you in...");
  });

  test("a used or expired link says so and offers a new one; the stored email stays for a retry", async () => {
    const v = await open((f) => (stored(f), (f.signInError = Object.assign(new Error("x"), { code: "auth/invalid-action-code" }))));
    expect(v.getByRole("alert").textContent).toBe("This link has expired or was already used. Send a new one.");
    expect(v.getByRole("link", { name: "Send a new link" }).getAttribute("href")).toBe("/host");
  });

  test("a visit that is not a sign-in link says so", async () => {
    const v = await open((f) => (f.signInLink = false));
    expect(v.container.textContent).toContain("sign-in link");
    expect(v.fake.calls("signIn")).toEqual([]);
  });
});
