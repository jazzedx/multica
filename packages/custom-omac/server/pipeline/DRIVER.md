# FlowPilot 自动驱动（driver）与运维

自动驱动补齐了控制回路缺失的调度器：轮询「线性研发流水线」项目（`547ea1d9-d4e3-4041-aa40-bd6db8275770`）下的新 Issue，自动 `start` run、执行 `sync → gate → advance`，把 `pipeline/state` 同步到控制台读取的状态仓库，并在人工门禁 `flow_design_review`（方案确认）与 `flow_review`（人工验收）处停下等待 XHB 签认。人工门禁集合由工位定义（`manual_gate && handler.type === "member"`）推导，新增人工门禁无需改 driver。

工位链：`todo`（待办）→ `flow_design`（方案设计 / FlowDesigner）→ `flow_design_review`（方案确认 / XHB 人工门禁）→ `station_7`（开发中 / FlowDeveloper，仅独立 Feature 分支编码、暂不提 PR）→ `flow_self_review`（AI 代码自审 / FlowReviewer，自动技术门禁：规范、Diff 覆盖率、安全漏洞；`review.verdict = reject` 直接打回 `station_7`）→ `stage_4`（业务验证 / FlowTester，产出带截图/录屏的《验收证据包》）→ `flow_review`（人工验收 / XHB 人工门禁，基于证据包拍板）→ `flow_merge`（待合并/批量发版 / FlowMerger，自动创建 PR 并合入 release 集成分支、凑批后统一合 main 并清理分支）→ `done` / `cancelled`。异常熔断：`retries > max_retries`（默认 `max_retries: 3`，即连续失败超过 3 次）时引擎把 Issue 状态置为 `flow_blocked`（阻塞/需介入，指派 member XHB）并停止自动推进。失败返工：门禁失败时 `rework_status_key`（`flow_self_review` / `stage_4` → `station_7`）直接把 Issue 打回开发中并清除该工位派发记录，下一轮重新派发 FlowDeveloper。

所有代码位于 `packages/custom-omac/server/pipeline/`（`driver.ts`、`state-sync.ts`、`lock.ts`），不修改上游文件、不新增依赖、不修改 `.pipeline/config.yaml`。

## 单轮流程（一次 tick）

1. **互斥锁**：独占创建 `/data/ps_harness/flowpilot-driver/driver.lock`（含 PID 与 token）；持有者存活则本轮直接退出（日志 `tick/locked`），持有者已消失或内容损坏且超时则回收。systemd timer 重叠、手动并发触发都只会有一个 tick 实际执行。
2. **同步控制台状态仓库**：`fetch` 控制台状态仓库 `/data/ps_harness/ps-harness-platform/.pipeline-state` 的 `refs/heads/pipeline/state`：
   - 远端领先 → 本地快进；
   - 本地领先 → 保留本地，本轮结束后推送；
   - 双方分叉 → 以临时工作树做合并提交（保留双方提交）；
   - 合并冲突 → **中止本轮**，本地重置为远端版本（保留远端），冲突前把本地未推送提交保存到 `refs/flowpilot-backup/pipeline-state/<sha>-<time>` 并在 `state_sync/conflict` 的 `detail` 记录本地 SHA 与备份 ref；随后记录 `tick/aborted_conflict`，不做任何写入。
3. **发现新任务**：`multica issue list --project 547ea1d9-...`，只接受 `project_id` 严格等于该项目的 Issue；跳过子 Issue（`parent_issue_id` 非空）、非 `todo` 状态、以及已有 run 的根 Issue。
4. **启动 run**：对尚无 run 的根 Issue 调用 `startRun`：
   - run-id 规则：`run-<identifier 小写、非字母数字转连字符>`，例如 `MULT-220 → run-mult-220`；无 identifier 时为 `run-issue-<issue-uuid>`。同一 Issue 重复发现得到同一 run-id，`startRun` 幂等不会重复创建；
   - 以 `root_issue` 去重，避免历史 run 被重复建；run-id 与其它根 Issue 冲突时记录 `start/skipped_collision` 并跳过；
   - 运行态配置在内存中覆盖为 `project=线性研发流水线`、`workflow=线性研发流水线`、`workspace_id`，不回写 `config.yaml`。
5. **逐 run 推进**（仅处理根 Issue 属于本项目、且未处于 `delivered`/`cancelled`/`escalated` 的 run；`run-m214-154`、`run-m1-196` 等其它项目的 run 不进入此循环）：
   - `syncState` 对齐 Issue 事实；
   - 根 Issue 为人工门禁（`flow_design_review`、`flow_review`）：不 gate、不 advance、不改状态，只幂等补建人工门禁 member wakeup（先 `issue wakeup list` 查同 member/同事件的有效 wakeup，缺失才 `issue wakeup create`，并显式传 `--agent-id` 指向下一工位 Agent（`flow_design_review → FlowDeveloper`、`flow_review → FlowMerger`）；state 记录 `wakeups["<issue>:<status>"]`）；跨多个 tick 保持不动、不重复派发下一工位 Agent；
   - 根 Issue 为 `blocked`/`done`/`cancelled`：跳过；
   - **状态链进入**：`todo` 工位无 handler，驱动调用 `issue status <id> flow_design` 进入首个工位，由平台工作流按 step handler 自动指派 `FlowDesigner` 并带工位说明启动；若当前 agent 工位尚未指派给对应 handler，驱动按当前 `status` 对应工位补派并写工位说明评论（`station:<issue>:<status>` 幂等键）；严禁用 `config.agents.default` 跨工位派发；
   - **独立评审**：工位要求 `review` 时，驱动按当前证据链判断最新 `implementation` 是否已被最近 gate 覆盖；新实现出现且其后没有独立 review（`reviewer != implementation.author` 且 `reviewer != review.author`）时，幂等派发独立评审 Agent（默认 `ReviewerQA`，`FLOWPILOT_REVIEWER_AGENT_ID` / `--reviewer-agent` 可覆盖），评论给出下一条证据序号、`prev_hash`、字段格式与只读约束；等 review 证据落盘后才进入 gate；
   - **gate**：按当前 `status` 对应工位的 `evidence_required` 决定必需证据（`flow_design`/`station_7`/`stage_4` 只要求 `implementation`，`flow_self_review` 要求独立 `review`，`flow_merge` 要求 `gate`+`implementation`，`flow_design_review`/`flow_review` 要求 `review`+`gate`）；必需证据齐全且最近一条 `gate` 的 `evidence_hashes` 与当前证据 hash 不一致时才执行 `gateNode`（证据未齐不 gate，避免半成品证据触发返工）；证据只追加、哈希链由引擎校验；
   - **advance**：调用 `advanceState`（内部再次 sync，无变化不写，`stationChain: true` 保证中间工位 gate 通过时节点不提前标记 `passed`、run 不会提前 `delivered`）；通过门禁后由引擎改状态（平台工作流自动交接给下一工位 handler）/ 写评论 / 创建带 `agentId` 的 wakeup；**gate 通过评论必须先于人工门禁 wakeup 创建**（driver 以 member XHB 身份发布系统评论，若先建 wakeup 会被该评论误触发，见 MULT-221）；退出码 `20` 记录 `advance/escalated` 后该 run 在索引中变为 `escalated`，后续 tick 跳过，不重复评论；
   - advance 后若根 Issue 进入人工门禁（`flow_design_review` / `flow_review`），再次幂等校验 wakeup；
   - 已由 Multica 工作流指派给阶段 Agent 的节点按引擎既有逻辑只记录 dispatch，不重复改派/评论；评论与派发均带 `pipeline:<run>:<node>:...` idempotency key。
6. **推送状态**：`git push console refs/heads/pipeline/state:refs/heads/pipeline/state`，**绝不 `--force`**；推送被拒（远端在 tick 期间前进）记录 `state_sync/rejected`，下一轮先 fetch 合并再推。推送成功后把远端状态仓库属主修正为 `1001:1001`（与控制台容器运行用户一致，避免 root 新建对象/引用导致网页端签认无法写回）。

## 统一状态仓库与本地自动发布

控制台与驱动只认一个状态仓库：dev-server 上部署目录的 `.pipeline-state`（控制台容器挂载为 `/pipeline-state`，驱动 clone 为 `state-repo`）。本地工作树的 `pipeline/state` 分支通过 git remote `console` 指向它，写入本地后自动发布合并：

```bash
# 1) 本地 clone 配置 console remote 并安装 reference-transaction hook
bash packages/custom-omac/server/pipeline/deploy/install-local-state-sync.sh \
  --remote dev-server:/data/ps_harness/ps-harness-platform/.pipeline-state

# 2) 手动发布（hook 已覆盖普通写入与 git plumbing 证据提交；冲突时手动处理）
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts state-sync
```

- CLI 命令（`init` / `start` / `sync` / `gate` / `advance` / `merge` 等）写入状态分支后，只要解析到 `--state-remote`、`PIPELINE_CONSOLE_STATE_REMOTE` 或 git remote `console`，就自动执行 `publishStateBranch()`：拉取远端、需要时用临时索引做三方合并、再非强推推送；**不触碰当前工作树/分支**。
- `reference-transaction` hook（由 `deploy/install-local-state-sync.sh` 安装到公共 git 目录的 `hooks/`，worktree 共享）覆盖 Agent 直接用手工 git plumbing 追加证据的场景；hook 在 `committed` 阶段调用 `state-publish-cli.ts`，同步结果写入公共目录 `pipeline-state-sync.log`，且永不阻塞本地提交。
- 分叉且改动互不冲突时自动生成合并提交并推送；若同一路径双方都改写（例如同序号证据）则报告冲突路径、两侧都不改写，需人工解决后再执行 `state-sync`。
- 发布成功后远端状态仓库文件属主由 root 新建时需修正为 `1001:1001`（hook 以本地用户身份通过 ssh 推送时远端通常由 ssh 用户写入，仍需确认；驱动推送路径已包含 chown）。

## 容错与日志

- `multica` CLI 单次调用超时 30s（超时退出码 124）；单 run 异常按指数退避 30s → 60s → … → 15min（状态存 `/data/ps_harness/flowpilot-driver/driver-state.json`），退避期间跳过该 run，成功一轮后清零；发现/同步失败记录日志并返回非零退出码，不写状态。单 run 异常、push rejected、chown 失败等会令该轮 `tick` 汇总日志 `result=error, exit_code=1` 且进程退出码为 1，systemd oneshot 可见失败信号（退出码 20 的升级仍返回 0，由日志与状态交给人工）。
- 结构化日志 JSONL（同时输出到 stdout，由 journald 收集）写入 `/data/ps_harness/flowpilot-driver/driver.log`，字段固定包含：`time`、`run`、`action`、`result`、`exit_code`，以及 `detail`/`issue`/`node`/`seq`/`next_attempt_at` 等上下文。无变化的 tick 只记录一行 `tick/ok` 摘要，不逐 run 刷屏。
- 常见 action：`tick`、`state_sync`、`discover`、`start`、`dispatch`、`review_dispatch`、`gate`、`advance`、`manual_gate`、`error`。

## 部署（dev-server `124.71.189.234`）

代码、单元文件与脚本都在仓库内，远端部署目录 `/data/ps_harness/ps-harness-platform` 是 git-archive 快照（无 `.git`）。同步时只覆盖本次改动文件，**不得** rsync `--delete`、不得覆盖或删除 `.pipeline-state`、`.env`。

```bash
# 1) 同步本次改动的代码文件到部署目录（示例，按实际改动文件列表）
rsync -avR \
  packages/custom-omac/server/pipeline/driver.ts \
  packages/custom-omac/server/pipeline/engine.ts \
  packages/custom-omac/server/pipeline/workflow.ts \
  packages/custom-omac/server/pipeline/state-sync.ts \
  packages/custom-omac/server/pipeline/state-publish-cli.ts \
  packages/custom-omac/server/pipeline/lock.ts \
  packages/custom-omac/server/pipeline/runner.ts \
  packages/custom-omac/server/pipeline/multica-cli.ts \
  packages/custom-omac/server/pipeline/DRIVER.md \
  packages/custom-omac/server/pipeline/README.md \
  packages/custom-omac/server/pipeline/deploy \
  dev-server:/data/ps_harness/ps-harness-platform/

# 2) 安装 systemd service + timer（自动初始化 /data/ps_harness/flowpilot-driver/state-repo）
ssh dev-server 'bash /data/ps_harness/ps-harness-platform/packages/custom-omac/server/pipeline/deploy/install-driver.sh'

# 3) 立即手动触发一轮并查看结果
ssh dev-server 'systemctl start flowpilot-driver.service; journalctl -u flowpilot-driver.service -n 50 --no-pager'
```

安装脚本做的事：校验 `node`/`git`/`multica`、部署目录与配置存在；创建 `/data/ps_harness/flowpilot-driver`；首次把 `.pipeline-state` 的 `pipeline/state` fetch 成本地 clone（已有则只更新 remote URL）；安装 `flowpilot-driver.service`（`Type=oneshot`）与 `flowpilot-driver.timer`（`OnBootSec=20s`、`OnUnitActiveSec=30s`）并 `enable --now`。不触碰 `.env`、`.pipeline/config.yaml` 和远端状态分支内容。

## 启停、查看与恢复

```bash
# 状态与下次触发时间
systemctl status flowpilot-driver.timer flowpilot-driver.service
systemctl list-timers flowpilot-driver.timer

# 暂停 / 恢复自动驱动
systemctl stop flowpilot-driver.timer
systemctl start flowpilot-driver.timer

# 手动触发一轮
systemctl start flowpilot-driver.service

# 结构化日志（JSONL）
tail -n 100 /data/ps_harness/flowpilot-driver/driver.log
journalctl -u flowpilot-driver.service -n 100 --no-pager

# 查看驱动本地状态与退避
cat /data/ps_harness/flowpilot-driver/driver-state.json
git -C /data/ps_harness/flowpilot-driver/state-repo log --oneline -5 refs/heads/pipeline/state
git --git-dir=/data/ps_harness/ps-harness-platform/.pipeline-state log --oneline -5 refs/heads/pipeline/state

# 恢复
# - 误留锁文件：确认无驱动进程后 rm /data/ps_harness/flowpilot-driver/driver.lock
# - 某 run 持续失败：查看 driver.log 中 error 记录与 next_attempt_at；修复后可删除 driver-state.json 中对应条目或整文件以立即重试
# - 本地 clone 损坏：停止 timer，rm -rf /data/ps_harness/flowpilot-driver/state-repo 后重新执行 install-driver.sh（会从远端状态仓库重新 clone，远端历史不受影响）
# - 远端状态分支出现冲突：驱动已中止本轮并保留远端；在本地解决分叉后再启动 timer
```

## 回滚

- 立即停止自动驱动：`systemctl disable --now flowpilot-driver.timer`（或执行 `deploy/uninstall-driver.sh`，只移除 systemd 单元，保留状态 clone、日志与退避文件）。
- 代码回滚：用上一版本快照（如 `/data/ps_harness/ps-harness-platform.bak-*`）或上一提交重新同步 `packages/custom-omac/server/pipeline/` 下本次改动文件，再 `systemctl restart flowpilot-driver.timer`；`pipeline/state` 历史只追加，不需要也不允许回写/强推远端分支。

## 边界

- 不修改 Mika 的 Instructions、4 个 Flow Agent 配置、`.pipeline-state/.pipeline/config.yaml` 与 `.env`。
- 只处理项目「线性研发流水线」`547ea1d9-d4e3-4041-aa40-bd6db8275770` 的根 Issue；其它项目（含「流水线定制」）的 Issue 与既有 run（`run-m214-154`、`run-m1-196`）不读入推进循环、不重写其 state 与证据。
- 阶段推进由平台工作流按状态 handler 交接；驱动只按当前工位 `evidence_required` 判定门禁，并在缺少独立 review 时触发独立评审 Agent（`ReviewerQA`），不伪造证据、不绕过门禁、不代签。
- 人工门禁 `flow_design_review`（方案确认）与 `flow_review`（人工验收）只等待 XHB（member `30dc0192-201a-4ca2-8435-622c1fd8ae24`）签认，不代签、不自动越过；证据只追加，不伪造、不绕过门禁。
- 签认核验三重条件：① 评论作者为 member XHB；② 评论匹配签认模板且含明确结论（`- 结论：确认` / `- 结论：退回`）；③ 评论不是流水线系统评论。流水线自动生成的评论（`## 门禁通过 / Gate passed`、`## 流水线派发 / Pipeline dispatch`、`## 独立评审派发 / Independent review dispatch`，或带 `pipeline:` idempotency key）**不构成签认**，即使作者显示为 member。核验函数：`workflow.ts` 的 `parseManualSignoff()`。
- `flow_design_review` 签认「确认」→ `station_7`（派发 FlowDeveloper 开发中）；「退回」→ `flow_design`，旧证据不再过门禁，需新证据/新哈希才重新判门。`flow_review` 签认「确认」→ `flow_merge`（待合并/批量发版）；「退回」→ `stage_4`（业务验证）。
- `flow_self_review` 签认/评审 `verdict=approve` → `stage_4`；`verdict=reject` 或 `stage_4` 门禁失败通过 `rework_status_key=station_7` 直接打回 `station_7`（开发中）并重新派发 FlowDeveloper；连续失败 `retries > max_retries`（默认 3）→ 熔断到 `flow_blocked`（阻塞/需介入，指派 member XHB）。

## 验证

```bash
pnpm --filter @multica/custom-omac exec vitest run server/pipeline/driver.test.ts server/pipeline/state-sync.test.ts server/pipeline/lock.test.ts server/pipeline/runner.test.ts server/pipeline/multica-cli.test.ts
pnpm --filter @multica/custom-omac exec vitest run server/pipeline
pnpm --filter @multica/custom-omac typecheck
pnpm --filter @multica/custom-omac lint
```

## 验收记录

- 验收 Issue：MULT-220
- Issue 标识：`01a2972b-9967-7d7a-aeca-f66fff6c75f8`
- 创建时间：`2026-12-21T05:55:46Z`

本记录用于验收 MULT-219 流水线自动驱动，仅追加文档，不修改任何运行代码、配置或 `.env`。
