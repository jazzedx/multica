# 人机协作研发流水线（团队配置包）

把 `人机协作研发流水线 PRD` 的九工位、门禁确认与反馈回流，落成一套可复用的 CodeBuddy 团队配置。包内只含流程配置与门禁脚本，不修改任何业务代码。

## 目录结构

```
agent-pipeline/
├── .codebuddy-plugin/plugin.json   # 团队声明（expertType: team）
├── settings.json                   # 指定主理人
├── agents/                         # 主理人 + 九工位成员定义
├── skills/gate-checklist/          # 门禁 checklist 生成技能
├── hooks/
│   ├── gate_guard.py               # PreToolUse：确认与拦截
│   ├── gate.py                     # 写/撤/查门禁记录
│   └── settings.json               # Hook 配置片段
├── deliverables/                   # 运行期交付物（G1–G9）
└── gates/                          # 运行期门禁记录与 checklist
```

## 快速开始

1. **导入团队**：IDE 设置 → 团队 → 导入团队，选择本目录；或作为团队市场源内的一个 `plugins/<team>` 包发布。
2. **启用团队**：新建会话，在模式下拉选择「人机协作研发流水线」，描述需求即可。
3. **启用门禁 Hook**：把 `hooks/settings.json` 里的 `hooks` 段合并到项目根的 `.codebuddy/settings.json`（或用户级 `~/.codebuddy/settings.json`）。
4. **自检**：`python3 agent-pipeline/hooks/gate.py status`，应看到 G1–G9 全部「未确认」。

> Windows 下若没有 `python3`，把命令与 Hook 配置里的 `python3` 换成 `python`。
> 若 Hook 的工作目录不是项目根，把 `command` 改成脚本的绝对路径。

## 门禁如何工作

1. 某工位成员产出 `deliverables/G{n}-*.md` 和 `gates/G{n}.checklist.md`。
2. 主理人执行 `python3 agent-pipeline/hooks/gate.py advance G{n}`。
3. `PreToolUse` Hook 匹配到该命令，把 checklist 展示给人并请求确认。
4. 人批准 → 命令执行，写入 `gates/G{n}.json`（含时间戳、checklist 校验和）；人拒绝 → 命令被拦截，记录不落盘，成员返工。
5. 主理人在派发下游工位前检查前置门禁记录是否存在，缺失则停下。

门禁记录只能由 `gate.py advance` 生成，直接写 `gates/G{n}.json` 会被 Hook 拒绝。

## 命令

```bash
python3 agent-pipeline/hooks/gate.py status          # 查看 G1–G9
python3 agent-pipeline/hooks/gate.py advance G3      # 确认 G3（经 Hook 人工确认后执行）
python3 agent-pipeline/hooks/gate.py revoke G3       # 撤销 G3
```

## 与 PRD 的对应关系

- 九工位与 G1–G9 → `agents/` 十个定义文件与 `pipeline-lead.md` 的门禁映射表；
- 智能体高替代动作 → 各成员 prompt 的「智能体动作」；
- 常驻校验 → `skills/gate-checklist` + checklist 逐项核对；
- 并行与契约前置 → 主理人 prompt 的调度规则；
- 反馈回流 → 主理人 prompt 第五节，缺陷/改进项回流工位 3/5/6。

## 已知边界

- 团队模式需 IDE 5.0+；CLI 的 Agent Teams 仍为实验性能力。
- 一个会话只能管理一个团队，不支持嵌套团队，`/resume` 不会恢复成员。
- 成员不继承主理人的对话历史，派发时需在初始 Prompt 补齐上下文。
- 门禁确认是「人确认 + 记录落盘」，不是平台级数字签名；审计以 `gates/*.json` 为准。

## 注意

本目录是流程工具，独立于产品代码，建议不要提交到业务仓库；需要版本化时单独建仓或作为团队市场源维护。
