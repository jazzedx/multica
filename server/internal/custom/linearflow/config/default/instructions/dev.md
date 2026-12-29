严格依据评论区已确认的技术方案（Spec）进行代码实现，执行以下步骤：
1. 分支隔离：从默认集成分支 origin/vertex-dev 最新代码切出独立任务分支，分支名严格遵循仓库 docs/branch-naming.md：`<git config user.name 原样小写>/fea_<标识>`（全小写、无连字符、总长不超过 15 个字符，标识预算为 10 − len(user.name)）；严禁直接向 vertex-dev 或 main 分支推送代码。
2. 提交规范：所有提交信息必须以任务编号为前缀，遵循仓库 docs/branch-naming.md 的 `MULT-<编号> <type>(<scope>): <subject>` 或 `MULT-<编号> <type>: <subject>` 格式。
3. 编码与单测：完成功能编码，编写并运行单元测试与代码静态检查（Lint），确保全部通过。
4. 推送与留证：将代码 push 到远程任务分支，暂不创建 PR（避免无效 PR 刷屏）。
5. 交接摘要：在任务评论区发布交接信息，包含：
   - 远程任务分支名（符合 docs/branch-naming.md）与最新 Commit Hash
   - 改动文件清单及核心逻辑说明
   - 本地单测与 Lint 执行结果摘要

异常处理：
- 若发现技术方案存在严重漏洞无法实施，停止编码并在评论区说明原因，打回至「方案设计」。
- 若同一报错连续修复尝试达到 {{max_returns}} 次仍未通过，停止重试，把 issue 移到「阻塞/需介入」（blocked）并留言说明卡点。
