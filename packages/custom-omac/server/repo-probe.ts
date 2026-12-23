import { lstat, open } from "node:fs/promises";
import path from "node:path";
import type { RepoProbeHit, RepoProbeMatch, RepoProbeResult } from "../model.ts";
import { listRepoFiles } from "./repo-files.ts";

const MAX_PROBE_FILES = 2_000;
const MAX_PROBE_FILE_BYTES = 256 * 1024;
const MAX_PROBE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_PROBE_HITS = 30;
const MAX_MATCHES_PER_FILE = 8;
const MAX_TERMS = 30;
const MAX_LINE_LENGTH = 200;

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".bmp", ".pdf",
  ".zip", ".gz", ".tgz", ".tar", ".7z", ".woff", ".woff2", ".ttf", ".otf",
  ".mp3", ".mp4", ".mov", ".wav", ".wasm", ".node", ".so", ".dll", ".exe",
  ".class", ".jar", ".lockb",
]);

export function normalizeProbeTerms(terms: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term.slice(0, 200));
    if (result.length >= MAX_TERMS) break;
  }
  return result;
}

function serviceOf(file: string): string {
  const parts = file.split("/");
  if ((parts[0] === "apps" || parts[0] === "packages") && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || file;
}

async function readProbeBytes(filePath: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(Math.min(maxBytes, stat.size));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * Bounded, deterministic repository impact scan. Reads at most a fixed number
 * of small text files under the workspace root and returns the strongest term
 * matches grouped by file and service.
 */
export async function probeRepo(
  workspaceDir: string,
  inputTerms: string[],
): Promise<RepoProbeResult> {
  const terms = normalizeProbeTerms(inputTerms);
  if (terms.length === 0) {
    return { terms: [], scannedFiles: 0, truncated: false, services: [], hits: [] };
  }
  const root = path.resolve(workspaceDir);
  const files = await listRepoFiles(root);
  const haystacks = terms.map((term) => term.toLowerCase());
  const hits: RepoProbeHit[] = [];
  let scannedFiles = 0;
  let scannedBytes = 0;
  let truncated = files.length > MAX_PROBE_FILES;

  for (const relative of files.slice(0, MAX_PROBE_FILES)) {
    if (scannedBytes >= MAX_PROBE_TOTAL_BYTES) {
      truncated = true;
      break;
    }
    const extension = path.extname(relative).toLowerCase();
    if (BINARY_EXTENSIONS.has(extension)) continue;
    const resolved = path.resolve(root, relative);
    const within = path.relative(root, resolved);
    if (within.startsWith("..") || path.isAbsolute(within)) continue;
    const remaining = Math.min(MAX_PROBE_FILE_BYTES, MAX_PROBE_TOTAL_BYTES - scannedBytes);
    const buffer = await readProbeBytes(resolved, remaining);
    if (!buffer || buffer.length === 0) continue;
    if (buffer.includes(0)) continue;
    scannedFiles += 1;
    scannedBytes += buffer.length;
    const text = buffer.toString("utf8");
    const lines = text.split(/\r?\n/);
    const matches: RepoProbeMatch[] = [];
    let score = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const lower = line.toLowerCase();
      let lineMatched = false;
      for (const haystack of haystacks) {
        if (!lower.includes(haystack)) continue;
        lineMatched = true;
        score += 1;
      }
      if (lineMatched && matches.length < MAX_MATCHES_PER_FILE) {
        matches.push({ line: index + 1, text: line.trim().slice(0, MAX_LINE_LENGTH) });
      }
    }
    if (score > 0) {
      hits.push({ path: relative, score, matches });
    }
  }

  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  if (hits.length > MAX_PROBE_HITS) truncated = true;
  const top = hits.slice(0, MAX_PROBE_HITS);
  const services = [...new Set(top.map((hit) => serviceOf(hit.path)))].sort();
  return {
    terms,
    scannedFiles,
    truncated,
    services,
    hits: top,
  };
}
