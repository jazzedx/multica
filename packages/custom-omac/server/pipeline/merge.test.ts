import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendToChain, verifyEvidenceChain } from "./evidence-chain.ts";
import { gateNode, loadState, mergeNode, syncState } from "./engine.ts";
import { spawnRunner } from "./runner.ts";
import type { EvidencePayload } from "./schemas.ts";
import { makeDeps, makeIssue, readFixture } from "./test-support.ts";

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await spawnRunner("git", args, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.exitCode}): ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function seedPassingNode(cwd: string): Promise<{
  deps: ReturnType<typeof makeDeps>["deps"];
  store: ReturnType<typeof makeDeps>["store"];
  multica: ReturnType<typeof makeDeps>["multica"];
}> {
  const { deps, multica, store } = makeDeps({ cwd });
  multica.addIssue(makeIssue("root", { identifier: "MULT-196" }));
  await syncState(deps);
  const implementation = {
    ...((await readFixture("implementation")) as EvidencePayload),
    node_id: "root",
    changed_files: ["docs/branch-naming.md"],
  } as EvidencePayload;
  const review = {
    ...((await readFixture("review")) as EvidencePayload),
    node_id: "root",
  } as EvidencePayload;
  const first = appendToChain([], implementation);
  const second = appendToChain([first], review);
  await store.writeFiles([
    { path: "evidence/run-test/root/1.json", content: `${JSON.stringify(first, null, 2)}\n` },
    { path: "evidence/run-test/root/2.json", content: `${JSON.stringify(second, null, 2)}\n` },
  ]);
  await gateNode(deps, { node: "root", ci: { status: "success" } });
  return { deps, store, multica };
}

async function createMergeRepo(): Promise<{ dir: string; baseCommit: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-merge-"));
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.name", "Pipeline Test"]);
  await git(dir, ["config", "user.email", "pipeline@test.local"]);
  await mkdir(path.join(dir, "docs"), { recursive: true });
  await writeFile(path.join(dir, "docs", "branch-naming.md"), "# Branch naming\n", "utf8");
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "-m", "MULT-1 chore: initial commit"]);
  const baseCommit = await git(dir, ["rev-parse", "HEAD"]);
  await git(dir, ["branch", "pilot/main"]);
  await git(dir, ["checkout", "-b", "xuhaibo/fea_196"]);
  await writeFile(
    path.join(dir, "docs", "branch-naming.md"),
    "# Branch naming\n\n## 提交信息前缀\n- MULT-<编号>\n",
    "utf8",
  );
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "-m", "MULT-196 docs(branch-naming): 补充提交信息前缀"]);
  return { dir, baseCommit };
}

describe("pipeline merge (squash)", () => {
  it("squash-merges the source branch into the target and records merge evidence", async () => {
    const { dir, baseCommit } = await createMergeRepo();
    const { deps, store } = await seedPassingNode(dir);
    try {
      const prUrl = "https://gl.poissonsoft.com/yf26003/ps-harness-platform/-/merge_requests/91";
      const result = await mergeNode(deps, {
        node: "root",
        sourceBranch: "xuhaibo/fea_196",
        targetBranch: "pilot/main",
        prUrl,
        mergedBy: "pipeline-bot",
      });

      expect(result.appended).toBe(true);
      expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(result.changedFiles).toEqual(["docs/branch-naming.md"]);
      expect(result.record.type).toBe("merge");
      expect(result.record.type === "merge" ? result.record.pr_url : "").toBe(prUrl);
      expect(result.evidenceHash).toBe(result.record.hash);

      const parents = (await git(dir, ["log", "-1", "--format=%P", "pilot/main"])).split(/\s+/);
      expect(parents).toEqual([baseCommit]);
      const merged = await git(dir, ["show", "pilot/main:docs/branch-naming.md"]);
      expect(merged).toContain("提交信息前缀");
      const message = await git(dir, ["log", "-1", "--format=%s", "pilot/main"]);
      expect(message).toContain("MULT-196");

      const files = (await store.listFiles("evidence/run-test/root/")).sort();
      expect(files).toHaveLength(4);
      const raw: unknown[] = [];
      for (const file of files) {
        raw.push(JSON.parse((await store.readText(file)) ?? "null"));
      }
      expect(verifyEvidenceChain(raw).valid).toBe(true);

      const state = await loadState(store, deps.config);
      expect(state?.nodes.root?.merge_commit).toBe(result.commit);
      expect(state?.nodes.root?.merge_pr_url).toBe(prUrl);

      const repeat = await mergeNode(deps, {
        node: "root",
        sourceBranch: "xuhaibo/fea_196",
        targetBranch: "pilot/main",
        prUrl,
        mergedBy: "pipeline-bot",
      });
      expect(repeat.appended).toBe(false);
      expect(repeat.commit).toBe(result.commit);
      expect((await store.listFiles("evidence/run-test/root/")).length).toBe(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to merge a node without a passing gate or with a non-squash strategy", async () => {
    const { dir } = await createMergeRepo();
    const { deps, multica } = makeDeps({ cwd: dir, config: { merge_strategy: "merge" } });
    multica.addIssue(makeIssue("root", { identifier: "MULT-196" }));
    await syncState(deps);
    try {
      await expect(
        mergeNode(deps, {
          node: "root",
          sourceBranch: "xuhaibo/fea_196",
          targetBranch: "pilot/main",
          prUrl: "https://gl.example/mr/1",
          mergedBy: "pipeline-bot",
        }),
      ).rejects.toThrow(/gate|squash/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
