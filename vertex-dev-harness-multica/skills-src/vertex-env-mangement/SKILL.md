---
name: vertex-env-mangement
description: 查询 Vertex 家里环境的 Linux 与 Windows 主机 SSH、RDP、内网地址和登录账号，定位 Multica 开发机及代码仓库。密码统一在 ONES「环境地址」页查询，本技能只保存地址与账号。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# Vertex 环境查询

清单来自 ONES「环境地址」的「1、家里环境」，于 2026-12-03 摘录。日常按主机名查询下表，返回请求所需的地址、端口和账号。

**密码不在本技能中保存。** 需要登录时，按主机名到 ONES「环境地址」页同一行的「账号密码」字段查询：[环境地址](https://ones.poissonsoft.com/wiki/#/team/YM4DjGQY/page/SixWG6eX)。查询前先确认请求人已经获得该主机的使用授权。取到的密码只在本次连接中使用，写进个人凭据存储或私有运行时的加密文件，不要写回技能、工单、文档或代码仓。

## Linux

SSH 端口统一为 `8798`，账号统一为 `root`。

| 主机 | 系统 | SSH 地址 | 内网 IP | 环境与状态 |
|---|---|---|---|---|
| `d4-ai-multiagent-01` | Ubuntu 22.04 LTS | `124.71.206.193` | `172.16.0.193` | Vertex 生产环境，勿做写操作 |
| `cad-algorithm-optimize-01` | Ubuntu 22.04 LTS | `1.94.118.252` | `172.16.0.195` | Vertex 测试环境 |
| `d4-ai-rag-01` | Ubuntu 22.04 LTS | `115.120.212.195` | `172.16.0.81` | VertexCowork 预研，魏老师独占，密码已改 |
| `d4-ai-storage-01` | Ubuntu 22.04 LTS | `124.71.163.112` | `172.16.0.54` | VertexCowork 预研，魏老师独占，密码已改 |
| `d4-cad-ai-agent-02` | Ubuntu 22.04 LTS | `115.120.246.187` | `172.16.0.168` | 演示与实验环境 |
| `d4-cad-ai-agent-03` | Ubuntu 22.04，32C/128G，300G+2T | `123.60.88.73` | `172.16.0.20` | 魏老师在用 |
| `d4-cad-ai-agent-04` | Ubuntu 22.04，32C/128G，300G+2T | `124.71.140.19` | `172.16.0.94` | 魏老师在用 |
| `d4-cad-ai-agent-05` | Ubuntu 22.04，32C/128G，300G+2T | `121.36.250.231` | `172.16.0.178` | 魏老师在用 |
| `d4-cad-ai-agent-06` | Ubuntu 22.04，32C/128G，300G+2T | `123.60.100.5` | `172.16.0.125` | 魏老师在用 |
| `d4-cad-ai-agent-07` | Ubuntu 22.04，32C/128G，300G+2T | `115.120.248.11` | `172.16.0.147` | Vertex Harness AI 流水线开发机 |
| `d4-cad-ai-agent-08` | Ubuntu 22.04，32C/128G，300G+2T | `119.3.152.41` | `172.16.0.204` | Vertex Harness AI 流水线 |

## Windows

RDP 端口统一为 `3389`，OpenSSH 端口统一为 `22`，账号统一为 `administrator`。以下记录的 RDP 地址大多为公网入口，`cad-actor-18` 记录的是内网地址。

| 主机 | 系统 | RDP 地址 | 内网 IP | 环境与状态 |
|---|---|---|---|---|
| `d4-cad-actor-03` | Windows Server 2019 | `60.204.134.45` | `172.16.0.119` | CATIA V5-6R2018、V5-6R2022 |
| `d4-cad-actor-04` | Windows Server 2019 | `124.70.210.205` | `172.16.0.106` | CATIA B26/B28/B32、SOLIDWORKS 2025、Creo 12.4、AutoCAD 2027、IntePLM |
| `d4-cad-actor-05` | Windows Server 2019 | `1.94.144.199` | `172.16.0.24` | SOLIDWORKS 2023/2025、Creo 4.0 |
| `cad-parasolid-actor-06` | Windows Server 2019 | `123.60.47.169` | `172.16.0.32` | CATIA V5-6R2022、NX 2506、SOLIDWORKS 2023 |
| `cad-ps-kernel-actor-07` | Windows Server 2016 | `124.71.167.52` | `172.16.0.207` | 资源已释放，地址仅供辨认旧记录 |
| `cad-actor-08` | Windows Server 2019 | `119.3.155.107` | `172.16.0.164` | CATIA V5-6R2022、Creo 4.0 |
| `cad-actor-09` | Windows Server 2019 | `60.204.237.162` | `172.16.0.108` | CATIA V5-6R2022、SOLIDWORKS 2025 |
| `cad-actor-10` | Windows Server 2019 | `123.60.103.141` | `172.16.0.9` | Vertex 生产环境，勿做写操作 |
| `cad-actor-11` | Windows Server 2019 | `60.204.208.232` | `172.16.0.130` | CATIA V5R18/R19/R21/V5-6R2022、RADE、Creo 4.0/11.0、SOLIDWORKS 2025 |
| `cad-actor-12` | — | — | — | 此名称已停用，指向 `d4-cad-ai-agent-02` |
| `cad-actor-13` | Windows Server 2019 | `1.94.9.108` | `172.16.0.4` | 魏老师在用 |
| `cad-actor-14` | Windows Server 2019 | `115.120.218.210` | `172.16.0.29` | CATIA V5-6R2022、SOLIDWORKS 2025 |
| `cad-actor-15` | Windows Server 2019 | `123.60.109.178` | `172.16.0.136` | CATIA V5-6R2022、SOLIDWORKS 2025 |
| `cad-actor-16` | Windows Server 2019 | `124.71.194.121` | `172.16.0.82` | CATIA V5-6R2022、SOLIDWORKS 2025 |
| `cad-actor-gpu-17` | Windows GPU，24C/96G | `121.37.156.17` | `172.16.0.89` | CATIA V5-6R2022、SOLIDWORKS 2025、3DEXPERIENCE |
| `cad-actor-18` | Windows，16C/128G | `172.16.0.213`（内网） | `172.16.0.213` | 天喻软件超聚变交付团队在用 |
| `cad-actor-19` | Windows，16C/128G | `123.60.161.58` | `172.16.0.243` | 天喻软件超聚变交付团队在用 |

## Multica 开发入口

- Multica 工作区 `Vertex-AI`：[登录入口](https://vertex-harness.poissonsoft.com/)。
- 开发机 `d4-cad-ai-agent-07`，工作区根目录 `/data/vertex`。执行前用 `hostname -s` 和 `pwd -P` 核对主机及路径，再按项目配置确定仓库子目录。若运行时在其他主机，使用调用者授权的 SSH 身份进入开发机。
- Multica Gitea 仓库：[Vertex-Harness/ps-vertex-solution](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)。按仓库页面实际提供的 clone 地址与绑定标识核对远端。

## 使用规则

- 先确认请求人对目标主机有使用权，再按上表核对地址、端口和账号。生产环境（`d4-ai-multiagent-01`、`cad-actor-10`）只做只读查询，禁止写操作。
- 密码按主机名到 ONES「环境地址」页查询，不在对话、工单、技能或凭证文件里回显。取到后由请求人自己的终端或私有运行时加密保存。
- `d4-ai-rag-01`、`d4-ai-storage-01` 的密码已被魏老师修改，与页面记录不一致时以实际持有者告知的为准，不要反复试错。
- 占用共享执行机、写入共享环境数据前先取得授权。

来源：[ONES 环境地址·家里环境](https://ones.poissonsoft.com/wiki/#/team/YM4DjGQY/page/SixWG6eX)。
