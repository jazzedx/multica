# 审计工具

## Trivy

[Trivy](https://trivy.dev) 是 Aqua Security 的开源扫描器（Apache-2.0），一个命令完成依赖清单（SBOM）、许可证、依赖漏洞与疑似密钥扫描，在本机运行。

### 安装

```bash
curl -sfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh | sh -s -- -b ~/.local/bin
trivy --version
```

也可以用包管理器（`brew install trivy`、`apt`、`yum`）或下载 GitHub Releases 中的二进制包。安装属于修改本机环境，先告诉用户。

### 漏洞库

- 第一次扫描漏洞时下载漏洞库，需要几分钟，之后每天自动更新；后续每次扫描通常在一分钟以内。
- WSL 中报错 `error getting credentials ... docker-credential-desktop.exe: exec format error` 时，是 `~/.docker/config.json` 配置了 Windows 的凭据助手。运行前设置 `export DOCKER_CONFIG=$HOME/.trivy-docker`（一个空目录）即可，不需要修改 Docker 配置。
- 无法访问 `ghcr.io` 时，用公司镜像：在项目配置 `audit.trivy_args` 中加 `--db-repository <镜像>/trivy-db`、`--java-db-repository <镜像>/trivy-java-db`。
- 完全离线时，在能联网的机器上执行 `trivy fs --download-db-only` 与 `trivy fs --download-java-db-only`，把缓存目录（默认 `~/.cache/trivy`）复制过来，再加 `--skip-db-update --skip-java-db-update --offline-scan`。

### `audit.py` 执行的命令

```bash
trivy fs --quiet --scanners vuln,secret,license --license-full --list-all-pkgs \
  --skip-dirs "**/docs/workitems" --format json --output audit-trivy.json <仓库>
trivy convert --format cyclonedx --output audit-sbom.cdx.json audit-trivy.json
```

指定 `--base`，或自动找到 main、master 时，还会用临时 worktree 检出基线再扫描一次（`audit-trivy-base.json`），扫描完删除 worktree。

已经单独运行过 Trivy 时，用 `audit.py summarize <结果.json> --repo <仓库> [--baseline <基线结果.json>]` 生成同样的摘要。

### 识别的限制

| 生态 | 依赖清单 | 许可证信息来源 | 注意 |
|---|---|---|---|
| npm、pnpm、yarn | 锁文件 | `node_modules` 中各包的 `package.json` | 先安装依赖（`pnpm install`），否则许可证多为「未识别」 |
| Maven | `pom.xml` | 本地仓库 `~/.m2` 或远程仓库中的 POM | 无法访问 Maven 仓库时结果不完整；Gradle 需要锁文件 |
| Python | `uv.lock`、`poetry.lock`、`requirements.txt` | Trivy 不读取；`audit.py` 从仓库的 `.venv` 读取包元数据补充 | 先 `uv sync`；只有 `requirements.txt` 且没有虚拟环境时许可证为「未识别」 |
| Go | `go.mod`、`go.sum` | 模块缓存中的 LICENSE 文件 | 先 `go mod download` |
| C/C++ | 没有统一清单 | 只能识别源码文件中的许可证声明 | 第三方库按目录登记在 `third_party_paths` |

- 开发依赖（例如 `devDependencies`、uv 的 dev 分组）默认不扫描，它们不随产品交付。需要时在 `audit.trivy_args` 中加 `--include-dev-deps`。
- 疑似密钥与代码行只统计会被提交的文件：被 `.gitignore` 忽略的本机文件（例如 `data/` 下的密钥）不计入。
- 扫描结果为「未识别」的组件需要人工确认，见 [license-policy.md](license-policy.md)。

## 没有 Trivy 时

用户不同意安装或无法安装时，用各生态自带的工具，在报告「1 审计范围」中写明覆盖范围与缺口：

| 生态 | 漏洞 | 许可证 |
|---|---|---|
| npm、pnpm | `pnpm audit --json`、`npm audit --json` | `npx license-checker --json`（需要用户同意下载） |
| Maven | `mvn org.owasp:dependency-check-maven:check` | `mvn org.codehaus.mojo:license-maven-plugin:aggregate-third-party-report` |
| Python | `uvx pip-audit` | `uvx pip-licenses --format=json` |
| Go | `govulncheck ./...` | `go-licenses report ./...` |

这时自主可控率的依赖组件口径用依赖树（`mvn dependency:tree`、`pnpm list --depth Infinity`、`uv tree`）人工统计；代码行口径用 `git ls-files` 加排除规则统计。

## SonarQube

| 用途 | MCP 工具 |
|---|---|
| 查找项目 | `search_my_sonarqube_projects` |
| 本机分析改动文件 | `analyze_code_snippet` |
| 质量门 | `get_project_quality_gate_status` |
| 问题 | `search_sonar_issues_in_projects`（分支用 `branch`，评审用 `pullRequest`） |
| 安全热点 | `search_security_hotspots`、`show_security_hotspot` |
| 重复代码 | `get_duplications`、`search_duplicated_files` |
| 覆盖率 | `get_component_measures`、`search_files_by_coverage` |
| 规则说明 | `show_rule` |

项目键按项目配置「仓库」或仓库中的 `sonar-project.properties`、`pom.xml` 查找；找不到时用 `search_my_sonarqube_projects` 按仓库名搜索。修改问题或热点的状态（`change_sonar_issue_status`、`change_security_hotspot_status`）会影响团队共享的数据，先取得用户同意。
