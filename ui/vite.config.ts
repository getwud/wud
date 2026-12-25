import { fileURLToPath, URL } from "node:url";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";
import { VitePWA } from "vite-plugin-pwa";

const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf-8"),
) as { version: string };

const isVitest = Boolean(process.env.VITEST);

export default defineConfig({
  base: "./",
  envPrefix: ["VITE_", "VUE_APP_"],
  define: {
    "import.meta.env.VUE_APP_VERSION": JSON.stringify(pkg.version),
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
  },
  plugins: [
    vue(),
    !isVitest && vuetify({ autoImport: true }),
    !isVitest &&
      VitePWA({
        registerType: "autoUpdate",
        injectRegister: false,
        manifest: {
          name: "WUD",
          short_name: "WUD",
          theme_color: "#2563eb",
          background_color: "#0f172a",
          display: "standalone",
          icons: [
            {
              src: "./img/icons/android-chrome-192x192.png",
              sizes: "192x192",
              type: "image/png",
            },
            {
              src: "./img/icons/android-chrome-512x512.png",
              sizes: "512x512",
              type: "image/png",
            },
          ],
        },
        workbox: {
          // index.html is generated dynamically per-request (basepath injection),
          // so it must never be served from the service worker's precache.
          globIgnores: ["**/index.html"],
          navigateFallback: null,
        },
      }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 8080,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/auth": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
  test: {
    pool: "vmThreads",
    environment: "jsdom",
    globals: true,
    clearMocks: true,
    css: false,
    setupFiles: ["./tests/setup-globals.js", "./tests/setup.ts"],
    server: {
      deps: {
        inline: ["vuetify"],
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "html"],
      include: ["src/**/*.{js,ts,vue}"],
      exclude: ["src/main.ts", "src/registerServiceWorker.ts"],
    },
  },
});
