// Preloaded by `bun run test:web` only. It registers happy-dom's globals (document, window, ...), so it must never run in
// the root `test` process (guard: packages/engine/test/leak-guard.test.ts). LLD 0 section 6, LLD 7 OQ10.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach } from "bun:test";

GlobalRegistrator.register();

// bun:test has no automatic Testing Library cleanup: unmount between tests so queries never see an earlier render.
// Imported after register(): Testing Library binds `document` when it loads.
const { cleanup } = await import("@testing-library/react");
afterEach(cleanup);
