# 流水线控制循环（M0）

确定性控制面骨架：控制循环 CLI、证据 Schema/GateEngine、状态分支持久化与工作流映射。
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
| `advance` | 单轮 `sync → 判定 → 动作 → 持久化`：推进状态/写评论/注册 wakeup/派发 |
| `resume` | 中断恢复：先对齐事实再动作，不重复派发 |
| `doctor` | 自检 `multica` CLI、git、状态分支与 schema/fixture 可用性 |
| `schema` | 打印三类证据与哈希链记录的 JSON Schema |

退出码：`0` 正常推进/完成；`20` 需要人工决策（升级出口）；其他非零为运行错误。

## 文件

- `schemas.ts`：zod 定义 `implementation` / `review` / `gate` 证据与哈希链记录，`exportJsonSchemas()` 导出 JSON Schema。
- `fixtures/`：三类样例证据（`implementation.json` / `review.json` / `gate.json`）与导出的 JSON Schema（`json-schema/`）。
- `evidence-chain.ts`：规范化 JSON sha256 哈希链（`prev_hash` + `hash`），篡改任一条记录校验返回 false。
- `gate.ts`：GateEngine，首版规则：`schema`、`evidence_chain`、`required_evidence`、`independent_review`、`commands`、`ci`、`changed_files`。
- `config.ts` + `yaml-lite.ts`：`.pipeline/config.yaml` 读写与最小 YAML 编解码（不引入新依赖）。
- `state-branch.ts`：用 git plumbing + 临时索引读写孤儿分支 `pipeline/state`，不切工作树、不动工作区文件；内容未变化不产生提交。
- `multica-cli.ts`：只通过 `multica` CLI 子进程交互（issue get/children/list/comment add/status/assign/wakeup）。
- `engine.ts`：`syncState` / `computeReadyNodes` / `gateNode` / `advanceState` / `resumeState` / `initPipeline` / `doctorPipeline`。
- `workflow.ts`：状态 → 工位/负责人/agent/证据要求映射与人工评审评论模板，`init` 写入 `pipeline/workflow.yaml`。
- `cli.ts`：命令行入口。

## 状态分支结构

- `pipeline/state.json`：本地状态（issues、nodes、drift、dispatch、wakeups、escalations、run）。
- `pipeline/workflow.yaml`：状态映射、证据要求、人工门禁模板。
- `evidence/<run>/<node>/<seq>.json`：证据记录，只追加，带 `prev_hash` 与 `hash`。

## 测试

```bash
pnpm --filter @multica/custom-omac exec vitest run server/pipeline
pnpm --filter @multica/custom-omac typecheck
pnpm --filter @multica/custom-omac lint
```
