# MULT-221 方案设计（flow_design）

- Issue：[MULT-221] 全链路自动驱动测试：三工位文档证据（`01a2974c-3821-754f-b287-d955db66f0a6`）
- 工位：FlowDesigner（方案设计）
- 分支：`xuhaibo/fea_221`（基于 `xuhaibo/fea_220`）

## 范围边界

- 目标：验收 MULT-219 流水线自动驱动，在新测试 Issue 上按工位逐步产出三份纯文档证据。
- 范围内：本工位仅在 `docs/` 下新增 `flowpilot-acceptance-MULT-221-design.md`；implementation 证据只追加到 `pipeline/state` 分支证据链。
- 范围外：不修改任何运行代码、配置或 `.env`；不覆盖/删除既有 run 与证据；不自行推进 issue 状态或改派；到达 `flow_review` 后等待 XHB 人工签认。

## 技术方案

- 纯文档改动：本文档记录范围边界、技术方案、影响面与实施步骤，作为工位交付物留在仓库 `docs/`（路径白名单内）。
- 提交与推送：在 `xuhaibo/fea_221` 提交该文件并推送 origin，commit 短 sha 写入 implementation 证据。
- 证据链：implementation 证据含 `node_id`、`author`、`commit`、`changed_files[]`、`commands[{cmd,exit_code,stdout_hash,tail}]`、`contract_refs[]`；`stdout_hash = sha256(tail)`（UTF-8）。
- 哈希规则：与既有证据一致，`hash = sha256(canonical_json(record 除 hash 外所有字段))`，`canonical_json` 递归按键排序；首条证据 `prev_hash = 0000000000000000000000000000000000000000000000000000000000000000`；写入 `evidence/run-mult-221/<node>/1.json`，只追加。
- 门禁：schema、hash 链、必需证据、commands（exit_code 全 0 且 stdout_hash 可复核）、changed_files 白名单逐项校验。

## 影响面

- 仓库仅新增一份 Markdown 文档，无运行代码、配置或依赖变更，无需单测/类型检查。
- `pipeline/state` 分支仅新增一条证据记录，不影响 `run-m214-154`、`run-m1-196`、`run-mult-220` 的既有状态与证据。
- Issue 状态保持 `flow_design`，等待人工确认后进入 `station_7`。

## 实施步骤

1. 基于 `xuhaibo/fea_220` 创建 `xuhaibo/fea_221`。
2. 新增本文档，执行 `git diff --check` 校验无空白错误。
3. 提交并推送 origin，记录 commit 短 sha。
4. 计算 `stdout_hash=sha256(tail)` 与证据 `hash`，追加 `evidence/run-mult-221/01a2974c-3821-754f-b287-d955db66f0a6/1.json` 到 `pipeline/state`（只追加）。
5. 在 issue 评论中贴出证据路径、hash 与交付结论；保持状态不变，等待人工确认。
