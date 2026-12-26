import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  server: {
    proxy: {
      "/auth": "http://localhost:8080",
      "/world": "http://localhost:8080",
      "/orders": "http://localhost:8080",
      "/events": {
        target: "http://localhost:8080",
        ws: true
      }
    }
  },
  build: {
    outDir: "dist",
    sourcemap: true
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src")
    }
  }
});
