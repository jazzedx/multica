// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

let root, scripts, marker, voiceMarker;

// The stub PATH holds a copy of the running Node binary so the scripts under
// test spawn in an isolated environment. That copy is ~90MB: rebuilding it per
// test doubled the disk I/O of this file, which is what pushed the two cases
// past the 20s ceiling once a whole-repo `turbo test` saturated the machine.
// The stubs are stateless, so build them once for the file.
const bin = mkdtempSync(join(tmpdir(), "multica-package-cli-bin-"));

beforeAll(() => {
  // Isolate PATH so no Go toolchain or real Electron packager is used.
  if (process.platform === "win32") {
    copyFileSync(process.execPath, join(bin, "node.exe"));
    writeFileSync(join(bin, "electron-vite.cmd"), "@exit /b 0\r\n");
    writeFileSync(join(bin, "electron-builder.cmd"), '@echo %*>>"%BUILDER_MARKER%"\r\n');
  } else {
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "electron-vite"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "electron-builder"), '#!/bin/sh\necho "$*" >> "$BUILDER_MARKER"\n', { mode: 0o755 });
  }
});

afterAll(() => rmSync(bin, { recursive: true, force: true }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "multica-package-cli-"));
  scripts = join(root, "apps", "desktop", "scripts");
  marker = join(root, "builder-args.txt");
  voiceMarker = join(root, "voice-args.jsonl");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(marker, "");
  writeFileSync(voiceMarker, "");
  for (const script of ["bundle-cli.mjs", "package.mjs"]) {
    copyFileSync(fileURLToPath(new URL(script, import.meta.url)), join(scripts, script));
  }
  // Record staging without loading the native engine or fetching packages.
  writeFileSync(join(scripts, "bundle-voice-engine.mjs"), `
    import { appendFileSync } from "node:fs";
    appendFileSync(process.env.VOICE_MARKER, JSON.stringify(process.argv.slice(2)) + "\\n");
  `);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function runScript(name, args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") delete env[key];
  }
  const result = spawnSync(process.execPath, [join(scripts, name), ...args], {
    env: { ...env, PATH: bin, BUILDER_MARKER: marker, VOICE_MARKER: voiceMarker },
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return result;
}

// Each case spawns real Node processes, so it is bound by process start-up and
// disk I/O rather than by anything this file can make cheaper. A whole-repo
// `turbo test` runs these alongside every other package's workers, and the two
// cases were measured at 17-34s there — past the 20s package ceiling. The
// ceiling is a hang detector, not a budget, so these two get their own.
const SPAWN_TIMEOUT = 60_000;

it("allows development without a CLI but refuses to package that target", () => {
  const dev = runScript("bundle-cli.mjs", ["--target-platform", "win32", "--target-arch", "x64"]);
  expect(dev.status).toBe(0);

  const result = runScript("package.mjs", ["--win", "--x64"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Packaging Windows x64 requires a bundled CLI");
  expect(result.stderr).not.toContain("at main (");
  expect(readFileSync(marker, "utf8")).toBe("");
  expect(readFileSync(voiceMarker, "utf8")).toBe("");
}, SPAWN_TIMEOUT);

it("packages the available x64 CLI and stops before the missing arm64 target", () => {
  const prebuilt = join(root, "server", "bin", "windows-amd64");
  mkdirSync(prebuilt, { recursive: true });
  writeFileSync(join(prebuilt, "multica.exe"), "x64 fixture");

  const result = runScript("package.mjs", ["--win", "--x64", "--arm64"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Packaging Windows arm64 requires a bundled CLI");
  const calls = readFileSync(marker, "utf8").trim().split(/\r?\n/);
  expect(calls).toHaveLength(1);
  expect(calls[0].split(" ")).toContain("--x64");
  expect(calls[0]).not.toContain("--arm64");
  const voiceCalls = readFileSync(voiceMarker, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
  expect(voiceCalls).toEqual([
    ["--target-platform", "win32", "--target-arch", "x64", "--required"],
  ]);
}, SPAWN_TIMEOUT);
