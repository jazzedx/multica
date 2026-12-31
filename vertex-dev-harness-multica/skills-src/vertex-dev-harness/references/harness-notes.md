# 在不同 Harness 中运行

技能（`SKILL.md`）遵循 Agent Skills 开放标准，Cursor、Claude Code、Codex 读取同一份内容，不需要额外的智能体定义文件。

## 位置与调用

| 项目 | Cursor | Claude Code | Codex |
|---|---|---|---|
| 项目级技能 | `.agents/skills/`、`.cursor/skills/`，兼容读取 `.claude/skills/` | `.claude/skills/` | `.agents/skills/` |
| 用户级技能 | `~/.agents/skills/`、`~/.cursor/skills/`，兼容读取 `~/.claude/skills/` | `~/.claude/skills/` | `~/.agents/skills/` |
| 调用技能 | 输入 `/技能名` | 输入 `/技能名` | 输入 `$技能名` 或 `/skills` |
| 委派通用子智能体 | 用自然语言要求启动子智能体 | 用自然语言要求使用 general-purpose 子智能体 | 用自然语言要求生成 worker 子智能体 |
| 非交互运行 | CLI 与 Cloud Agents 同样支持技能 | `claude -p "<提示>"` | `codex exec "<提示>"` |

## 向人提问

| Harness | 主会话 | 子智能体 |
|---|---|---|
| Cursor | `AskQuestion` 结构化选择 | 由父会话转达 |
| Claude Code | `AskUserQuestion` | 不可用（被过滤）；把问题写进返回结果 |
| Codex | 按当前版本提供的方式提问；没有提问工具时在回复中列出问题并结束本轮 | 由父线程转达；`codex exec` 非交互运行时需要新审批的操作会失败 |

六个技能都在主会话中使用，需要人参与的问答与确认直接进行。需要独立上下文的工作（验收复核、代码评审、并行实施、只读调研）委派通用子智能体，在任务书中写明技能文件路径；子智能体需要人决定的事项写进返回结果，由主会话向人提问。

## 子智能体与并行

- 三个 Harness 的子智能体都从空白上下文开始，看不到父会话的对话历史和已加载的技能。委派时写清目标、输入文件路径、要读取的技能路径、边界、检查命令和返回格式（任务书模板见 `references/worker-brief.md`）。
- Claude Code：子智能体默认最多嵌套三层；设置 `isolation: worktree` 或在调用时要求隔离，可以让子智能体在独立的 git worktree 中修改代码。
- Cursor：父会话与其直接子智能体可以再启动子智能体；要求「每个子智能体在独立环境中运行」时，每个子智能体获得独立的 worktree 或云端环境。
- Codex：子智能体继承当前沙箱与审批设置；`codex exec --worktree` 在新的 git worktree 中运行整个会话。
- 多个子智能体同时修改同一仓库同一区域会互相覆盖：只读类工作（调研、评审、运行测试）可以放心并行；写入类工作按仓库或文件区域划分，必要时使用 worktree 隔离，合并由开发管理智能体依次完成。

## Multica 应用

ONES、Confluence、SonarQube、DevOps 和 RBT 通过 Multica 应用连接，不再使用工作区 MCP 服务器。统一按以下顺序调用：

1. `apps_list` 查看本轮可用的应用、账号类型（个人/团队）与连接状态。
2. `apps_search_tools` 按应用和意图查找工具，取得工具 slug。
3. `apps_get_tool` 读取入参定义。
4. `apps_run_tool` 执行。

工具 slug 为「应用 slug 大写 + `_` + 工具名大写」，以 `apps_search_tools` 实际返回的 slug 与入参为准。常用示例：

- ONES：`ONES_QUERY_ISSUES_BY_ONESQL`、`ONES_GET_ISSUE_DETAILS`、`ONES_GET_LIST_OF_ISSUE_COMMENTS`、`ONES_READ_ATTACHMENT_CONTENT`、`ONES_POST_ISSUE_COMMENT`、`ONES_SEARCH_PAGES_BY_TITLE`、`ONES_GET_LIST_OF_SPACE_PAGES`、`ONES_GET_PAGE_DETAILS`、`ONES_CREATE_PAGE` 等官方工具，以及 `ONES_WIKI_READ_PAGE`、`ONES_WIKI_PREVIEW_EDIT`、`ONES_WIKI_EDIT_PAGE`、`ONES_WIKI_UPLOAD_FILE`、`ONES_WIKI_OPERATION_STATUS`、`ONES_WIKI_READ_PAGE_TREE`、`ONES_WIKI_MOVE_PAGE`、`ONES_WIKI_CREATE_PAGE`、`ONES_WIKI_LIST_SPACES` 等知识库工具，合并在 ONES 应用内。按工作项编号（格式见项目配置）查询时，先调用 `ONES_GET_ONESQL_GRAMMAR_HELP` 了解语法，再用 `ONES_QUERY_ISSUES_BY_ONESQL` 取得内部 ID，最后调用 `ONES_GET_ISSUE_DETAILS`，返回结果中的链接写入 `workitem.yaml` 的 `ones_url`。
- Confluence：`CONFLUENCE_SEARCH_PAGES`、`CONFLUENCE_GET_PAGE` 及 Confluence 应用提供的其他页面、评论与附件工具。
- SonarQube：代码审计使用，工具清单见 `vertex-code-audit` 的 `references/tools.md`（工具 slug 带 `SONARQUBE_` 前缀）。
- DevOps、RBT：构建、合入、日志与 Review Board 评审工具（工具 slug 分别带 `DEVOPS_`、`RBT_REVIEWBOARD_` 前缀），按 `apps_search_tools` 查找。
- 新建页面用 ONES 应用的 `ONES_CREATE_PAGE`；已有页面的更新、截图插入、阶段页顺序调整用 `ONES_WIKI_READ_PAGE`、`ONES_WIKI_PREVIEW_EDIT`、`ONES_WIKI_EDIT_PAGE`、`ONES_WIKI_UPLOAD_FILE` 等，步骤见 [ones.md](ones.md)。
- 写入 ONES（评论、更新字段、创建与修改页面、插入截图）属于对外可见的操作，执行前告诉用户要写入的内容并取得同意。
- 应用未绑定、账号未连接或工具不可用时，用 `apps_request_connection` 发起连接并结束本轮，等待连接完成后的新运行；也可以请人在 Multica「应用」页连接对应应用，或在「个人设置 → 个人账号」保存域账号。不要改用 MCP 配置或本地连接绕过，也不要猜测结果。