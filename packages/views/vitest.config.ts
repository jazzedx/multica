import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import BalancedSequencer from "./test/balanced-sequencer";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    pool: "vmThreads",
    vmMemoryLimit: "512MB",
    globals: true,
    // The full DOM suite runs many browser-like tests in parallel. On a busy
    // developer machine the same work can exceed five seconds, just as it can
    // on shared CI runners.
    testTimeout: 20_000,
    setupFiles: ["./test/setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    sequence: { sequencer: BalancedSequencer },
    // Vitest's 5000ms default leaves no headroom for this suite: a whole-repo
    // `turbo test` runs several jsdom packages at once, and cases that finish
    // in ~5s on an idle machine cross the default as soon as the run is
    // CPU-saturated. A per-case timeout is the ceiling for a hung test, not a
    // performance budget, so it is set once here rather than per file.
  },
});
