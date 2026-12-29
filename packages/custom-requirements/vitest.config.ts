import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["**/*.test.{ts,tsx}"],
    setupFiles: ["@multica/vitest-setup/web-storage"],
    // See packages/views/vitest.config.ts: the 5000ms default is crossed by
    // ordinary cases once a whole-repo run saturates the CPU.
    testTimeout: 20_000,
  },
});
