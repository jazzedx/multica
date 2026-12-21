import { describe, expect, it } from "vitest";
import { spawnRunner } from "./runner.ts";

describe("spawnRunner", () => {
  it("captures stdout, stderr and exit code", async () => {
    const result = await spawnRunner(process.execPath, ["-e", "process.stdout.write('ok'); process.exit(3)"]);
    expect(result.stdout).toBe("ok");
    expect(result.exitCode).toBe(3);
  });

  it("kills the child and returns exit code 124 when the timeout elapses", async () => {
    const result = await spawnRunner(
      process.execPath,
      ["-e", "setTimeout(() => {}, 10000)"],
      { timeoutMs: 100 },
    );
    expect(result.exitCode).toBe(124);
    expect(result.stderr).toContain("timed out");
  });
});
