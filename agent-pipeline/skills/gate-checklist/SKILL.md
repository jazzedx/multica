---
name: gate-checklist
description: 为九工位流水线生成门禁 checklist、核对交付物完整性、汇总门禁状态。当主理人或成员需要产出/检查 gates/Gn.checklist.md 时使用。
---

# 门禁 Checklist 技能

用于生成和核对 `gates/Gn.checklist.md`，配合 `gate_guard.py` 的确认流程。

## 何时使用

- 某工位交付物完成，需要产出该工位的门禁 checklist；
- 主理人需要汇总 G1–G9 状态；
- 返工后需要重新核对 checklist。

## 生成规则

1. checklist 必须逐项可勾选，每项对应一个可验证事实，不写「质量良好」这类不可判定描述。
2. 每项后附证据位置，例如「(见 deliverables/G3-prd.md §4.2)」。
3. 覆盖该工位四要素：输入是否齐全、智能体动作是否完成、交接物是否落盘、门禁条件是否满足。
4. 未完成项保留 `[ ]` 并在行尾注明「未完成：原因」，不得删除或改成 `[x]`。

## 模板

```markdown
# G{n} 门禁 Checklist

- [ ] 输入齐全：{前置交付物路径} 已存在且为最新版本
- [ ] 交付物落盘：{本工位交付物路径}
- [ ] 关键校验：{该门禁的核心检查项}
- [ ] 未决问题：无 / 已列出并标注影响
- [ ] 证据引用：每项检查可追溯到具体文件或章节
```

## 核对命令

- 查看门禁状态：`python3 agent-pipeline/hooks/gate.py status`
- 撤销误签：`python3 agent-pipeline/hooks/gate.py revoke G{n}`

## 注意

- checklist 由对应工位成员产出，主理人只负责发起确认，不代写。
- 直接写 `gates/Gn.json` 会被 Hook 拦截，必须走 `gate.py advance`。
