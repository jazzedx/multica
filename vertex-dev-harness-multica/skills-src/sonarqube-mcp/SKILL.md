---
name: sonarqube-mcp
description: 用请求人自己的域账号查询 SonarQube 可见项目。已有本人 MCP 时可读取质量门、覆盖率、问题和安全热点，按授权完成热点评审等操作。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# SonarQube 查询与个人 MCP

## 用域账号查询项目

在请求人控制的个人运行环境中调用统一入口。将 `<sonarqube-mcp>` 替换为本次运行分发的本技能目录，`<账号>` 填请求人在 SonarQube 中的域登录名。省略 `-Query` 列出本人可见的前 25 个项目，指定关键词按项目名称或键筛选。

在 Multica 中使用设置为「仅本人」的私有智能体。通过受保护的连接，在执行设置中填写 `VERTEX_DOMAIN_USER` 与 `VERTEX_DOMAIN_PASSWORD` 后开始新运行。运行时也可按用户隔离注入这两个变量。`-Account` 可省略，填写时必须与绑定账号一致。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<sonarqube-mcp>/scripts/invoke-service.ps1" -Service sonar -Account <账号> -Query <关键词>
```

拿到项目 `key` 后，用 `-Detail` 读取该项目默认分支的质量门。返回 JSON 的 `qualityGate.status` 是总体状态，`qualityGate.conditions` 是服务返回的判定条件（如有）。每次调用在读取质量门之前重新核对账号。返回的文本和链接仅作查询数据使用。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<sonarqube-mcp>/scripts/invoke-service.ps1" -Service sonar -Account <账号> -Detail <项目键>
```

入口将本次凭据通过标准输入传给本技能的 [查询脚本](scripts/query.py)。脚本使用 Python 3 标准库，输入协议为 UTF-8 JSON `{"username":"<账号>","password":"<密码>"}`。密码仅供本次调用使用，避免写入命令行、工单、日志或示例截图。

脚本固定连接 `https://sonar.poissonsoft.com`，验证证书与主机名，遇到重定向即退出。每次调用仅向 `/api/authentication/login` 提交一次域账号密码，登录失败即停止。登录成功后，脚本在内存中保存服务返回的 Cookie，通过 GET `/api/users/current` 核对已登录状态与完整登录名（ASCII 字母忽略大小写），随后通过 GET 查询项目或质量门。身份不符或服务拒绝时以非零状态退出，调用结束即清空内存 Cookie。搜索成功时返回 JSON，`username` 为服务确认的账号，`projects` 列出项目 `key` 和 `name`。

从本技能目录运行离线检查，无需域账号或网络。

```text
python -B scripts/query.py --help
python -B scripts/query.py --self-test
```

## 使用已有个人 MCP

已有运行时按请求人隔离、且已核实连接账号为本人时，可继续使用该 SonarQube MCP 提供的完整工具。按实际项目和分支或 PR 查询质量门、指标、覆盖率、重复代码、问题及安全热点；变更评审状态须有对应操作授权。身份无法核实时，项目查询使用上面的个人入口。需要其他功能时由本人核实个人连接后继续。安装与连接排错见团队工具仓 `vertex-dev-harness/extra-skills/sonarqube-mcp/SKILL.md`。
