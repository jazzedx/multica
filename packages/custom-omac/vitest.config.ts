import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["**/*.test.{ts,tsx}"],
    setupFiles: ["@multica/vitest-setup/web-storage"],
    testTimeout: 20_000,
  },
});
