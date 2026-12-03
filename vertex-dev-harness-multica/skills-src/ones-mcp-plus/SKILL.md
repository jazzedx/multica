---
name: ones-mcp-plus
description: 在 Multica 私聊中用请求人已绑定的域账号维护 ONES 个人 API key，并调用 Wiki 页面工具。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# ONES Wiki

在请求人当前的 Multica 私聊中，直接调用本轮 `poisson-services` 提供的个人工具。服务端先用发起人已绑定的域账号登录，再创建或复用名为 `multica-ones-mcp-plus` 的个人 API key。工具参数只传页面条件。不要索取、复述或保存 API key。

- `wiki_list_spaces`：列出可见页面组。多个团队时传 `team`。
- `wiki_create_page`：新建协同页面。传 `title`，以及 `space_id`（空间根页面下）或 `parent_page_id`。正文用 `markdown`。
- `wiki_read_page`：读取块目录和 `base_revision`。
- `wiki_preview_edit`：预览，不保存。
- `wiki_edit_page`：传入同一次读取的 `base_revision` 和新的 `request_id`。`operations` 可以是 `{"markdown":"追加段落"}`、`{"block_id","old","new"}`（原文必须唯一）或 `{"block_id","markdown"}`。也可以只改 `title`。
- `wiki_operation_status`：用原来的 `request_id` 查询结果。

`saved` 为真才表示写入成功。账号未绑定时，请本人打开「个人设置 → 泊松域账号」。个人 API key 数量已满时，请本人到 ONES「个人中心 → 个人 API keys」删除不用的 key。不要执行本地安装，不要读取密钥文件。
