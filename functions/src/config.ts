// Non-secret function params (LLD 0 section 7). `APP_ORIGIN` is the per-environment base of invite and rejoin URLs
// (LLD 4 sections 3.1 and 8.1); the emulator reads `functions/.env.demo-deepcuts`, staging reads its own file. The value
// is read at call time, never at import, so a unit test can set it without a deploy.
import { defineString } from "firebase-functions/params";

export const APP_ORIGIN = defineString("APP_ORIGIN");

/** The origin without a trailing slash, so `${appOrigin()}/g/{id}` is one slash. */
export const appOrigin = (): string => APP_ORIGIN.value().replace(/\/+$/, "");
