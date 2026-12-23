import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ["@multica/vitest-setup/web-storage"],
    include: ["**/*.test.{ts,tsx}"],
    passWithNoTests: true,
    // See packages/views/vitest.config.ts: the 5000ms default is crossed by
    // ordinary cases once a whole-repo run saturates the CPU.
    testTimeout: 20_000,
  },
});
