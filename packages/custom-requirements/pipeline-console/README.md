# FlowPilot 控制台（`/cockpit/pipeline`）

研发流水线控制台：页面在 `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/pipeline` 挂载，组件与纯模型在 `packages/custom-requirements/pipeline-console/`，演示 fixture 与工作空间聚合在 `packages/custom-requirements/server/pipeline-console/`，同源接口路由在 `apps/web/app/pipeline-console/`。

## 数据来源

- 运行、节点、时间线、待我确认/我的任务等全部来自 Go 只读聚合接口 `GET /api/pipeline-console/snapshot`（`server/internal/custom/pipelineconsole/snapshot.go`），直接读取原生 Multica 表：`issue`、`issue_status`、`issue_workflow`、`project`、`agent_task_queue`、`issue_dependency`、`issue_blocker`、`comment` 以及成员/Agent/小队名称。
- 不建新表、不做迁移、不双写，也不读取旧 `pipeline/state` 状态分支或历史快照；原生缺失的能力直接不展示（设置页、证据库、追溯链已整体删除）。
- 支持两种维度：需求树（根 Issue 及其后代 Issue）和单 Issue；不要求工作项必须有父需求 Issue。
- 演示数据（`?demo=1` 或路由参数 `mode=demo`）由 `packages/custom-requirements/server/pipeline-console/demo.ts` 返回同一快照契约的前端 fixture，页面上明确标注「演示数据」；真实数据不可用时保留错误态，不混入演示数据。

## 页面与接口

| 页面 | 数据来源 | 写回通道 |
| --- | --- | --- |
| 运行总览 / 运行详情 | `mode=live` 快照（Go 原生投影）；支持 `run` / `issue` 过滤 | 无 |
| 工作空间（`view=workspace`） | Multica API 的项目与工作项，`GET /pipeline-console/workspace`；用 live 快照匹配所属运行 | 无 |
| 待我确认（`view=inbox`） | 快照中的 `inbox`（人工签认 / 升级 / 卡住）与 `decisions` | `POST /pipeline-console/decision`：追加 Issue 评论并 `PUT /api/issues/{id}` 更新状态；`POST /pipeline-console/followup`：`POST /api/tasks/{id}/cancel`、更新 Issue 状态并追加评论 |
| 我的任务（`view=mytasks`） | 快照 `my_tasks` | 无 |
| 工作流定义（`view=workflow`） | `GET /pipeline-console/workflow`：读取 `GET /api/issue-workflows` 与 `GET /api/issue-statuses` | `POST /pipeline-console/workflow`：校验后 `PATCH /api/issue-workflows/{id}` |
| 聊天（`view=chat`） | 共享聊天组件与 Multica 聊天 API，与工作区「聊天」共用会话缓存 | 复用共享聊天控制器 |

- 浏览器只调用同源 `/pipeline-console/*`（避开被代理到 Go 后端的 `/api/*` 前缀）；所有 live 路由要求 Cookie 或 Authorization，并转发 `X-Workspace-ID`、`X-Workspace-Slug`、`X-CSRF-Token`。
- `GET /pipeline-console/snapshot?mode=live&run=&issue=` 将 `run` / `issue` 原样传给 Go 聚合接口；Go 侧按运行 ID、根 Issue ID/编号或任一节点 Issue ID/编号（忽略大小写）过滤。
- 工作流写入步骤字段：`status_key`、`handler {type,id}`、`instructions`、`confirm_before_advance`、`skippable`、`next_status_key`、`back_status_key`；`manual_gate` 由 `confirm_before_advance` 或 `handler.type === "member"` 派生。
- 阻塞状态（`blocked`、`flow_blocked`，或状态名含「阻塞 / 需介入」）在 Go 投影中标记为节点 `status: "blocked"`，并以 `inbox.stuck` 中 `kind: "blocked"` 的条目呈现；此类条目不做通用卡住干预推荐，改为按该工位的 `next_status_key` / `back_status_key` 提供「恢复推进 / 退回修改」及「终止运行」，经 `POST /pipeline-console/followup`（`resume` + `resume_status_key` 或 `terminate`）写回原生 Issue 状态，由原生工作流交接给目标工位负责人重新派发。

## 待我确认口径、SLA 与催办

- **统一计数口径**：前端纯函数 `inbox-summary.ts` 以快照 `inbox`（`waiting_signoffs` / `stuck` / `escalations`）为唯一数据源，输出 `{total, signoff, stuck, escalation, overdueStuck, longestWaitSeconds, avgWaitSeconds}`。运行总览「待你处理」指标卡、侧栏「待我确认」角标与 `title`、待我确认页签计数 / 页头摘要 / 右侧等待指标全部消费同一结果，不再读取服务端 `metrics.waiting_confirmation` / `metrics.avg_wait_seconds`（字段保留兼容）。展示口径为 `待我处理：{total}（{signoff} 人工签认 / {stuck} 卡住待处理 / {escalation} 升级）`。
- **24h SLA 提醒**：仅卡住项（`inbox.stuck`）参与超时判定，等待时长严格大于 24 小时（`86400s`）才算超时；`resolveWaitedSeconds` 同时参考 `waiting_since` 与 `waited_seconds` 并取较大值。页面每 30 秒刷新一次时钟，超时卡住项在列表项（`data-inbox-sla="overdue"`、红色左边框、红色加粗等待时长与「已等待超过 24 小时」chip）和详情（顶部红色横幅、chip、卡住原因区高亮已等待时长）同时提示；签认 / 升级项不做超时高亮。
- **卡住指引与催办**：详情「为什么卡住 · 下一步找谁」区块解析卡住原因、下一步联系人与建议下一步；联系人优先级为人工接管人 → 节点负责人 → 最近执行 Agent → 工位 handler（member/agent 且带 id）→ 运行发起人 → 未指派（提示先在 Issue 指派负责人）。「催办提醒」调用 `POST /pipeline-console/followup` 的 `action: "nudge"`：校验要求 `action/run_id/node_id/issue_id/actor`，可选 `comment`（≤500）、`waited_seconds`（非负）、`reason`（≤500）、`next_owner`（≤120），无需 `expected`；只为对应 Issue 追加一条 `## 卡住催办` 评论（`Idempotency-Key: pipeline-console:nudge:{issue_id}:{node_id}:{floor(now/600000)}` 10 分钟幂等桶），不改状态、不取消任务、不触发控制循环；演示数据模式只读禁用。站外或 `mention://` 定向 @ 负责人通知列为后续动作，本次以 Issue 评论留痕为准。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `REMOTE_API_URL` / `NEXT_PUBLIC_API_URL` | 上游 Multica API 基址；未设置时默认 `http://localhost:<BACKEND_PORT|API_PORT|8080>` |
| `PIPELINE_CONSOLE_SKIP_AUTH=1` | 本地调试跳过会话校验与写权限校验；不要在生产启用 |

## 验证命令

```bash
pnpm --filter @multica/custom-requirements exec vitest run pipeline-console server/pipeline-console
pnpm --filter @multica/custom-requirements typecheck
pnpm --filter @multica/custom-requirements lint
pnpm --filter @multica/web exec vitest run app/pipeline-console
pnpm --filter @multica/web typecheck
pnpm --filter @multica/web lint
# Go（需要本地 Go 工具链）
(cd server && go build ./... && go test ./internal/custom/pipelineconsole ./cmd/server)
```
