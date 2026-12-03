# GitLab

服务地址默认 `https://gl.poissonsoft.com`。域账号经 OAuth password grant 换 token（`read_api` / `write_repository`），与 Multica daemon 的 `gitlab_sync` 一致。

## Multica 代码同步（优先）

同步聚合仓合入结果到公司 GitLab 个人分支时，在请求人私聊中使用本轮 `poisson-services`：

1. `gitlab_sync_preview(...)` — 展示摘要与 digest  
2. 本人发送 `CONFIRM GITLAB SYNC <digest>`  
3. `gitlab_sync_publish(..., digest=...)` — 仅在 `verified` 后报告远程 SHA  

不要用本目录脚本替代上述工具创建个人分支。工具缺失或认证失败时报告阻塞。

## 脚本：连通与查询

路径：`scripts/gitlab_api.py`。

```bash
python3 /技能绝对路径/scripts/gitlab_api.py whoami
python3 /技能绝对路径/scripts/gitlab_api.py project <group>/<project>
python3 /技能绝对路径/scripts/gitlab_api.py project <group>/<project> --branch <个人分支>
```

- `whoami`：登录并打印 GitLab `username`（应与域账号一致）。  
- `project`：打印 `path_with_namespace`、默认分支、指定分支 HEAD commit。  

写操作（推送、删分支、建 MR）不在本脚本范围；构建并合入走 DevOps。凭证规则见 [credentials.md](credentials.md)。
