// The guard covers a failure that is invisible until a run is CPU-saturated: a
// config that drops `testTimeout` still passes on an idle machine, so nothing
// reports it. These fixtures prove the check still sees each shape.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { declaredTestTimeout } from "./check-vitest-timeouts.mjs";

const script = resolve(import.meta.dirname, "check-vitest-timeouts.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vitest-timeouts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write("pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
  const pkg = (dir) => write(`${dir}/package.json`, JSON.stringify({ name: `@multica/${dir.split("/")[1]}` }));
  const check = () => {
    const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const passes = (message) => {
    const { status, output } = check();
    assert.equal(status, 0, `${message}\n${output}`);
  };
  const failsNaming = (names, message) => {
    const { status, output } = check();
    assert.equal(status, 1, `${message}\n${output}`);
    for (const name of names) assert.ok(output.includes(name), `should name ${name}\n${output}`);
  };
  return { write, pkg, passes, failsNaming };
}

const config = (body) => `import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  test: {\n${body}\n  },\n});\n`;

test("a config with no testTimeout fails and is named until it declares one", (t) => {
  const { write, pkg, passes, failsNaming } = fixture(t);
  pkg("packages/views");
  write("packages/views/vitest.config.ts", config('    environment: "jsdom",'));
  failsNaming(["packages/views/vitest.config.ts", "5000ms"], "the default must not pass silently");
  write("packages/views/vitest.config.ts", config('    environment: "jsdom",\n    testTimeout: 20_000,'));
  passes("an explicit timeout should satisfy the check");
});

test("a timeout below the floor fails even though it is explicit", (t) => {
  const { write, pkg, passes, failsNaming } = fixture(t);
  pkg("packages/ui");
  write("packages/ui/vitest.config.ts", config("    testTimeout: 5000,"));
  failsNaming(["packages/ui/vitest.config.ts", "5000ms", "15000ms"], "the default restated is still the default");
  write("packages/ui/vitest.config.ts", config("    testTimeout: 15_000,"));
  passes("the floor itself should be accepted");
});

test("a commented-out or stringified testTimeout does not vouch for a config", () => {
  const source = config([
    "    // testTimeout: 20_000,",
    '    note: "testTimeout: 20000",',
  ].join("\n"));
  assert.equal(declaredTestTimeout(source, "vitest.config.ts"), null);

  const declared = config("    testTimeout: 20_000,");
  assert.equal(declaredTestTimeout(declared, "vitest.config.ts"), 20_000);
});

test("a non-numeric testTimeout is not read as a declared ceiling", () => {
  assert.equal(declaredTestTimeout(config("    testTimeout: TIMEOUT,"), "vitest.config.ts"), null);
  assert.equal(declaredTestTimeout(config('    testTimeout: "20000",'), "vitest.config.ts"), null);
});

test("apps/mobile is exempt and a workspace with no Vitest config is not checked", (t) => {
  const { write, pkg, passes } = fixture(t);
  pkg("apps/mobile");
  write("apps/mobile/vitest.config.ts", config('    environment: "node",'));
  pkg("apps/collab");
  passes("mobile is filtered out of `pnpm test`, and collab declares no config");
});
