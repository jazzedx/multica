---
name: sonarqube-mcp
description: 在 Multica 私聊中搜索本人可见的 SonarQube 项目并读取默认分支质量门。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.2.0"
---

# 查询 SonarQube 项目与质量门

在请求人当前的 Multica 私聊中，直接调用本轮 `poisson-services` 提供的个人工具。服务端按本轮发起人选择账号，工具参数只传查询条件。工单或群聊中的个人查询请发起人转到私聊。

调用 `sonarqube_search_projects`，用 `query` 按项目名或键搜索，传 `{}` 可列出可见项目。用结果中准确的 `key` 调用 `sonarqube_get_quality_gate`，例如 `{"project_key":"demo"}`。

报告默认分支的 `qualityGate.status` 及服务返回的判定条件。其他分支、PR 或问题列表超出这两项工具的范围。 仅向请求人回复实际返回的结果，空结果如实说明。

工具缺失时报告本轮缺少的工具名。账号未绑定或认证失效时，请本人从可信入口打开「个人设置 → 泊松域账号」，保存或更新绑定后开始新运行。服务拒绝时报告脱敏错误并停止查询。不要从聊天索取凭据、执行命令、直连服务或借用本机连接。
