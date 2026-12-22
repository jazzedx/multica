import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import {
  checkIndex,
  classifyPath,
  findViolations,
  globToRegExp,
  loadManifest,
  precheck,
  repoRoot,
} from "./trims.mjs";

const manifest = loadManifest();
const TRIMS = join(import.meta.dirname, "trims.mjs");
const UPSTREAM_MERGE = join(import.meta.dirname, "upstream-merge.sh");

describe("trim guard", () => {
  test("no trimmed upstream content is present in this repository", () => {
    const violations = checkIndex(repoRoot(import.meta.dirname), manifest);
    assert.deepEqual(
      violations.map((v) => (v.kind === "path" ? v.path : `${v.path}:${v.line} ${v.rule}`)),
      [],
      "trimmed upstream content is back; run `node scripts/vertex/trims.mjs prune` and see scripts/vertex/trims.json",
    );
  });

  test("every manifest entry states its reason and compiles", () => {
    for (const entry of [...manifest.forbiddenPaths, ...manifest.mustMatchUpstream, ...manifest.idleUpstreamFiles]) {
      assert.ok(entry.path && entry.reason, `entry ${JSON.stringify(entry)} needs a path and a reason`);
    }
    for (const ref of manifest.forbiddenReferences) {
      assert.ok(ref.id && ref.reason && ref.include.length, `reference ${ref.id} needs an id, a reason and files`);
      assert.doesNotThrow(() => new RegExp(ref.pattern, "gm"), ref.id);
    }
    for (const entry of manifest.idleUpstreamFiles) {
      assert.equal(
        manifest.forbiddenPaths.some((f) => entry.path === f.path || entry.path.startsWith(`${f.path}/`)),
        false,
        `${entry.path} is both idle and forbidden`,
      );
    }
  });

  test("lists every offending path and reference, and nothing else", () => {
    const files = {
      "packages/ee/index.ts": "export {};",
      "packages/ee/secret-scanning/locales/en.json": "{}",
      "server/ee/secretscan/handler.go": "package secretscan",
      "server/cmd/server/ee.go": "package main",
      "apps/web/app/(landing)/page.tsx": "",
      "apps/web/app/llms.txt/route.ts": "",
      "apps/web/package.json": '{ "dependencies": { "@multica/ee": "workspace:*" } }',
      "apps/web/components/web-providers.tsx": 'import { registerEE } from "@multica/ee";\n',
      "apps/web/app/globals.css": '@source "../../../packages/views/**/*.{ts,tsx}";\n@source "../../../packages/ee/**/*.{ts,tsx}";\n',
      "server/sqlc.yaml": 'sql:\n  - engine: "postgresql"\n    queries: "ee/secretscan/queries.sql"\n    gen:\n      go:\n        out: "ee/secretscan/scandb"\n',
      "server/cmd/server/main.go": 'import (\n\t_ "github.com/multica-ai/multica/server/ee"\n)\n',
      "Dockerfile": "COPY server/ee/LICENSE /licenses/\n",
      // Mentions that are not uses.
      "packages/core/projects/folder-tree.ts": "// Folders come from packages/ee; @multica/ee is not here.\n",
      "server/internal/extension/boundary_test.go": 'const eePath = "github.com/multica-ai/multica/server/ee"\n',
      "apps/desktop/src/renderer/src/main.tsx": 'import { registerEE } from "@multica/ee";\n',
      "scripts/check-test-cache-inputs.test.mjs": 'pkg("packages/ee", "@multica/ee");\n',
      "apps/web/app/sitemap.ts": "export default function sitemap() { return []; }\n",
    };
    const violations = findViolations(manifest, Object.keys(files), (path) => files[path] ?? null);
    assert.deepEqual(
      violations.map((v) => (v.kind === "path" ? `path ${v.path}` : `${v.rule} ${v.path}:${v.line}`)),
      [
        "ee-docker-copy Dockerfile:1",
        "path apps/web/app/(landing)/page.tsx",
        "ee-tailwind-source apps/web/app/globals.css:2",
        "path apps/web/app/llms.txt/route.ts",
        "ee-package-import apps/web/components/web-providers.tsx:1",
        "ee-package-import apps/web/package.json:1",
        "path packages/ee/index.ts",
        "path packages/ee/secret-scanning/locales/en.json",
        "path server/cmd/server/ee.go",
        "ee-go-import server/cmd/server/main.go:2",
        "path server/ee/secretscan/handler.go",
        "ee-sqlc-block server/sqlc.yaml:3",
        "ee-sqlc-block server/sqlc.yaml:6",
      ],
    );
  });

  test("classifies conflicts by path", () => {
    const cases = {
      "packages/ee/index.ts": "TRIM",
      "pnpm-lock.yaml": "GENERATED",
      "server/pkg/db/generated/agent.sql.go": "GENERATED",
      "server/cmd/migrate/main.go": "MIGRATION",
      "server/migrations/900_x.up.sql": "MIGRATION",
      "apps/docs/content/docs/shortcuts.ja.mdx": "DOC-LOCALE",
      "packages/views/locales/en/settings.json": "DOC-LOCALE",
      "server/internal/handler/daemon.go": "FEATURE",
      "server/pkg/db/queries/agent.sql": "FEATURE",
    };
    for (const [path, expected] of Object.entries(cases)) {
      assert.equal(classifyPath(manifest, path), expected, path);
    }
    assert.equal(classifyPath(manifest, "server/sqlc.yaml", (p) => p === "server/sqlc.yaml"), "TRIM");
  });

  test("globs keep * within a directory and let ** span them", () => {
    assert.ok(globToRegExp("**/locales/**").test("packages/views/locales/en/a.json"));
    assert.ok(globToRegExp("**/*.md").test("README.md"));
    assert.ok(!globToRegExp("apps/web/**/*.css").test("apps/webx/a.css"));
    assert.ok(!globToRegExp("server/*.go").test("server/a/b.go"));
  });
});

// --- Temporary repository: a fork that trimmed upstream, and an upstream
// release that touches the trimmed paths.

const scratch = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "trims-"));
  scratch.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  const write = (path, content) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  const sqlc = 'version: "2"\nsql:\n  - engine: "postgresql"\n    queries: "pkg/db/queries/"\n';

  git("init", "-q", "-b", "main");
  write("packages/ee/index.ts", "export const v = 1;\n");
  write("apps/web/app/(landing)/page.tsx", "export default 1;\n");
  write("apps/desktop/a.ts", "a\n");
  write("apps/desktop/b.ts", "b\n");
  write("pnpm-lock.yaml", "lock: base\n");
  write("src/feature.ts", "base\n");
  write("README.md", "base\n");
  write("server/sqlc.yaml", sqlc);
  write("server/migrations/001_a.up.sql", "SELECT 1;\n");
  commit("base");

  git("checkout", "-q", "-b", "upstream");
  write("packages/ee/index.ts", "export const v = 2;\n");
  write("packages/ee/secret-scanning/index.ts", "export {};\n");
  write("apps/web/app/(landing)/pricing/page.tsx", "export default 2;\n");
  write("apps/desktop/a.ts", "a upstream\n");
  write("pnpm-lock.yaml", "lock: upstream\n");
  write("src/feature.ts", "upstream\n");
  write("README.md", "upstream\n");
  write("server/sqlc.yaml", `${sqlc}  - engine: "postgresql"\n    queries: "ee/secretscan/queries.sql"\n`);
  write("server/migrations/002_up.up.sql", "SELECT 2;\n");
  write("server/migrations/002_up.down.sql", "SELECT 2;\n");
  commit("upstream release");

  git("checkout", "-q", "main");
  git("rm", "-r", "-q", "packages/ee", "apps/web/app/(landing)");
  write("apps/desktop/b.ts", "b fork\n");
  write("pnpm-lock.yaml", "lock: fork\n");
  write("src/feature.ts", "fork\n");
  write("README.md", "fork\n");
  write("server/sqlc.yaml", `${sqlc}  # fork\n`);
  write("server/migrations/002_fork.up.sql", "SELECT 3;\n");
  commit("fork trims upstream");
  return { dir, git, write, sqlc };
}

function snapshot(git) {
  return {
    refs: git("for-each-ref", "--format=%(refname) %(objectname)"),
    head: git("rev-parse", "HEAD"),
    index: git("ls-files", "-s"),
    status: git("status", "--porcelain", "--untracked-files=all"),
  };
}

describe("upstream merge on a temporary repository", () => {
  test("precheck classifies the trial merge and changes nothing", () => {
    const { dir, git } = makeRepo();
    const before = snapshot(git);

    const report = precheck(dir, "upstream", manifest);
    assert.deepEqual(
      report.conflicts.map((c) => [c.path, c.type, c.class]),
      [
        ["packages/ee/index.ts", "modify/delete", "TRIM"],
        ["pnpm-lock.yaml", "content", "GENERATED"],
        ["README.md", "content", "DOC-LOCALE"],
        ["server/sqlc.yaml", "content", "TRIM"],
        ["src/feature.ts", "content", "FEATURE"],
      ].sort((a, b) => a[0].localeCompare(b[0])),
    );
    assert.deepEqual(report.silentlyReAdded, [
      "apps/web/app/(landing)/pricing/page.tsx",
      "packages/ee/secret-scanning/index.ts",
    ]);
    assert.deepEqual(
      report.referenceViolations.map((v) => `${v.rule} ${v.path}`),
      ["ee-sqlc-block server/sqlc.yaml"],
    );
    assert.deepEqual(report.migrations, [
      { path: "server/migrations/002_up", collidesWith: ["server/migrations/002_fork"] },
    ]);
    assert.deepEqual(report.forkEditsInUpstreamOnlyDirs, ["apps/desktop/b.ts"]);

    const viaScript = spawnSync("bash", [UPSTREAM_MERGE, "precheck", "upstream"], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    assert.equal(viaScript.status, 0, viaScript.stderr);
    assert.match(viaScript.stdout, /set lastMergedUpstreamNumber in server\/internal\/migrations\/migrations_lint_fork_test\.go to 2\./);
    assert.equal(spawnSync("bash", [UPSTREAM_MERGE, "precheck", "no-such-ref"], { cwd: dir, env: GIT_ENV }).status, 2);

    assert.deepEqual(snapshot(git), before, "precheck must not change refs, the index or the working tree");
  });

  test("post prunes trimmed paths, including modify/delete conflicts, and never commits", () => {
    const { dir, git, write, sqlc } = makeRepo();
    const merge = spawnSync("git", ["merge", "-q", "--no-edit", "upstream"], { cwd: dir, env: GIT_ENV });
    assert.equal(merge.status, 1, "the fixture merge must conflict");
    const head = git("rev-parse", "HEAD");

    const run = () => spawnSync("bash", [UPSTREAM_MERGE, "post"], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    const first = run();
    assert.equal(first.status, 1, "conflicts and a forbidden reference are still open");
    assert.deepEqual(
      git("ls-files").split("\n").filter((p) => /^(packages\/ee|apps\/web\/app\/\(landing\))\//.test(p)),
      [],
    );
    assert.deepEqual(git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean).sort(), [
      "README.md",
      "pnpm-lock.yaml",
      "server/sqlc.yaml",
      "src/feature.ts",
    ]);
    assert.equal(git("rev-parse", "HEAD"), head, "post must not commit");

    // Resolve the rest by hand; the desktop edit still differs from upstream.
    git("checkout", "--ours", "--", "README.md", "pnpm-lock.yaml", "src/feature.ts");
    write("server/sqlc.yaml", sqlc);
    git("add", "-A");
    const second = run();
    assert.equal(second.status, 1, "apps/desktop differs from upstream");

    git("checkout", "MERGE_HEAD", "--", "apps/desktop");
    const third = run();
    assert.equal(third.status, 0, third.stdout + third.stderr);
    assert.equal(git("rev-parse", "HEAD"), head);

    git("commit", "-q", "--no-edit");
    assert.equal(spawnSync("node", [TRIMS, "check"], { cwd: dir, env: GIT_ENV }).status, 0);
    assert.equal(readFileSync(join(dir, "apps/desktop/b.ts"), "utf8"), "b\n");
  });

  test("check fails while a forbidden path is tracked", () => {
    const { dir, write, git } = makeRepo();
    write("server/ee/ee.go", "package ee\n");
    git("add", "-A");
    const result = spawnSync("node", [TRIMS, "check"], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    assert.equal(result.status, 1);
  });
});
