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

- 三个 Harness 的子智能体都从空白上下文开始，看不到父会话的对话历史和已加载的技能。委派时写清目标、输入文件路径、要读取的技能路径、边界、检查命令和返回格式（任务书模板见 `vertex-dev-management/references/worker-brief.md`）。
- Claude Code：子智能体默认最多嵌套三层；设置 `isolation: worktree` 或在调用时要求隔离，可以让子智能体在独立的 git worktree 中修改代码。
- Cursor：父会话与其直接子智能体可以再启动子智能体；要求「每个子智能体在独立环境中运行」时，每个子智能体获得独立的 worktree 或云端环境。
- Codex：子智能体继承当前沙箱与审批设置；`codex exec --worktree` 在新的 git worktree 中运行整个会话。
- 多个子智能体同时修改同一仓库同一区域会互相覆盖：只读类工作（调研、评审、运行测试）可以放心并行；写入类工作按仓库或文件区域划分，必要时使用 worktree 隔离，合并由开发管理智能体依次完成。

## MCP 工具

- ONES：工具名为 `query_issues_by_onesql`、`get_issue_details`、`get_list_of_issue_comments`、`read_attachment_content`、`post_issue_comment`、`search_pages_by_title`、`get_list_of_space_pages`、`get_page_details`、`create_page` 等。Claude Code 中显示为 `mcp__<服务器名>__<工具名>`；Codex 配置中的服务器名为 `ONES`。按工作项编号（格式见项目配置）查询时，先调用 `get_onesql_grammar_help` 了解语法，再用 `query_issues_by_onesql` 取得内部 ID，最后调用 `get_issue_details`，返回结果中的链接写入 `workitem.yaml` 的 `ones_url`。
- ones-mcp-plus：补充页面修改与上传，工具名为 `wiki_read_page`、`wiki_preview_edit`、`wiki_edit_page`、`wiki_upload_file`、`wiki_operation_status`，以及需要网页登录会话的 `wiki_read_page_tree`、`wiki_move_page`。安装方式见项目配置「项目概况」。
- SonarQube：代码审计使用，工具清单见 `vertex-code-audit` 的 `references/tools.md`，连接方式见项目配置「项目概况」。
- 新建页面用官方 ONES MCP 的 `create_page`；已有页面的更新、截图插入、阶段页顺序调整用 ones-mcp-plus，步骤见 [ones.md](ones.md)。
- 写入 ONES（评论、更新字段、创建与修改页面、插入截图）属于对外可见的操作，执行前告诉用户要写入的内容并取得同意。
- 当前环境没有接入某个 MCP 服务器时，请人提供需要的内容，不要猜测。