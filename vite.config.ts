import { defineConfig } from "vitest/config";

export default defineConfig({
  clearScreen: false,
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
  build: { rolldownOptions: { input: { main: "index.html", log: "log.html" } } },
  test: { environment: "jsdom", include: ["src/**/*.test.ts"], clearMocks: true },
});
