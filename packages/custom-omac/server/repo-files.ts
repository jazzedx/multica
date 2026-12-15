import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".omac",
  ".next",
  ".turbo",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
]);

export interface RepoScanOptions {
  maxDepth?: number;
  maxFiles?: number;
}

export async function listRepoFiles(
  workspaceDir: string,
  options: RepoScanOptions = {},
): Promise<string[]> {
  const root = path.resolve(workspaceDir);
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Workspace root must be a real directory");
  }
  const maxDepth = options.maxDepth ?? 8;
  const maxFiles = options.maxFiles ?? 2_000;
  const files: string[] = [];

  async function walk(directory: string, depth: number): Promise<void> {
    if (files.length >= maxFiles) return;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name) && depth < maxDepth) {
          await walk(absolute, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (relative.startsWith("../") || path.isAbsolute(relative)) continue;
      files.push(relative);
    }
  }

  await walk(root, 0);
  return files;
}
