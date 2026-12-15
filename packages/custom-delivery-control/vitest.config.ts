import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["**/*.test.{ts,tsx}"],
    setupFiles: [fileURLToPath(new URL("../vitest-setup/web-storage.ts", import.meta.url))],
    testTimeout: 20_000,
  },
});
