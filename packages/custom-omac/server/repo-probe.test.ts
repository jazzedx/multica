// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeProbeTerms, probeRepo } from "./repo-probe.ts";

const roots: string[] = [];

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "omac-probe-"));
  roots.push(root);
  await mkdir(path.join(root, "packages", "app"), { recursive: true });
  await mkdir(path.join(root, "server"), { recursive: true });
  await writeFile(path.join(root, "packages", "app", "export.ts"), "line1\nconst 导出 = 1;\n导出();\n", "utf8");
  await writeFile(path.join(root, "server", "router.go"), "// 导出接口\n", "utf8");
  await writeFile(path.join(root, "packages", "app", "image.png"), Buffer.from([0x89, 0x50, 0, 1, 2]));
  await writeFile(path.join(root, "packages", "app", "binary.dat"), Buffer.from([0, 1, 2, 3]));
  return root;
}

afterEach(async () => {
  const pending = roots.splice(0);
  for (const root of pending) await rm(root, { recursive: true, force: true });
});

describe("repository impact probe", () => {
  it("normalizes and deduplicates probe terms", () => {
    expect(normalizeProbeTerms([" 导出 ", "导出", "", "Report", "report"])).toEqual(["导出", "Report"]);
  });

  it("finds matching files, lines and services while skipping binary files", async () => {
    const root = await workspace();
    const result = await probeRepo(root, ["导出", "export"]);
    expect(result.terms).toEqual(["导出", "export"]);
    expect(result.truncated).toBe(false);
    expect(result.scannedFiles).toBe(2);
    expect(result.services).toEqual(["packages/app", "server"]);
    expect(result.hits.map((hit) => hit.path)).toEqual([
      "packages/app/export.ts",
      "server/router.go",
    ]);
    expect(result.hits[0]).toMatchObject({
      path: "packages/app/export.ts",
      score: 2,
    });
    expect(result.hits[0]?.matches).toEqual([
      { line: 2, text: "const 导出 = 1;" },
      { line: 3, text: "导出();" },
    ]);
  });

  it("returns an empty result without terms and ignores out-of-root paths", async () => {
    const root = await workspace();
    expect(await probeRepo(root, ["  "])).toEqual({
      terms: [],
      scannedFiles: 0,
      truncated: false,
      services: [],
      hits: [],
    });
  });
});
