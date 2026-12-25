# 合并上游版本

二开跟随上游发布合并。本文是合并时的操作手册：先说定下来的做法，再列每次合并的步骤，
最后对照每一项裁剪靠什么守住。裁剪清单本身在 `scripts/vertex/trims.json`，每一项都写了理由。

## 定下来的做法

- 上游版本用 `git merge` 合入，不变基、不改写二开的历史。历史问题用新提交修。
- 营销页继续删除，商业许可证目录 `packages/ee`、`server/ee` 必须整目录删除。
- 桌面端、移动端保留源码、移出构建，两个目录与上游逐字一致，见 [桌面端和移动端目录的去留](fork-desktop-mobile-decision.zh.md)。
- 上游的入口按"关入口、留代码"处理，开关集中在两处，见 [私有部署的开关](fork-deployment.zh.md)。
- **上游迁移用上游的原名，合并时不改号；二开新迁移用 UTC 时间戳编号**（2026-12-22 定）。
  新迁移一律用 `node scripts/vertex/new-migration.mjs <snake_case_name>` 生成，不取"下一个号"，
  见[迁移编号](#迁移编号)。
- **commit message 用 `VTX-<编号> 【类型】主题`**（2026-12-21 定）。类型取
  `feat|fix|docs|refactor|perf|test|chore|style|ci|build`，`VERT-<编号>` 同样接受。
  merge、revert 和上游合并提交豁免。校验在 `scripts/vertex/check-commit-message.mjs`：
  本地 hook 经 `git config core.hooksPath scripts/githooks` 生效（`pnpm install` 的
  `prepare` 脚本自动配置），对 `vertex-dev` 和 `agent/*` 分支强制，`main` 等
  上游风格分支不校验；存量提交不回改。
- **二开功能的界面文案只维护 zh-Hans / en**（2026-12-21 定）。二开的新文案放进二开自己的
  命名空间（参照 `packages/views/boards/locales/`，只有 `en.json` 和 `zh-Hans.json`），
  不进 `packages/views/locales` 的九语言 parity 集，其余语言在运行时回落英文；
  上游的九语言文案合并时保持上游原样，二开只回补中英文。
- **二开功能的入口与命名以二开的 feature registry 为唯一事实源**。新增入口（侧栏、命令面板、
  设置页、工作区页面）必须先在 `packages/views/feature-map` 的登记表里登记，
  不在上游代码里散落第二份命名。
- **热点上游文件里的二开新增代码放同包独立文件**（`*_fork.go`），不再往上游行数里塞整块新代码；
  对上游函数的修改尽量收窄成小改。现状见[热点文件的二开落位](#热点文件的二开落位)。

## 每次合并的步骤

1. 取上游：`git fetch upstream --tags`。
2. 预检（只读，不改任何分支、暂存区和工作区）：

   ```bash
   scripts/vertex/upstream-merge.sh precheck upstream/main   # 或某个版本标签，例如 v0.18.0
   ```

   输出包括：
   - 冲突按类别分组：
     - `TRIM`：落在裁剪清单里的路径，或者合并结果里出现了禁止的引用（例如 `server/sqlc.yaml` 的 ee 段）；
     - `GENERATED`：锁文件和 sqlc 生成代码；
     - `MIGRATION`：迁移文件和迁移登记；
     - `DOC-LOCALE`：文档和多语言文案；
     - `FEATURE`：其余真正要看代码的冲突。
   - 不报冲突、但会被加回来的裁剪路径。只处理冲突列表的话，这些文件会悄悄进来。
   - 合并结果里的禁止引用。
   - 上游新增的迁移里，编号已被二开占用的那些。二开迁移不再占用上游的编号，这里应为 0；
     不为 0 说明有二开迁移用错了编号，先处理它，不要改上游的。
   - 二开在"必须与上游一致"的目录里的改动。
3. 在工作分支上合并：`git merge <ref>`。有冲突就停在合并状态，不要急着提交。
4. 合并后处理：

   ```bash
   scripts/vertex/upstream-merge.sh post
   ```

   它会 `git rm` 掉所有裁剪路径（顺带解决它们的修改/删除冲突），按类别列出剩下的冲突，
   检查桌面端、移动端目录是否仍与上游一致，最后跑裁剪守卫。它不会提交。
   退出码 1 表示还有事要做，输出里列着。
5. 按类别解决剩下的冲突：
   - `TRIM`：删掉禁止的引用，例如 `server/sqlc.yaml` 里整段 `ee/` 配置。
   - `GENERATED`：任取一边，先解决源文件（`server/pkg/db/queries/*.sql`、各 `package.json`），再重新生成：
     `make sqlc`、`pnpm install --lockfile-only`，改过 `reserved_slugs.json` 时还要 `pnpm generate:reserved-slugs`。
   - `MIGRATION`：上游的迁移文件按原名、原内容合入，不改号。`server/cmd/migrate/main.go` 等登记和测试取上游一边，
     再补回二开的几行钩子；二开自己的登记在 `*_fork.go` 里，不参与冲突。
     `server/sqlc.yaml` 的迁移列表保持上游各行在前，二开的五位、十四位两行在后。
     上游带来了新迁移的，把 `server/internal/migrations/migrations_lint_fork_test.go` 里的 `lastMergedUpstreamNumber`
     改成上游的最高编号（预检会打印这个数）；不改的话第 7 步的 Go 测试会报错。没有冲突时也要改。
     上游自己给已合入的迁移改了名的，用上游的新名，并把旧名登记到 `server/cmd/migrate/renamed_migrations_fork.go`。
   - `DOC-LOCALE`：先取上游的措辞，再只在中英文里补回二开的改动
     （二开功能只维护 zh-Hans / en 文案，见「定下来的做法」）。
   - `FEATURE`：逐个看代码。动手前先查 `git log upstream/main -- <路径>`，上游已经做了同一件事的，用上游的实现。
6. 再跑一次 `scripts/vertex/upstream-merge.sh post`，退出码为 0 后提交合并。
7. 验证：
   - `pnpm test:scripts`（含裁剪守卫）；
   - `cd server && go build ./... && go test ./cmd/server -run 'TestDeployment|TestRouteFamily|TestCloseDeploymentRoutes' && go test ./internal/featureflags`
     （`cmd/server` 的测试需要数据库，用临时库，不要指向在用的实例）；
   - 迁移编号：提交合并后运行
     `node scripts/check-migration-numbers.mjs --base origin/vertex-dev --head HEAD --upstream <ref>`，
     `<ref>` 与第 3 步相同。上游带来的文件按 `<ref>` 里的同名文件放行，其余新增迁移仍须用时间戳。
     `migration-numbers` 工作流不知道合的是哪个版本，合并若走 PR，这项检查会报失败，以手工运行的结果为准；
   - `cd server && go test ./internal/migrations ./cmd/migrate`（同样用临时库）；
   - 在一个新建的空库上完整执行一次迁移：`cd server && DATABASE_URL=<临时库> go run ./cmd/migrate up`。
     上游的新迁移会排在所有二开迁移之前，这一步确认它们之间没有依赖冲突；
   - `pnpm --filter @multica/views exec vitest run feature-map`；
   - 前端的类型检查、lint 和测试。

## 每项裁剪靠什么守住

| 功能 | 做法 | 界面上的关口 | 服务端的关口 | 守住它的测试 |
| --- | --- | --- | --- | --- |
| 商业许可代码（`packages/ee`、`server/ee`） | 整目录删除 | 无 | 不编译进服务端 | `scripts/vertex/trims.test.mjs`（路径和引用） |
| 营销页 | 删除源码，旧地址重定向 | `apps/web/proxy.ts` 与 `apps/web/lib/hidden-landing.ts` | 无 | `apps/web/lib/hidden-landing.test.ts`、`scripts/vertex/trims.test.mjs` |
| 桌面端、移动端 | 保留源码，移出工作区 | `deployment.ts` 的 `desktopApp: false` | 无 | `upstream-merge.sh post` 检查目录与上游一致 |
| 飞书以外的消息渠道 | 关入口 | `deployment.ts` 的 `channels`（白名单） | `deployment.go` 按路径段关闭 | `deployment_routes_fork_test.go`、`settings-navigation.deployment.test.ts` |
| 厂商托管的运行时（Qoder） | 关入口 | `deployment.ts` 的 `hostedRuntimes` | `deployment.go` 关闭 `qoder` 路径段 | `deployment_routes_fork_test.go`（清单仍能匹配到路由） |
| 托管版计费、销售表单 | 关入口加功能开关 | `billing_workspace_subscriptions` 开关 | `deployment.go` 按路径前缀关闭 | `deployment_routes_fork_test.go`、`keys_fork_test.go` |
| 插件目录、Composio 应用 | 上游开关默认关闭 | `plugins_v1`、`composio_mcp_apps` 开关 | 处理函数检查同一开关 | `server/internal/featureflags/keys_fork_test.go` |
| 更新日志、Discord、GitHub 标星 | 关入口 | `deployment.ts` 的 `marketing` | `deployment.go` 关闭 `star-prompt`、`github-star` | `help-launcher.deployment.test.tsx`、`deployment_routes_fork_test.go` |
| 遥测和产品分析 | 环境变量默认值 | 无 | `deployment.go` 的默认值 | `deployment_test.go` |
| 功能目录（名称与用途的唯一来源） | 二开自有的登记表 | 侧栏、命令面板、功能地图读它 | 无 | `packages/views/feature-map/registry-coverage.test.ts`（设置页标签和工作区页面都要登记） |

`trims.json` 的 `idleUpstreamFiles` 列着营销页删除后留下、但属于上游的文件（`landing.css`、`sitemap.ts` 等）。
它们闲置是有意的：删掉只会多出修改/删除冲突，不要当成二开残留去清理。

已知的空档：服务端无法从路由形状认出一个新的厂商托管运行时，只能在预检列出的 `FEATURE`
冲突和上游的更新说明里留意；`/api/site/star` 这类营销页的接口仍对外提供，原因写在测试的放行清单里。

## 热点文件的二开落位

`daemon.go`、`task.go`、`client.ts` 是与上游冲突最多的三个文件。二开新增的逻辑要收进独立文件，
让上游改动落不到它头上；对上游函数本身的修改收不了，只能尽量小。

已收进独立文件（2026-12-21）：

- `server/internal/daemon/relay_fork.go`：仓库 Git 凭据查询、按 ref 准备仓库、
  仓库列表补齐、relay MCP 的续跑拦截、`repoDataToInfo`（原 `daemon.go`）。
- `server/internal/service/task_fork.go`：RunInitiator / enqueueInitiator、
  小队定义来源与入队、私聊发送者身份、quick-create 提交判定与完成通知（原 `task.go`）。

还没收、按优先级排：

- `packages/core/api/client.ts`：二开给 `ApiClient` 加了约 1100 行方法（泊松域账号、
  代码托管身份、服务账号、交付看板等）。TS 的类不能拆文件，收法是把方法体挪到
  `client_fork.ts` 之类的独立模块（函数收 `ApiClient` 作首参，`request` 已是公开方法），
  `client.ts` 里只留三行左右的委托方法；改动面涉及调用方导入，需要 typecheck 环境齐了再做。
- `server/internal/daemon/daemon.go` 里的织入改动（`runTask` 的 relay 分支、
  `waitCodexRolloutPresent` 的轮询重写等）：这些是改在上游函数体里的，收不动，
  每次合并按 `FEATURE` 冲突逐个看。
- 新写代码从现在起直接落独立文件，别再往这三个文件里加整块。

## 迁移编号

`server/migrations` 里有三类文件，按数字前缀从小到大执行，前缀相同再按文件名：

| 编号 | 归属 | 说明 |
| --- | --- | --- |
| 三位、四位 | 上游 | 文件名和内容与上游一致，二开不在这里新增 |
| `90xxx`（五位） | 二开存量 | 改规则前已部署的二开迁移，在原编号前加 `90`。这一段已封闭，不再新增 |
| 十四位 `YYYYMMDDHHMMSS` | 二开新增 | 创建时的 UTC 时间，由生成脚本写入 |

**新增迁移**：

```bash
node scripts/vertex/new-migration.mjs <snake_case_name>   # 或 pnpm new:migration <snake_case_name>
```

- 新库上先执行全部上游迁移，再执行二开的；已部署的库上，后合入的上游迁移在已执行过的二开迁移之后才执行。
  所以二开迁移不能依赖"排在某个上游迁移之前"，对可能已存在或已删除的对象用 `IF EXISTS` / `IF NOT EXISTS`。
- 迁移进了 `vertex-dev` 就不再改名、不删除：执行记录按文件名保存，改名会让它在已部署的库上重跑。要改就新增一个迁移。
- 建并发索引的迁移，清理登记写在 `server/cmd/migrate/index_cleanups_fork.go`。

**检查**：`scripts/check-migration-numbers.mjs` 拒绝不是时间戳的新增迁移、无效或超前一天以上的时间、
重复的编号，以及改名或删除已合入的迁移（登记在改名表里的除外）；`migration-numbers` 工作流对每个 PR 运行它，`vertex-dev` 的迁移有变化时再对所有未合并的 PR 重跑。`go test ./internal/migrations ./cmd/migrate`
另外检查编号位数、编号唯一、`90xxx` 段没有新增，以及三位、四位编号不超过已合入的上游版本的最高编号
（`lastMergedUpstreamNumber`），所以不走 PR、直接合进 `vertex-dev` 的分支取了"下一个号"也会失败。

**已部署的库**：改过名的迁移（恢复原名的上游迁移和搬到 `90xxx` 的二开迁移）列在
`server/cmd/migrate/renamed_migrations_fork.go`。迁移程序在执行前补齐 `schema_migrations`，
让同一个迁移的新旧两个名字都有记录，所以升级时不重跑、不需要手工处理，换回旧版本也不会重跑。
这张表里的条目不能删，因为库可能从任何一个旧版本升上来。
需要回滚迁移（`migrate down`）时用当前版本执行：旧版本只删旧名字的记录，当前版本下次运行会按新名字的记录补回来，
把已回滚的迁移当成仍已执行。给运维看的说明在 `server/cmd/migrate/README.md`。

## 待决事项

下面几项是这次评估建议、但还没有定的，先记在这里，不在合并时顺手改：

- **营销页恢复源码还是继续删除**：恢复后靠现有的重定向关掉，合并时不再有修改/删除冲突，
  代价是仓库里带着上游品牌的对外内容。
- **二开 CI 放进自己的工作流文件**：上游的工作流恢复原样，二开的检查（含裁剪守卫）放进单独的文件，
  只在 `vertex-dev` 触发，合并时 `.github` 基本不再冲突。
- **二开文档和文案放进自己的文件和命名空间**：文案部分已定（见「定下来的做法」），剩下的问题是
  二开的说明文档是否从本手册拆出独立的文档页。
- **外部文档同步（externalwiki、kbsync）彻底下线**：界面和处理函数已经删除，剩下的代码、中转协议分支和
  `doc_sync_*` 表要么删掉，要么写明保留到哪个版本。
- 其余较小的几项：已关闭渠道和计费的回调页仍能按地址打开（会报错，不会泄露）、移动端补丁的全局放行、
  二开的功能开关写在上游的 `keys.go` 里、二开表的工作区清理语句追加在上游的 `workspace_delete.sql` 里、
  `/api/site/star` 是否关闭。
