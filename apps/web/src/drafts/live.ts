// The real clock and mirror binding for the draft store (LLD 7 sections 6.1 and 6.3). Tests inject their own runtime.
import { safeLocal } from "../lib/storage";
import type { DraftRuntime } from "./draftStore";

export function realDraftRuntime(): DraftRuntime {
  return {
    local: safeLocal,
    after: (ms, cb) => {
      const timer = window.setTimeout(cb, ms);
      return () => window.clearTimeout(timer);
    },
    now: () => Date.now(),
    online: (cb) => {
      window.addEventListener("online", cb);
      return () => window.removeEventListener("online", cb);
    },
  };
}
