@AGENTS.md

# 定制开发必读清单

本文件是随仓库走的项目记忆，对每个打开本仓库的 CodeBuddy 会话生效。上游仓库规则在 `AGENTS.md`（已在上方导入），这里只补充本 fork 定制开发的通用上下文：去哪读文件、跑哪些命令、有哪些已知坑，省掉每次开工前的全仓摸索。

只写跨任务都成立的约定。单个任务的分支名、产物路径、范围提示写在对应 Issue 里，不进本文件。路径或命令变了，在同一次改动里顺手更新这里。

分支命名、提交前缀、远程路径等交付规范不在这里重复，以 Multica 项目规范和 `docs/branch-naming.md` 为准。

Multica 任务工作树里，平台会把自己的运行时 brief 用一对 `MULTICA-RUNTIME` HTML 注释标记包裹后追加在本文件内容之后。标记块内由平台管理，不要编辑；暂存本文件前先确认 diff 里没有标记块。

## 仓库与工作树

- 主克隆：`E:/code/ps-harness-platform`（依赖已安装）。
- 建工作树：`git -C E:/code/ps-harness-platform worktree add -b xuhaibo/fea_<编号> <任务工作目录>/worktree`
- 所有命令在工作树根目录执行；新工作树先装依赖（见「常用命令」）。
- 推送前先跑 `git log --oneline origin/main..HEAD`，确认列表里只有本任务的提交。任务分支从本地 `main` 的快照起步，可能带着尚未进入 `origin/main` 的提交；遇到这种情况，在基于 `origin/main` 的临时工作树里 cherry-pick 本任务提交后再推送，不要直接推送 `HEAD`。

## 关键文件清单

按用途直接读，不用全仓搜索。定制逻辑只放在 `packages/custom-*` 与 `server/internal/custom/<name>/`；上游文件只做薄适配，并在 `CUSTOMIZATIONS.md` 登记。

| 用途 | 路径 |
| --- | --- |
| 定制包一览与改动登记 | `CUSTOMIZATIONS.md`（每个定制包一节，列出全部上游接缝） |
| 需求模块（前端） | `packages/custom-requirements/`：纯模型 `model.ts`（单测 `model.test.ts`）、页面组件（`coverage-panel.tsx` 等），包内自带 `package.json` / `tsconfig.json` / `vitest.config.ts` / `eslint.config.mjs` |
| 需求管理（后端播种与回填） | `server/internal/custom/requirementmgmt/`、`server/cmd/backfill_requirement_mgmt/` |
| 看板定制包 | `packages/custom-overview/` |
| 阶段耗时采集（后端） | `server/internal/custom/taskphase/` |
| 页面薄挂载 | `apps/web/app/[workspaceSlug]/(dashboard)/requirements/new/page.tsx` |
| 样式与 Tailwind | `apps/web/app/globals.css`（`@source` 登记在这里）、`apps/web/app/custom.css`、`apps/web/postcss.config.mjs` |
| UI 组件库 | `packages/ui/components/ui/`（`badge` / `button` / `card` / `progress` / `textarea` 等） |
| core API | `packages/core/issues/{mutations,queries}.ts`、`packages/core/docs/mutations.ts`、`packages/core/types/{api,activity}.ts` |
| ESLint 规则 | `packages/eslint-config/{base,control-shape,full-page-navigation,reduced-motion}.js` |
| 分支命名 | `docs/branch-naming.md`、`scripts/check-branch-name.mjs` |
| 项目约定 skill | `.codebuddy/skills/{repo-conventions,tdd,deliverable-archive}/SKILL.md`：由 Multica 注入到任务工作树，主克隆里没有 |

## 常用命令

在工作树根目录执行。

- 安装依赖：`pnpm install --frozen-lockfile --prefer-offline`
- 模块测试 / 类型检查 / Lint：`pnpm --filter @multica/custom-requirements test`、`typecheck`、`lint`
- Web 类型检查 / Lint：`pnpm --filter @multica/web typecheck`、`lint`
- UI 约束检查：`node scripts/check-ui-radius-tokens.mjs`、`node scripts/check-ui-transition-properties.mjs`、`node scripts/check-ui-focus-outlines.mjs`
- 分支名预检：`node scripts/check-branch-name.mjs <分支名>`
- 交付前全套：模块三件套 + Web 两件套 + UI 约束检查。大输出用 `| tail -N` 截取，不要把全量结果灌进上下文
- **测试只跑受影响的**：验收前先 `git diff --name-only main...HEAD`（未提交改动再看 `git diff --name-only`、`git diff --cached --name-only`）。改动落在哪个包/目录才动哪个包——没改的包一律不碰，绝不跨包跑全量（只改定制包时绝不跑 `@multica/views`、`@multica/web` 的 test）。
  - 测试：默认只跑受影响的用例——改动与测试文件同名对应时点名跑 `pnpm --filter <pkg> exec vitest run path/to/foo.test.ts`，否则用 `pnpm --filter <pkg> exec vitest related <改动文件>` 让 vitest 按依赖图选出相关测试；只有改动广泛、确实无法定位受影响测试时，才跑该包整包 `test`。
  - 类型检查 / Lint：改了哪个包才跑哪个包的 `typecheck` / `lint`（这两项本就按包执行，不跨包）。
  - 单条命令 `timeout` 用 120000ms，不要设 `1800000`。

## 已知坑

- **Tailwind 不扫描 `apps/web` 以外的包**：`globals.css` 用 `@source` 逐个登记要扫描的包，不在名单里的包（例如新建的 `packages/custom-*`）用到的工具类不会生成，样式不生效。在 `apps/web/app/globals.css` 加一行 `@source "../../../packages/<包名>/**/*.{ts,tsx}"`；加包前先看名单里是否已有。
- **`next-env.d.ts`**：被 `.gitignore` 忽略，新工作树里没有这个文件，Web typecheck 会失败。从主克隆的 `apps/web/next-env.d.ts` 复制一份即可。
- **创建 MR**：`glab` 不可用，GitLab API token 也走不通（401/404）。用 push options 创建：`git push -o merge_request.create -o merge_request.target=main -o "merge_request.title=..." -o merge_request.remove_source_branch origin <分支>`。若提示 `Everything up-to-date`，先 `git push origin --delete <分支>`，再带 options 重推。
- **全仓检查的输出**：`pnpm typecheck`、`pnpm lint` 这类全仓命令单次输出可达约 700KB，务必用 `| tail -N` 截取。
- **Multica 工作树跨盘导致 `pnpm install` 反复超时**：平台把工作树建在 `C:\Users\DELL\multica_workspaces_desktop-*`，pnpm store 在 `E:\.pnpm-store`，跨盘无法硬链接，首次全量安装要复制约 2000 个包，必然撞满 120s 命令超时。特征是进度停在 `Progress: resolved N` 后 `Exit 1` 且 stdout/stderr 为空——这是超时而非安装失败，**不要原样重试**。处理：一次 `pnpm install --frozen-lockfile --prefer-offline --filter @multica/views... --filter @multica/custom-requirements...`；仍超时就先检查 `node_modules/.bin/vitest` 是否存在，存在即直接跑受影响测试，不存在则如实报告环境限制。根治需让工作树与 store 同盘（store 迁到 C 盘或改 daemon 工作树根目录），属全局配置变更，先确认再做。
- **Multica run 结束前必须提交改动，否则下一次 run 会重建 worktree 重装依赖**：run 结束后 daemon 会 `git worktree remove`；只要有未提交改动就会报 `Directory not empty` 失败并注销 worktree 注册，下一次 run 即使带 `reuse_workdir=true` 也会因 session store 不可达而新建 worktree，新目录没有 `node_modules` 又要重装（叠加上面的跨盘超时，再耗一轮）。所以改动完成、证据齐备后先 `git add` + `git commit`（提交信息带工单号前缀），再发交付评论；不要把未提交改动留到 run 结束。
- **不做国际化**：定制功能的界面文案直接用中文常量，不新增 i18n 命名空间，也不新增多语言文件。
