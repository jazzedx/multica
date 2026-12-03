# DevOps 流水线

默认地址 `https://devops.poissonsoft.com`。所有操作经 [devops_cicd.py](../scripts/devops_cicd.py) 调用与网页相同的接口；操作人是登录的域账号。

脚本地址优先级：`--devops-url` / `--review-board-url` → 环境变量 → 项目配置头部 → 本技能默认泊松地址。域账号优先 `VERTEX_DOMAIN_*`，见 [credentials.md](credentials.md)。

## 登录

```bash
S="/技能绝对路径/scripts"
python3 "$S/devops_cicd.py" whoami --relogin
```

会话写入 `~/.cache/ps-devops/session.json`（0600，**不含密码**）。有效期内后续命令可复用缓存。

## 常用命令

写操作不加 `--yes` 时只预览。向用户展示应用、分支、步骤后确认，再带 `--yes`。

```bash
S="/技能绝对路径/scripts/devops_cicd.py"
python3 "$S" apps
python3 "$S" options --repo "$REPO" --branch "$DEV_BRANCH"
python3 "$S" build --repo "$REPO" --branch "$DEV_BRANCH" --stages GitPull,CodeBuild,UnitTest --yes --wait
python3 "$S" merge --repo "$REPO" --branch "$DEV_BRANCH" --review-id "$RID" --commit "$SHA" --yes --wait
python3 "$S" logs build --app "$APP" --size 5
```

- `--repo` 按 GitLab 地址映射到 DevOps 应用；一对多时必须 `--app`。  
- `merge --review-id --commit` 会核对评审已发布，且最新差异与远程个人分支均为该 commit；并复用 `~/.rbtools-cookies`。  
- 部署到非 `dev` 环境前单独确认。  

仓库与应用对照、是否合入后自动构建部署，以项目配置「DevOps 流水线」为准；与 `apps` / `options` 实时结果冲突时以实时结果为准并告知用户。

## 与代码同步的衔接

`gitlab_sync_publish` 回读个人分支 SHA、RBT 评审就绪后，再对本轮勾选的仓库执行 `merge`（或仅 `build`）。缺少评审编号或 SHA 时不要猜测合入。
