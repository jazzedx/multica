# MULT-221 业务测试报告（stage_4）

- Issue：[MULT-221] 全链路自动驱动测试：三工位文档证据（`01a2974c-3821-754f-b287-d955db66f0a6`）
- 工位：FlowTester（业务测试）
- 分支：`xuhaibo/fea_221`（上游设计 `223f3918f`、实现 `064e55d81`）
- 上游交付：`docs/flowpilot-acceptance-MULT-221-design.md`、`docs/flowpilot-acceptance-MULT-221-impl.md`

## 测试范围与方法

- 本工位为纯文档验收：无运行代码、配置或 `.env` 变更，因此不执行构建 / 单测 / 类型检查。
- 测试对象：三工位文档交付物、`pipeline/state` 证据链（只追加 + prev_hash/hash 哈希链）、`flowpilot-driver.timer` 自动判门与状态流转。
- 方法：对代码仓库 `xuhaibo/fea_221` 分支、dev-server 上 `flowpilot-driver/state-repo` 的 `pipeline/state` 分支及 `driver.log` 做只读复核；证据哈希用 canonical JSON（递归按键排序）sha256 重算比对。

## 测试用例与结果

| 用例 | 场景 | 命令 / 方法 | 预期 | 实际 | 结论 |
| --- | --- | --- | --- | --- | --- |
| TC-01 | 设计工位文档已交付 | `git ls-remote origin refs/heads/xuhaibo/fea_221` 与 `git log --oneline` | 远端含设计提交 | 远端 head 曾为 `223f3918f`；本地历史含 `223f3918f` | 通过 |
| TC-02 | 开发工位文档已交付 | 同上 + `git show HEAD:docs/flowpilot-acceptance-MULT-221-impl.md` | 远端含实现提交且文档可追溯 | 远端 head `064e55d81276b01fc2450a15b09895bdb016b848`；文档存在 | 通过 |
| TC-03 | 变更文件白名单 | `git diff --name-status 4460aa26f 064e55d81` | 仅 `docs/**` | `A docs/...design.md`、`A docs/...impl.md` | 通过 |
| TC-04 | 无空白错误 | `git diff --check` | exit_code=0 | exit_code=0，无输出 | 通过 |
| TC-05 | 证据链序号连续 | `git ls-tree -r --name-only refs/heads/pipeline/state \| grep evidence/run-mult-221` | 1.json…5.json 连续 | 1.json、2.json、3.json、4.json、5.json | 通过 |
| TC-06 | 哈希链完整性 | dev-server 上逐条重算 `sha256(canonical_json(除 hash 外字段))` 与 `prev_hash` | 5 条 `hash_ok=true`、`prev_ok=true` | 1→5 全为 true；链尾 `10ee08963df0599645434e5ab2694021249126b1a80ee2303c65455fa8bd8ac3` | 通过 |
| TC-07 | implementation 命令可复核 | 复跑 3.json 两条命令并对 `tail` 求 sha256 | exit_code=0 且 `stdout_hash=sha256(tail)` | `git diff --check` → `e3b0c442…b855`（空输出）；`git show HEAD:docs/...impl.md \| tail -8` → `ef9b458c…0d5c`，均与 3.json 一致 | 通过 |
| TC-08 | 独立评审约束 | 读取 4.json | `reviewer != author` 且 `verdict=approve` | `reviewer=ReviewerQA`、`author=FlowDeveloper`、`verdict=approve` | 通过 |
| TC-09 | gate 自动判门 | 读取 5.json | `verdict=pass` 且 checks 全通过 | `verdict=pass`，7/7 checks 通过（schema / evidence_chain / required_evidence / independent_review / commands / ci / changed_files） | 通过 |
| TC-10 | 状态自动推进 | `runs/run-mult-221/state.json` 的 `drift` 与 `evidence_seq` | 按工位线性推进 | `todo→flow_design→station_7→stage_4`，`evidence_seq=5`，`last_gate_verdict=pass` | 通过 |
| TC-11 | 自动驱动在运行 | `tail /data/ps_harness/flowpilot-driver/driver.log` | 周期 tick 正常 | 连续 `tick/result=ok`、`exit_code=0`、`changed=0` | 通过 |
| TC-12 | 未触碰运行代码 / 配置 / .env | `git diff --name-status 4460aa26f 064e55d81` | 无代码/配置/.env 变更 | 仅 2 份 Markdown 文档，无其它文件 | 通过 |

## 回归验证

- 回归范围：既有 run（`run-m214-154`、`run-m1-196`、`run-mult-220`）的 state 与证据未被改写。
- 复核方式：`pipeline/state` 分支 `ls-tree` 仅显示本节点 `evidence/run-mult-221/01a2974c…/` 下 1.json…5.json 为新增；`git log` 提交信息均为 `pipeline: append evidence`，无删除或覆盖。
- 结论：无回归风险。

## 缺陷

- 无。

## 结论

stage_4 业务测试完成：12 条用例全部通过，无缺陷、无回归。本工位 implementation 证据只追加到 `pipeline/state` 证据链（`evidence/run-mult-221/01a2974c-3821-754f-b287-d955db66f0a6/6.json`），`prev_hash` 接续 5.json gate 的 hash（`10ee0896…8ac3`）。独立 review 证据由驱动调度的独立评审 Agent 产出（`reviewer != author`），本工位不伪造、不代写。按工位边界保持 issue 当前状态 `stage_4`，不手动推进状态或改派，等待独立 review 与 XHB 人工确认。
