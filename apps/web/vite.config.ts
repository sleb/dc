import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const TOKEN_VAR = "VITE_APPCHECK_DEBUG_TOKEN";

// LLD 7 section 3.1, LLD 0 section 7: the App Check debug token exists only in staging builds. Any other build mode
// (production, emulator) that has it in its environment fails instead of shipping it.
export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode !== "staging" && loadEnv(mode, import.meta.dirname, "VITE_")[TOKEN_VAR]) {
    throw new Error(`${TOKEN_VAR} is set for a "${mode}" build. The debug token is allowed only in staging builds; unset it.`);
  }
  if (command === "build" && !loadEnv(mode, import.meta.dirname, "VITE_")["VITE_APP_ENV"]) {
    throw new Error(`No VITE_APP_ENV for mode "${mode}": apps/web/.env.${mode} is missing or incomplete.`);
  }
  // LLD 7 section 10.1: Firestore imports `re2js` for pipeline regexes only; stubbed to stay in the entry budget.
  const alias = [{ find: /^re2js$/, replacement: resolve(import.meta.dirname, "re2js-stub.js") }];
  // LLD 7 sections 8.3-8.4: one worker at /sw.js, the shell precache and a prompt update. Push is M6.
  const pwa = VitePWA({
    strategies: "injectManifest",
    srcDir: "src/sw",
    filename: "sw.ts",
    registerType: "prompt",
    injectRegister: false,
    // The same icon is listed for `any` and `maskable`; the plugin would add it to the precache manifest twice, and
    // `cache.addAll` rejects a duplicate request, so the public icon is precached once by `globPatterns` instead.
    includeManifestIcons: false,
    manifest: {
      id: "/",
      name: "Deep Cuts",
      short_name: "Deep Cuts",
      start_url: "/",
      scope: "/",
      display: "standalone",
      launch_handler: { client_mode: "navigate-existing" },
      background_color: "#fafaf7",
      theme_color: "#121212",
      icons: [
        { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
      ],
    },
    injectManifest: {
      globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      maximumFileSizeToCacheInBytes: 1_500_000,
    },
  });
  return { plugins: [react(), tailwindcss(), pwa], resolve: { alias } };
});
