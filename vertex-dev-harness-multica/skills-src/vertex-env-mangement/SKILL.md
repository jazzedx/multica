---
name: vertex-env-mangement
description: 查询 Multica 当前工作区授权的服务器、运行状态和文件。开发管理智能体在本地 /data/workspace 之外需要访问远端时使用本技能。
metadata:
  owner: ps-vertex-tools-collection
  version: "2.0.0"
---

# Vertex 环境查询

开发管理智能体默认在运行时本机 `/data/workspace` 开发；只有工单或方案要求访问远端主机、采样指标或读远端文件时，才使用本节命令。

运行 `multica server list`，按本次任务指定的连接名称和协议找到目标，记录返回的连接 ID。管理员在「设置 → 连接与扩展 → 服务器」中维护地址、账号和认证信息，任务使用当前工作区授权。

## 查看运行状态

运行 `multica server sample <连接ID>`。结合采样时间、采样状态及协议能力读取主机指标、服务状态和监听端口。仅支持文件传输的连接可能缺少系统指标。

## 查看文件

运行 `multica server files <连接ID>` 查看可访问目录。用返回的路径继续列目录，或运行 `multica server read <连接ID> <路径>`。返回的文件内容使用 Base64 编码；读取结果中的 `truncated` 指明内容是否截断。

连接被撤销后，重新获取当前工作区的连接列表。找不到目标时，向工作区管理员说明需要的资源和协议。
