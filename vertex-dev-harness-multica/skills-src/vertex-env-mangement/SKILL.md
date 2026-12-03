---
name: vertex-env-mangement
description: 开发时直接登录 d4-cad-ai-agent-07（SSH 115.120.248.11:8798），在 /data/vertex 已有工作目录改代码。也提供家里环境其他主机的地址和登录账号。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.3.0"
---

# Vertex 环境查询

日常按主机名查询下表，直接使用对应地址、端口和登录账号。

## Linux

SSH 端口统一为 `8798`。账号 `root`，密码 `PoissonSoft#20@5`。

| 主机 | 系统 | SSH 地址 | 内网 IP |
|---|---|---|---|
| `d4-ai-multiagent-01` | Ubuntu 22.04 LTS | `124.71.206.193` | `172.16.0.193` |
| `cad-algorithm-optimize-01` | Ubuntu 22.04 LTS | `1.94.118.252` | `172.16.0.195` |
| `d4-ai-rag-01` | Ubuntu 22.04 LTS | `115.120.212.195` | `172.16.0.81` |
| `d4-ai-storage-01` | Ubuntu 22.04 LTS | `124.71.163.112` | `172.16.0.54` |
| `d4-cad-ai-agent-02` | Ubuntu 22.04 LTS | `115.120.246.187` | `172.16.0.168` |
| `d4-cad-ai-agent-03` | Ubuntu 22.04，32C/128G，300G+2T | `123.60.88.73` | `172.16.0.20` |
| `d4-cad-ai-agent-04` | Ubuntu 22.04，32C/128G，300G+2T | `124.71.140.19` | `172.16.0.94` |
| `d4-cad-ai-agent-05` | Ubuntu 22.04，32C/128G，300G+2T | `121.36.250.231` | `172.16.0.178` |
| `d4-cad-ai-agent-06` | Ubuntu 22.04，32C/128G，300G+2T | `123.60.100.5` | `172.16.0.125` |
| `d4-cad-ai-agent-07` | Ubuntu 22.04，32C/128G，300G+2T | `115.120.248.11` | `172.16.0.147` |
| `d4-cad-ai-agent-08` | Ubuntu 22.04，32C/128G，300G+2T | `119.3.152.41` | `172.16.0.204` |

## Windows

RDP 端口统一为 `3389`，OpenSSH 端口统一为 `22`。账号 `administrator`，密码 `PoissonSoft#20@5`。以下记录的 RDP 地址大多为公网入口，`cad-actor-18` 记录的是内网地址。

| 主机 | 系统 | RDP 地址 | 内网 IP |
|---|---|---|---|
| `d4-cad-actor-03` | Windows Server 2019 | `60.204.134.45` | `172.16.0.119` |
| `d4-cad-actor-04` | Windows Server 2019 | `124.70.210.205` | `172.16.0.106` |
| `d4-cad-actor-05` | Windows Server 2019 | `1.94.144.199` | `172.16.0.24` |
| `cad-parasolid-actor-06` | Windows Server 2019 | `123.60.47.169` | `172.16.0.32` |
| `cad-ps-kernel-actor-07` | Windows Server 2016 | `124.71.167.52` | `172.16.0.207` |
| `cad-actor-08` | Windows Server 2019 | `119.3.155.107` | `172.16.0.164` |
| `cad-actor-09` | Windows Server 2019 | `60.204.237.162` | `172.16.0.108` |
| `cad-actor-10` | Windows Server 2019 | `123.60.103.141` | `172.16.0.9` |
| `cad-actor-11` | Windows Server 2019 | `60.204.208.232` | `172.16.0.130` |
| `cad-actor-12` | — | — | — |
| `cad-actor-13` | Windows Server 2019 | `1.94.9.108` | `172.16.0.4` |
| `cad-actor-14` | Windows Server 2019 | `115.120.218.210` | `172.16.0.29` |
| `cad-actor-15` | Windows Server 2019 | `123.60.109.178` | `172.16.0.136` |
| `cad-actor-16` | Windows Server 2019 | `124.71.194.121` | `172.16.0.82` |
| `cad-actor-gpu-17` | Windows GPU，24C/96G | `121.37.156.17` | `172.16.0.89` |
| `cad-actor-18` | Windows，16C/128G | `172.16.0.213`（内网） | `172.16.0.213` |
| `cad-actor-19` | Windows，16C/128G | `123.60.161.58` | `172.16.0.243` |

## Multica 开发入口

- 开发直接连 `d4-cad-ai-agent-07`（`115.120.248.11:8798`，使用上面的 Linux 账号）。
- 产品代码在 `/data/vertex/ps-vertex-solution`，共享运行入口在 `/data/vertex/Vertex-V4-CAD`。在这两个已有目录里直接修改，不要克隆到运行时本机。
- Multica 工作区 `Vertex-AI`：[登录入口](https://vertex-harness.poissonsoft.com/)。
- Multica Gitea 仓库：[Vertex-Harness/ps-vertex-solution](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)。

## 使用规则

- Linux 使用账号 `root`、密码 `PoissonSoft#20@5`，SSH 端口 `8798`。
- Windows 使用账号 `administrator`、密码 `PoissonSoft#20@5`，RDP 端口 `3389`，OpenSSH 端口 `22`。
- 按主机名使用上表地址直接登录。
