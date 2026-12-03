import type { FirebaseApp } from "firebase/app";
import { initializeAuth, type Auth } from "firebase/auth";

export function authOf(_app: FirebaseApp, _init: typeof initializeAuth = initializeAuth): Auth {
  throw new Error("not built");
}
