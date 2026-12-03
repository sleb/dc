import type { RootOptions } from "react-dom/client";

/** React's default error callbacks write the error to the console, and it may carry view content (WC5). */
export const rootOptions: RootOptions = { onCaughtError: () => {}, onUncaughtError: () => {}, onRecoverableError: () => {} };
