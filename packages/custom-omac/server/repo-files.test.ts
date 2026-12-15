import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listRepoFiles } from "./repo-files.ts";

const directories: string[] = [];
async function temp(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "omac-repo-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("listRepoFiles", () => {
  it("ignores generated directories and never follows symlinks outside the workspace", async () => {
    const root = await temp();
    const outside = await temp();
    await mkdir(path.join(root, "src", "nested"), { recursive: true });
    await mkdir(path.join(root, ".git"));
    await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(root, "src", "a.ts"), "a");
    await writeFile(path.join(root, "src", "nested", "b.ts"), "b");
    await writeFile(path.join(root, ".git", "secret"), "secret");
    await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "secret");
    await writeFile(path.join(outside, "outside-secret"), "secret");
    await symlink(outside, path.join(root, "linked-outside"), process.platform === "win32" ? "junction" : "dir");

    const files = await listRepoFiles(root);

    expect(files).toEqual(["src/a.ts", "src/nested/b.ts"]);
    expect(files.some((file) => file.includes("secret") || file.startsWith("../"))).toBe(false);
  });

  it("enforces depth and total limits", async () => {
    const root = await temp();
    await mkdir(path.join(root, "a", "b"), { recursive: true });
    await writeFile(path.join(root, "a", "one.txt"), "1");
    await writeFile(path.join(root, "a", "b", "two.txt"), "2");

    await expect(listRepoFiles(root, { maxDepth: 0 })).resolves.toEqual([]);
    await expect(listRepoFiles(root, { maxFiles: 1 })).resolves.toEqual(["a/b/two.txt"]);
  });
});
