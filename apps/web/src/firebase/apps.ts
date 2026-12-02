import type { FirebaseApp } from "firebase/app";
export type AppsDeps = {
  find(name: string): FirebaseApp | undefined;
  create(name: string): FirebaseApp;
  appCheck(app: FirebaseApp): void;
  firestore(app: FirebaseApp): void;
};
export function defaultApp(_deps: AppsDeps): FirebaseApp {
  throw new Error("not implemented");
}
export function gameApp(_gameId: string, _deps: AppsDeps): FirebaseApp {
  throw new Error("not implemented");
}
