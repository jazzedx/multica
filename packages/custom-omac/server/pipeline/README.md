# 流水线控制循环（M0–M1）

确定性控制面：控制循环 CLI、证据 Schema/GateEngine、状态分支持久化、有界返工与 `squash` 合并。
所有文件收在 `packages/custom-omac/server/pipeline/`，不改动上游代码与 lockfile。

## 运行

```bash
node --experimental-strip-types packages/custom-omac/server/pipeline/cli.ts <command> [options]
```

命令（均幂等）：

| 命令 | 说明 |
| --- | --- |
| `init` | 生成 `.pipeline/config.yaml`，在 `pipeline/state` 分支写入初始 `pipeline/state.json` 与 `pipeline/workflow.yaml` |
| `sync` | 用 `multica issue get/children` 对齐状态并记录漂移；无变化不写状态分支 |
| `next` | 按 DAG 依赖与 `max_parallel` 计算就绪节点 |
| `gate <node>` | 读取该节点证据链，执行门禁规则并追加结构化 `gate` 报告 |
| `advance` | 单轮 `sync → 判定 → 动作 → 持久化`：推进状态/写评论/注册 wakeup/派发/生成 fix 节点与改接下游依赖/超限升级（退出码 `20`） |
| `resume` | 中断恢复：先对齐事实再动作，不重复派发 |
| `merge <node>` | 按 `merge_strategy: squash` 用 git plumbing 合并 source→target，追加 `merge` 证据（commit、PR 链接、变更文件） |
| `state-sync` | 把本地 `pipeline/state` 与控制台状态仓库三方合并并快进推送（不触碰工作树；冲突时报告路径且不改写任一侧） |
| `doctor` | 自检 `multica` CLI、git、状态分支与 schema/fixture 可用性 |
| `schema` | 打印四类证据与哈希链记录的 JSON Schema |

退出码：`0` 正常推进/完成；`20` 需要人工决策（升级出口）；其他非零为运行错误。

## 有界返工

- 门禁失败且未超 `max_retries` 时，`advance` 在根 issue 下创建 `fix` 子 issue 节点、写返工评论，并记录 attempt（gate hash、原因、证据路径、fix 节点）；下游依赖从失败节点改接到 fix 节点。
- 重试计数与 attempt 记录写在节点（lineage root）上并持久化到 `pipeline/state` 分支；超过 `max_retries` 时标记 `escalated`、写入升级评论（失败原因、尝试记录、建议选项）并以配置的 `escalation_exit_code`（默认 `20`）退出。
- fix 节点门禁通过后，其 lineage 根节点自动置为 `passed`；lineage 已 `escalated` 时，其遗留 pending fix 节点不再进入就绪集合（`computeReadyNodes`）。

## 合并

- `merge <node> --source-branch <ref> --target-branch <local-branch> --pr-url <url>` 使用 `git merge-tree --write-tree` + `commit-tree` + `update-ref` 生成单父提交的 squash 合并提交，不切换当前工作树分支。
- 合并结果以 `merge` 证据（`commit`、`strategy`、`source_branch`、`target_branch`、`pr_url`、`changed_files`）追加进该节点证据哈希链，并更新节点 `merge_commit` / `merge_pr_url`。

## 文件

- `schemas.ts`：zod 定义 `implementation` / `review` / `gate` / `merge` 证据与哈希链记录，`exportJsonSchemas()` 导出 JSON Schema。
- `fixtures/`：样例证据与导出的 JSON Schema。
- `evidence-chain.ts`：规范化 JSON sha256 哈希链（`prev_hash` + `hash`），篡改任一条记录校验返回 false。
- `gate.ts`：GateEngine，规则：`schema`、`evidence_chain`、`required_evidence`、`independent_review`、`commands`、`ci`、`changed_files`。
- `config.ts` + `yaml-lite.ts`：`.pipeline/config.yaml` 读写与最小 YAML 编解码（不引入新依赖）。
- `state-branch.ts`：用 git plumbing + 临时索引读写孤儿分支 `pipeline/state`，不切工作树、不动工作区文件；内容未变化不产生提交。
- `multica-cli.ts`：只通过 `multica` CLI 子进程交互（issue get/children/list/create/update/comment add/status/assign/wakeup）。
- `engine.ts`：`syncState` / `computeReadyNodes` / `gateNode` / `advanceState` / `resumeState` / `mergeNode` / `initPipeline` / `doctorPipeline`。
- `driver.ts`：自动驱动一轮 tick（发现项目内新 Issue → start → sync/gate/advance → 幂等补建人工门禁 wakeup → 推送控制台状态），另见 `DRIVER.md`。
- `state-sync.ts`：与控制台状态仓库 fetch/合并/非强推 push（驱动侧 `RemoteStateSync`）；`publishStateBranch()` 供本地写入后发布，不触碰工作树、冲突只报告不改写。
- `state-publish-cli.ts`：供 `reference-transaction` hook 调用的本地发布入口（Node 原生剥离类型，不依赖工作区工具链）。
- `state-branch.ts`：写入后可配置 `publishRemote`，提交成功即发布到控制台状态仓库；`resolveConsoleStateRemote()` 依次读取 `--state-remote`、`PIPELINE_CONSOLE_STATE_REMOTE`、git remote `console`。
- `lock.ts`：单实例互斥锁（独占锁文件 + PID 存活检查 + 过期回收）。
- `deploy/`：dev-server systemd service/timer 与安装/卸载脚本（运维步骤见 `DRIVER.md`）；`install-local-state-sync.sh` 在本地 clone 安装自动发布 hook。
- `workflow.ts`：状态 → 工位/负责人/agent/证据要求映射与人工评审评论模板，`init` 写入 `pipeline/workflow.yaml`。
- `cli.ts`：命令行入口。

## 状态分支结构

- `pipeline/state.json`：本地状态（issues、nodes、drift、dispatch、wakeups、escalations、run）；节点记录 `kind`、`fix_of`、`deps`、`retries`、`attempts`、`merge_commit`、`merge_pr_url` 等。
- `pipeline/workflow.yaml`：状态映射、证据要求、人工门禁模板。
- `evidence/<run>/<node>/<seq>.json`：证据记录，只追加，带 `prev_hash` 与 `hash`。

## 测试

```bash
pnpm --filter @multica/custom-omac exec vitest run server/pipeline
pnpm --filter @multica/custom-omac typecheck
pnpm --filter @multica/custom-omac lint
```
