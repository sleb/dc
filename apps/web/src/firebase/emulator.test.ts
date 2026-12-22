import { expect, test } from "bun:test";
import type { FirebaseApp } from "firebase/app";
import firebaseConfig from "../../../../firebase.json";
import { connectEmulators, fakeAppCheckToken, type EmulatorDeps } from "./emulator";

const APP = { name: "game-g1" } as FirebaseApp;
const PORTS = firebaseConfig.emulators;

test("T2 App Check first, with a custom provider, then Auth, Firestore and Functions are pointed at the emulators", async () => {
  const log: unknown[][] = [];
  const auth = {} as never;
  const db = {} as never;
  const fns = {} as never;
  let provider: { getToken(): Promise<{ token: string; expireTimeMillis: number }> } | undefined;
  const deps: EmulatorDeps = {
    appCheck: (app, p) => ((provider = p as unknown as typeof provider), log.push(["appCheck", app.name]), { check: true } as never),
    auth: () => auth,
    firestore: () => db,
    functions: (_app, region) => (log.push(["getFunctions", region]), fns),
    connectAuth: (a, url) => void log.push(["auth", a === auth, url]),
    connectFirestore: (d, host, port) => void log.push(["firestore", d === db, host, port]),
    connectFunctions: (f, host, port) => void log.push(["functions", f === fns, host, port]),
  };
  const check = connectEmulators(APP, "us-central1", deps);
  expect(check as unknown).toEqual({ check: true });
  expect(log).toEqual([
    ["appCheck", "game-g1"],
    ["auth", true, `http://127.0.0.1:${PORTS.auth.port}`],
    ["firestore", true, "127.0.0.1", PORTS.firestore.port],
    ["getFunctions", "us-central1"],
    ["functions", true, "127.0.0.1", PORTS.functions.port],
  ]);
  expect((await provider!.getToken()).token).toBe(fakeAppCheckToken);
});

// The functions emulator only decodes the token; it must look like a JWT that has not expired, and be signed by nobody.
test("T2 the fake App Check token is an unsigned, unexpired JWT", () => {
  const [header, body] = fakeAppCheckToken.split(".").slice(0, 2).map((p) => JSON.parse(atob(p.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>);
  expect(header!["alg"]).toBe("none");
  expect(body!["sub"]).toBe("demo-app");
  expect(body!["exp"] as number).toBeGreaterThan(4_000_000_000);
});
