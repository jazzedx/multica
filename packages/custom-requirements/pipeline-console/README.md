# FlowPilot 控制台（`/cockpit/pipeline`）

研发流水线控制台的实现与使用说明。页面在 `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/pipeline` 挂载，组件与纯模型收在 `packages/custom-requirements/pipeline-console/`，服务端读写收在 `packages/custom-requirements/server/pipeline-console/`，接口路由在 `apps/web/app/pipeline-console/`。

## 页面

| 页面 | 数据来源 | 写回通道 |
| --- | --- | --- |
| 01 运行总览 / 02 运行详情 | `pipeline/state` 分支（`git show` 只读） | 无 |
| 03 待我确认 | 状态分支 + Multica Issue 事实 | `decisions/<id>.json` + Issue 评论/状态（`POST /pipeline-console/decision`） |
| 04 追溯链 | 状态分支证据链复算 | 无 |
| 05 工作流定义 | 状态分支 `pipeline/workflow.yaml` | 校验后写回状态分支 `pipeline/workflow.yaml`（`POST /pipeline-console/workflow`） |
| 06 证据库 | 状态分支 `evidence/<run>/<node>/<seq>.json` | 无 |
| 07 设置 | 仓库 `.pipeline/config.yaml`（沿用 `pipeline/config.ts` 的 zod schema） | 校验后原子写入 `.pipeline/config.yaml`（`PUT /pipeline-console/config`） |

所有接口都走浏览器同源调用 `/pipeline-console/*`（不占用被代理到 Go 后端的 `/api/*` 前缀），并在路由内用调用者的 Cookie / `X-Workspace-ID` 向 Multica API 校验会话与工作区角色。

## Stage 3：工作流定义

- 读取状态分支 `pipeline/workflow.yaml`，展示工位 / 门禁 / 状态流转 / 负责人 / 返工路径，KPI 实时由步骤推导。
- 右侧检查器可编辑工位名称、负责人（类型 + UUID）、工位指令、通过/退回状态与交接选项；必需证据与证据格式标注只读（由证据 schema 约束）。
- 保存前做引用校验（状态 key 必须存在、不接受自引用、非 `none` 负责人必须是有效 UUID），通过后弹出字段级 diff 确认，再以 `base_revision` 做乐观锁写回状态分支；冲突返回 409，不会覆盖他人修改。
- 写入只替换 `statuses` 映射中的步骤字段，`workflow` 元信息、`evidence`、`review_comment_template`、`manual_gate_wait` 原样保留。
- 演示数据模式（`?demo=1` 或 `mode=demo`）只预览演示工作流，页面明确展示只读原因，不伪装成可保存。
- 权限不足（当前工作区角色不是 owner / admin）时，接口返回 `editable=false` 与只读原因，页面降级只读。

## Stage 3：设置

- 读取仓库根目录 `.pipeline/config.yaml`；文件不存在时展示默认值并提示保存后创建。
- 使用 `packages/custom-omac/server/pipeline/config.ts` 的 `pipelineConfigSchema` 做服务端校验，客户端做同名界的提前校验；`max_parallel`（1–64）、`max_retries`（0–20）、`escalation_exit_code`（1–125）非法值被拒绝并提示。
- 合并策略严格使用 schema 允许的 `squash` / `merge` / `rebase`（`rebase` 即线性历史，等价 ff-only）。
- 锁定项：`gate.rules.independent_review` 与 `gate.rules.evidence_chain` 在前端禁用、服务端拒绝关闭。
- 不在 schema 内的项（控制循环运行位置、波次策略、单节点超时、自动 fix 节点、通知方式）以只读说明展示并标注原因，不写假开关。
- 写入使用临时文件 + rename 原子落盘；控制循环 CLI 下次执行 `loadCliConfig` 即按同一 schema 读取（可用 `pnpm exec` 或 `node --experimental-strip-types packages/custom-omac/server/pipeline/cli.ts doctor` 验证）。
- 危险操作（暂停流水线、清空状态分支等）不在本页开放，仅保留说明入口。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `PIPELINE_CONSOLE_REPO_PATH` / `MULTICA_PIPELINE_CONSOLE_REPO` | 控制台读取的本地仓库路径；默认从当前工作目录向上查找 `.git` |
| `PIPELINE_CONSOLE_STATE_BRANCH` | 状态分支，默认 `pipeline/state` |
| `PIPELINE_CONSOLE_SKIP_AUTH=1` | 本地调试跳过会话校验（同时放开写权限） |
| `PIPELINE_CONSOLE_READONLY=1` | 配合 `SKIP_AUTH=1`，强制配置页与服务端写接口只读 |

## 远程部署与状态分支刷新

远程 `docker-compose.selfhost.yml` 把部署目录内的 `./.pipeline-state` 挂到 frontend 容器的 `/pipeline-state`，并通过 `PIPELINE_CONSOLE_REPO_PATH=/pipeline-state`、`PIPELINE_CONSOLE_STATE_BRANCH=pipeline/state` 指向该仓库；`Dockerfile.web` 的 runner 镜像已安装 `git` 以支持 `git show` / `git commit-tree` / `git update-ref`。

首次部署或更新状态分支（在拥有最新 `pipeline/state` 分支的仓库执行）：

```bash
# 1) 远程准备状态分支仓库（仅首次，裸仓库，由容器内 nextjs 用户写入）
ssh dev-server 'git init --bare /data/ps_harness/ps-harness-platform/.pipeline-state'

# 2) 推送当前本地状态分支（快进；远程已有决策提交时先 fetch 合入再推送）
git push dev-server:/data/ps_harness/ps-harness-platform/.pipeline-state \
  pipeline/state:refs/heads/pipeline/state

# 3) 修正挂载目录属主为容器运行用户（uid/gid 1001）
ssh dev-server 'chown -R 1001:1001 /data/ps_harness/ps-harness-platform/.pipeline-state'
```

`rsync --delete` 同步部署目录时必须排除 `.pipeline-state`（否则会清空状态仓库）；`/.pipeline-state/` 已加入 `.dockerignore`，不会进入前端构建上下文。

写回边界：

- 工作流定义写回 `pipeline/state` 分支的 `pipeline/workflow.yaml`（`git commit-tree` + `update-ref`），待我确认写回 `decisions/<id>.json` 与 Issue 评论/状态；两者都要求 `/pipeline-state` 对容器内 uid 1001 可写，且写入成功后新的 commit 立即生效（不依赖工作树检出）。
- 设置页读写 `/pipeline-state/.pipeline/config.yaml`（宿主机 `./.pipeline-state/.pipeline/config.yaml`），与状态分支 refs 相互独立；该文件位于挂载目录内，容器重建后仍保留。
- 控制循环在本地仓库继续 `advance` / `merge` 更新 `pipeline/state` 后，用上面的 `git push` 命令刷新远程即可；若远程产生过人工决策提交，先 `git fetch` 远程状态分支并合并/变基后再推送，避免强推覆盖决策记录。

## 验证命令

```bash
pnpm --filter @multica/custom-requirements exec vitest run pipeline-console server/pipeline-console
pnpm --filter @multica/custom-requirements typecheck
pnpm --filter @multica/custom-requirements lint
pnpm --filter @multica/web typecheck
pnpm --filter @multica/web lint
```
