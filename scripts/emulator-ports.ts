import { readFileSync } from "node:fs";

interface FirebaseConfig {
  emulators: {
    auth: { port: number };
    firestore: { port: number };
    functions: { port: number };
    hosting: { port: number };
  };
}

const config = JSON.parse(readFileSync(new URL("../firebase.json", import.meta.url), "utf8")) as FirebaseConfig;

/** The emulator ports from `firebase.json`, the one place they are configured. */
export const PORT = {
  auth: config.emulators.auth.port,
  firestore: config.emulators.firestore.port,
  functions: config.emulators.functions.port,
  hosting: config.emulators.hosting.port,
};

export const HOST = "127.0.0.1";

export type EmulatorName = keyof typeof PORT;

/** `host:port` for an emulator, as the Firebase SDK and environment variables expect it. */
export const emulatorHost = (name: EmulatorName): string => `${HOST}:${PORT[name]}`;

/** `http://host:port` for an emulator. */
export const emulatorOrigin = (name: EmulatorName): string => `http://${emulatorHost(name)}`;
