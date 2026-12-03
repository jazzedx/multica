---
name: ones-mcp-plus
description: 在个人运行环境使用 ONES Wiki 编辑 MCP，以请求人自己的域账号完成授权与身份核对。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.0.0"
---

# ONES Wiki 编辑 MCP

查 ONES 工作项时直接执行 `ones-mcp` 的查询步骤。Wiki 的编辑、上传和移动使用本次运行中请求人已授权的个人 Wiki MCP 连接。先核对服务身份。密码、令牌和会话文件留在个人侧，工单和回复只记录连接状态、可复核依据与结论。共享运行时中已登录的账号不能作为其他调用者的身份。

服务地址 `https://ones.poissonsoft.com`。用自己的 ONES 个人 API 凭据。上传或移动页面时按工具要求提供自己的网页登录会话，编辑前读取页面与版本。

安装与完整排错说明见团队工具仓 `vertex-dev-harness/extra-skills/ones-mcp-plus/SKILL.md`，在自己控制的私有终端执行。使用已配置的个人连接时，先确认连接按请求人隔离、且在当前运行中可以调用。
