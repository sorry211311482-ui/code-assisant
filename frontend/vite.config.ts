import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const fallbackBackend = env.BACKEND_PORT
    ? `http://127.0.0.1:${env.BACKEND_PORT}`
    : "http://127.0.0.1:8000";
  const apiTarget = env.VITE_API_PROXY_TARGET || env.VITE_API_BASE_URL || fallbackBackend;

  return {
    // Separate temporary Live test caches also isolate Vite's per-project command lock.
    cacheDir: process.env.CODE_ASSISANT_VITE_CACHE_DIR,
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      strictPort: true,
    },
  };
});
