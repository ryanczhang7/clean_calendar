import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { pagesHeadersPreview } from "./src/deploy/pagesHeaders";
import { manifest } from "./src/pwa/manifest";

// CAL-017 Block 2: injectManifest, so src/sw.ts is ours; registration is done
// by src/main.tsx (registerType "prompt", injectRegister false).
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "prompt",
      injectRegister: false,
      manifest,
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,png,webmanifest}"],
      },
    }),
    // CAL-107: the preview serves dist/_headers as Pages does; the browser
    // suite passes the local stack's origins in, connect-src only.
    pagesHeadersPreview({
      extraConnectSrc: process.env.PREVIEW_CSP_EXTRA_CONNECT_SRC,
    }),
  ],
});
