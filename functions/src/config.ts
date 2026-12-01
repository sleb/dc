// Non-secret function params (LLD 0 section 7). `APP_ORIGIN` is the per-environment base of invite and rejoin URLs
// (LLD 4 sections 3.1 and 8.1); the emulator reads `functions/.env.demo-deepcuts`, staging reads its own file. The value
// is read at call time, never at import, so a unit test can set it without a deploy.
import { defineBoolean, defineInt, defineString } from "firebase-functions/params";

export const APP_ORIGIN = defineString("APP_ORIGIN");

/** The room-code lookup window (LLD 4 8.1): 72 h. Past it the code is a miss; the invite link has no expiry. */
export const CODE_WINDOW_MS = defineInt("CODE_WINDOW_MS", { default: 72 * 60 * 60 * 1000 });

/** The code-lookup kill switch (LLD 4 8.3): off makes a code lookup NOT_FOUND while invites keep working. */
export const CODE_LOOKUP_ENABLED = defineBoolean("CODE_LOOKUP_ENABLED", { default: true });

/** The origin without a trailing slash, so `${appOrigin()}/g/{id}` is one slash. */
export const appOrigin = (): string => APP_ORIGIN.value().replace(/\/+$/, "");
