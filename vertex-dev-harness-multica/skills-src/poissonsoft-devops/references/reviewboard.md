# Review Board / RBT

服务地址默认 `https://rb.poissonsoft.com`。登录态写入用户主目录 `~/.rbtools-cookies`，供 `rbt post` 与 `devops_cicd.py merge --review-id` 复用。

## 登录

```bash
S="/技能绝对路径/scripts"
python3 "$S/rbt_auth.py" whoami
# cookie 无效时用域账号执行 rbt login：
python3 "$S/rbt_auth.py" login
```

- Multica：必须已有 `VERTEX_DOMAIN_*`；不要向用户要密码。  
- 本地：可按 [credentials.md](credentials.md) 经环境变量传入。  
- 需已安装 RBTools（`rbt` 在 PATH 中）。

## 发起或更新评审

在目标 Git 仓库根目录操作，先确认 `.reviewboardrc` 或 `--server` 指向公司 Review Board。个人分支已推送到 GitLab 且 SHA 已回读后：

```bash
rbt post --tracking-branch origin/main --target-people <审批人逗号分隔> ...
# 或更新已有评审
rbt post -r <评审编号> ...
```

具体参数、Summary / Description 格式、敏感词与审批人名单以项目配置「提交与评审」为准。未取得本轮确认前不要执行 `rbt post`。

## 只读检查与 AI 评审

读取评审、差异与已有意见时，复用 cookie 调用 Web API（`GET /api/session/`、`/api/review-requests/...`）。详细阅读与 AI 评审步骤可参考同仓库扩展技能 `team-code-submit` 的 `references/reviewboard-ai-review.md`；本技能只保证域账号登录打通。

创建远程意见草稿、发布意见、`Ship It!` 修改状态均需用户单独授权。
