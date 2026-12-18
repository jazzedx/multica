import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import BalancedSequencer from "./test/balanced-sequencer";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    // On shared CI runners, concurrent builds can push DOM tests past five seconds.
    testTimeout: process.env.CI ? 20_000 : 5_000,
    setupFiles: ["./test/setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    sequence: { sequencer: BalancedSequencer },
  },
});
