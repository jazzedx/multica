---
name: multica-local-debug
description: Use when running or debugging the Multica web frontend on a developer machine — starting `next dev`, choosing how to wire a backend (SSH tunnel to the shared backend for frontend-only work, a local Go backend for full-stack changes, or the docker stack), pointing `.env` at a backend, logging in on localhost, or verifying a UI change in a real browser. Covers `REMOTE_API_URL` rewrite pinning, the Origin-pinned login and its session re-host workaround, tunnel keepalive, Windows/PowerShell pitfalls, and Playwright quirks (never-ending networkidle, lab()/oklch() contrast, Base UI invariant errors). 只要要在本地起 Multica 前端、连后端（隧道 / 本地 Go / docker）、改 .env 指向后端、在 localhost 登录、用浏览器验证 UI 改动，或用户说「本地跑一下」「隧道」「本地起后端」「连线上后端」「本地看看效果」，就用本 skill。
---

# 本地调试 Multica 前端

凭据、主机地址、隧道目标一律不在本 skill 里，取自用户目录的 `vertex-dev-infra`（泊松域账号、`<ssh-alias>`（见 vertex-dev-infra） SSH 别名）。本 skill 只讲**怎么做**和**怎么判断**。

## 0. 先选拓扑（90% 的情况是 A）

| 你在改什么 | 拓扑 | 后端 | 数据 | 能不能做删除/流转等写操作 |
|---|---|---|---|---|
| **只改前端**（页面、组件、样式、交互） | **A 隧道** | 线上后端（`ssh -L 13080:127.0.0.1:13080 <ssh-alias>`） | 线上真实数据 | **不能**，那是别人在用的数据 |
| 前端 + Go 后端，要本地复现/改接口 | **B 本地 Go** | 本机 `go run ./cmd/server`（:8080） | 本地 Postgres（可从共享后端的 pg 恢复一份快照） | 能 |
| 前端 + 后端 + collab/daemon/Redis 等中间件 | **C docker 栈** | `make up`（默认 api+collab+web） | 同上 | 能 |

判断依据只有一条：**改动是否触及 `server/`**。不触及就用 A，秒级起、数据真、零配置；触及再上 B/C。

---

## A. 隧道拓扑（只改前端）

### A1. 起隧道

```powershell
# Windows OpenSSH 没有 -f，必须单独占一个终端或后台任务；keepalive 必加，否则空闲几分钟就断
ssh -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o BatchMode=yes -N -L 13080:127.0.0.1:13080 <ssh-alias>
```

验证（`commit` 必须等于线上站点 `/health` 的 commit，否则隧道指错了）：

```powershell
(Invoke-WebRequest http://127.0.0.1:13080/health -UseBasicParsing).Content
```

隧道断了的表现：日志 `client_loop: send disconnect: Connection aborted`，页面上所有 API 转圈/超时。处理：原命令重跑一次即可，dev server 不用动。

### A2. 让前端打到隧道

根 `.env` 里这一行**取消注释**（文件里有一行注释说"本机全栈预览时改用 localhost API"，那是拓扑 B 用的，别被它带偏）：

```
REMOTE_API_URL=http://127.0.0.1:13080
```

`apps/web/next.config.ts` 在启动时把 `REMOTE_API_URL` 固化进 rewrite（`/api`、`/v1`、`/ws`、`/collab`、`/auth`、`/health`、`/mcp`）。**改了 `.env` 必须重启 `next dev`**；只 touch `next.config.ts` 的 mtime 不会触发重载，实测无效。

Windows 上 `pnpm dev:web` 是 `sh -c 'next dev …'`，没有 sh 会报 `'sh' is not recognized`，直接起：

```powershell
cd apps\web; node node_modules/next/dist/bin/next dev --port 3000
```

不要在同一个 checkout 起第二个 dev server（`.next/dev/lock` 冲突）。如果用户终端里已经有一个，**先问再杀**。

验证走对了后端：

```powershell
(Invoke-WebRequest http://localhost:3000/health -UseBasicParsing).Content
# 期望 commit 与隧道一致；若显示 "commit":"local"，说明 rewrite 仍指向本机 8080（REMOTE_API_URL 没生效或没重启）
```

### A3. 登录：localhost 上登不进去，这是设计

后端对登录接口做了 Origin 硬校验（`server/internal/handler/password.go` 的 `passwordBody`）：`Origin` 必须等于配置的站点 origin，所以通过 `localhost:3000` 走密码或邮箱验证码都会被 **403**，前端表现为「请核对邮箱和密码」或「发送验证码失败」。不是隧道坏了，也不是账号错了。

绕法：在真实域名登录一次，把会话 cookie 挂到 localhost（隧道背后是同一个后端，JWT 通用，`/api/me` 返回 200）：

```powershell
# 需要环境变量 MULTICA_SITE_ORIGIN（站点 origin）、MULTICA_LOGIN_EMAIL / MULTICA_LOGIN_PASSWORD（取自 vertex-dev-infra）
node .agents/skills/multica-local-debug/scripts/open-local.cjs                 # 打开有头浏览器，直接落在 /vertex-ai/feedback
node .agents/skills/multica-local-debug/scripts/open-local.cjs --page /vertex-ai/issues --state   # 指定页面，并把会话存成 storageState 给 Playwright 复用
```

脚本做的事：prod 域名走密码登录 → 取 `multica_*` cookie 改 domain 为 localhost → 注入新 context → 打开页面。会话文件写到 `%TEMP%\multica-local-debug\auth.json`，**绝不能进仓**。

无头验证（Playwright 已在仓内 `node_modules/playwright`）：

```js
const { chromium } = require('playwright');           // 在仓库根目录跑
const ctx = await browser.newContext({ storageState: process.env.TEMP + '/multica-local-debug/auth.json' });
```

### A4. 隧道拓扑的红线

线上数据只读。要验证删除/状态流转/提交，用拓扑 B，或在 A 下只验证到弹窗/确认框出现为止（`Escape` 掉）。

---

## B. 本地 Go 后端（前后端都改）— 本机实测通过

### B1. 前提（本机实际状态）

- **Go 有**：`C:\Program Files\Go\bin`（机器级 PATH）。agent 会话的 PATH 可能是旧的、看不到 `go`，先按绝对路径确认再下结论。
- **Git Bash 有**：`C:\Program Files\Git\bin\bash.exe`。**`make` 没有**，但 Makefile 目标全是 `scripts/*.sh`，手动跑即可。
- Docker Desktop 要在跑（`docker info` 报 `//./pipe/docker_engine` 不存在就是没起）。

### B2. 起（一条命令）

```powershell
# = make setup && make api-dev 的手动等价：compose 起 postgres → ensure-postgres
#   → source .env + scripts/local-env.sh → migrate up → go run ./cmd/server（约 30s 起在 :8080）
bash .agents/skills/multica-local-debug/scripts/local-backend.sh
```

由 agent 代跑时要独立进程 + 落日志：

```powershell
Start-Process -FilePath 'C:\Program Files\Git\bin\bash.exe' `
  -ArgumentList '<repo>\.agents\skills\multica-local-debug\scripts\local-backend.sh' `
  -WorkingDirectory '<repo>' -RedirectStandardOutput server.log -RedirectStandardError server.err.log -PassThru
```

**不要**把 `bash -c '<一长串命令>'` 塞进 `-ArgumentList`：带空格的字符串会被截成第一个词（实测 bash 只执行了 `set`，退出码 0、无输出，极难判断）。

`.env` 要点：**把 `REMOTE_API_URL` 注释掉**，`next.config.ts` 的 dev 回退自动指到 `localhost:8080`；`MULTICA_DEV_VERIFICATION_CODE=888888`；`DATABASE_URL` 默认 `multica:multica@localhost:5432/multica`；`JWT_SECRET` 不设也行（脚本给临时值，重启后会话失效）。然后按 A2 重启 `next dev`——`localhost:3000/health` 显示 `"commit":"unknown"` 且 pid 变化，就是打到本地后端了。

`go run` 编译一次就定型，**改了 `server/` 要重启后端**；`next dev` 的 HMR 只覆盖前端。

### B3. 登录与数据

本地默认 `MULTICA_AUTH_MODE` 未设，走传统 `/auth/send-code` + `/auth/verify-code`（不是 prod 的 `/auth/password/*`），登录页是英文邮箱验证码。dev 环境下 Origin 校验取 `scripts/local-env.sh` 里的 `FRONTEND_ORIGIN=http://localhost:3000`，所以 **localhost 能登录**，验证码 `888888`——浏览器实测 `send-code`/`verify-code` 200 → `/api/me` 200。刚重启 dev server 时登录页首次编译可能超过 2 分钟，先用 `Invoke-WebRequest http://localhost:3000/login` 预热再上浏览器。

compose 的 pg 卷是持久的：库里已有 `vertex-ai` 工作区和数据就能直接用；账号首次登录会先跳 `/onboarding`。要补数据就从共享后端的 Postgres `pg_dump` 一份逻辑库恢复到本地（勿整卷拷贝）。
---

## C. docker 栈

`make up`（默认 api+collab+web，`C=` 可加 daemon/desktop）、`make down`、`make status`、`make check`；worktree 用 `.env.worktree`（`make worktree-env` 生成）。细节见 `make help`。依赖 bash + make，**本机没有 `make`，这条路径未在本机验证过**；需要 collab/daemon 时再装 make（`scoop install make` / `choco install make`）或直接读 `scripts/dev-env.sh` 对应段落手动跑。

---

## 验证改动（三种拓扑通用）

- `pnpm --filter @multica/views typecheck`、`pnpm --filter @multica/ui typecheck`
- `pnpm check:ui-tokens` / `check:ui-radii` / `check:ui-outlines` / `check:ui-transitions` / `check:ui-exports`
- 相关目录单测：`pnpm --filter @multica/views exec vitest run <dir>`
- lint：整个目录可能本来就有 `i18next/no-literal-string`（fork 的功能模块是中文字面量写法），对比 **HEAD 基线**看有没有新增非字面量错误即可，别被数量吓到
- 视觉回归：Playwright 加 `storageState`，三视口（1440 / 1024 / 390）截图对比

## 踩过的坑（按浪费时间的顺序）

1. **`waitUntil: 'networkidle'` 永远等不到**——页面常驻轮询 `/api/search-index/changes`。一律 `domcontentloaded` + 显式 `waitForSelector`。
2. **行内「第一个 button」不是你以为的图标**——反馈列表里第一个是状态流转触发器。按 `getByRole('button', { name: '<aria-label>' })` 定位。
3. **对比度检查要先合成透明底色**——主题色是 `lab()` / `oklch(... / 0.1)`，直接读 `backgroundColor` 填 canvas 会得到假值（实测把 17:1 算成 4:1）。先把底色铺白再 `fillRect`。
4. **Base UI 的生产错误只有编号**（`Base UI error #31`）——映射表是构建期生成的，查不到；要么去崩溃 chunk 的 throw 处看上下文（#31 = `Menu.GroupLabel` 没有包在 `Menu.Group` 里），要么本地 dev 复现读完整信息。
5. **PowerShell 的 `Get-Content | Set-Content` 往返会把 UTF-8 中文打成乱码**，连正则都能弄坏。改脚本用 `[IO.File]::ReadAllText/WriteAllText(..., UTF8)` 或编辑工具。
6. **在受限沙箱里 spawn Chromium 会 EPERM**（Playwright 默认 `--remote-debugging-pipe` 走管道 stdio），需要完整权限或到沙箱外跑。
7. **`Invoke-WebRequest` 在 Windows PowerShell 5 没有 `-SkipHttpErrorCheck`**，401/403 要用 try/catch 读 `$_.Exception.Response`。
8. **Tailwind v4 preflight 不再给 button `cursor: pointer`**，`base.css` 里已经全局补回；新组件不用再手写。
9. 两个 X 叠在一起看起来像「展开」图标——先放大再下结论。
10. `.env` 是 gitignore 的，但**别把会话 cookie、验证码、主机地址写进仓内任何文件**（public repo 规则），skill/文档只引用用户目录的 `vertex-dev-infra`。
11. **`Start-Process -ArgumentList` 不给字符串加引号**：`bash -c 'set -a; . ./.env; …'` 会被截成 `bash -c set`，进程退出码 0、没输出、什么都没发生。传脚本路径，或自己加转义引号。
12. **agent 会话的 PATH 可能比用户终端旧**：`go` 不在 PATH ≠ 本机没装 Go。先查 `C:\Program Files\Go\bin`、注册表机器级 PATH 再下结论。

## 脚本

- `scripts/open-local.cjs`（拓扑 A）：prod 登录 + 会话挂到 localhost + 打开浏览器；`--state` 导出 storageState，`--headless` 无头。从仓库根目录运行（依赖仓内 `node_modules/playwright`）。
- `scripts/local-backend.sh`（拓扑 B）：compose postgres → env → migrate → `go run ./cmd/server`，无 `make` 时的 `make setup && make api-dev` 等价。用 Git Bash 跑。
