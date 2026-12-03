---
name: ui-ux-design
description: >-
  通用界面设计与评审规范：判断界面改动级别（微调、沿用、新界面），先复用现有组件，用语义 token 代替裸色值，按表面分层、动效分档、交互守卫（焦点、输入法、热区、键盘替代）、状态完整性（加载、空、失败、无权限、部分数据）和表单规则检查界面，并在完成前逐条自查。适用于创建、修改或评审页面、弹窗、抽屉、卡片、表单、列表与工具栏。项目已有界面规范、token 或组件库时以项目为准，本技能只补充检查项，不提供色板、字体或视觉风格。用户说“做个页面”“优化样式”“加 loading 或空态”“跟现有风格一致”“评审这个界面”“做无障碍检查”时使用。
  适用于 Agent Skills 兼容的 Cursor、Claude Code、Codex，也可在研发方法论（vertex-dev-harness）的开发阶段调用。
metadata:
  owner: ps-vertex-tools-collection
---

# 界面设计与评审规范

本技能回答三件事：这次改动该走多重的流程，界面用什么规则实现，完成前检查什么。它不替项目选审美。

## 先看项目有没有规范

按这个顺序找依据，冲突时以靠前的为准：

1. 项目自己的界面规范（界面规范技能、设计文档、规则文件）。
2. 项目的 token 文件和组件库。
3. 本技能。

本技能不提供色板、字体、圆角体系或视觉风格。用其他通用设计技能（例如配色、字体推荐）时，只用于补充无障碍与状态检查，不用它们替换项目的视觉语言。

## 工作顺序

1. **判断改动级别**：微调、沿用或新界面，见 [references/work-order.md](references/work-order.md)。
2. **先找现有组件**：组件库、项目组件目录、同类页面；列出复用清单。
3. **用 token 实现**：颜色、间距、圆角、字号都从 token 取，见 [references/tokens.md](references/tokens.md)。
4. **表面与动效**：层级用表面分层，动效分三档，见 [references/surfaces.md](references/surfaces.md) 和 [references/motion.md](references/motion.md)。
5. **交互守卫**：焦点、输入法、热区、键盘替代、弹层关闭，见 [references/interaction.md](references/interaction.md)。
6. **状态与表单**：加载、空、失败、无权限、部分数据，表单标签与错误，见 [references/states.md](references/states.md) 和 [references/forms.md](references/forms.md)。
7. **完成前检查**：逐条对照 [references/checklist.md](references/checklist.md)，未通过的项写明理由。

新界面（新页面、改版、新增弹窗或抽屉、布局或交互路径变化）：如果装有 `ui-prototype` 技能，先用它出方案，请用户选定后再开发；没有装时，按项目配置的做法出方案。

## 核心原则

1. **复用先于新建。** 相同语义的组件、composable、样式变量直接用或扩展，不复制一份改。
2. **用语义名，不用原始值。** 组件只引用语义 token；不在组件里写裸色值、魔法间距，也不写深色模式的局部色值。
3. **主信息优先。** 视线先落在用户此刻最该看的信息上，次要信息降级。
4. **状态要说明责任。** 用户要能看出：是否需要自己确认、系统是否在继续处理、是否失败需要重试。
5. **同一状态只有一个主反馈。** 不同时叠加旋转、骨架、进度条和闪烁。
6. **动效解释变化，不做装饰。** 只表达位置、状态和因果的变化。
7. **键盘、屏幕阅读器和输入法都能用。** 不靠悬停、不靠颜色单独表达信息。

## 不做的事

- 不因“好看”选择，不引入新的字体、色板或圆角体系。
- 不在组件里写裸色值或深色模式的局部色值。
- 不复制参考产品的具体数值（色值、动效曲线、字号阶梯）当作自己的规范；可以借鉴的是结构和检查项。
- 不用占位符代替标签，不用只在顶部给出的错误提示。

## 参考文件

| 文件 | 何时读 |
|---|---|
| [work-order.md](references/work-order.md) | 开始任何界面工作时，先判断改动级别 |
| [tokens.md](references/tokens.md) | 写样式、选颜色、定间距与字号时 |
| [surfaces.md](references/surfaces.md) | 布局、层级、密度、强调色用法 |
| [motion.md](references/motion.md) | 加入或修改过渡、展开、加载动效 |
| [interaction.md](references/interaction.md) | 处理焦点、键盘、拖拽、输入法、热区 |
| [states.md](references/states.md) | 数据区域、列表、表单提交的各种状态 |
| [forms.md](references/forms.md) | 表单、弹窗表单与抽屉表单 |
| [checklist.md](references/checklist.md) | 完成前自查，或评审别人的界面 |
