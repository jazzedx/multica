# Customization integration seams (CUST-*)

This repository is a downstream fork of Multica. Product customizations live in
dedicated packages (currently `packages/custom-overview`) so upstream merges
stay cheap. The `Customization Boundary` section of `AGENTS.md` is the rule:
customization code belongs in `packages/custom-*/`, and upstream files may hold
only thin adapters. Everything else a customization needs from upstream code is
a small, enumerated "seam" edit listed here. When merging upstream, re-apply any
seam the merge dropped; when adding a customization, add its seams to this
list.

## packages/custom-overview (CUST-3, workspace overview boards)

Owns `packages/custom-overview/overview` (React overview page + models),
`packages/custom-overview/queries.ts` (TanStack Query options with their own
key objects, shaped to sit under upstream `["issues", wsId]` /
`["workspaces", wsId, "squads"]` invalidation prefixes), and
`packages/custom-overview/server/boards` (snapshot builder for the standalone
`/boards/*` HTML artifacts). Consumed only by `apps/web`.

The boards support two scopes selected in the overview UI: `workspace` uses the
current workspace UUID passed as `?ws=`, and `global` enumerates
`GET /api/workspaces` and merges every accessible workspace. The Next route
forwards the browser's `multica_auth` cookie when present; CLI/env tokens
remain a fallback for bare-metal runs. Cookie-authenticated snapshots are never
cached.

Seams in upstream files:

| File | Change |
| --- | --- |
| `packages/core/paths/route-icons.ts` | `overview` entry in `RouteIconName`, `NavLabelKey`, `WorkspacePageKey`, `WORKSPACE_PAGES` |
| `packages/core/paths/paths.ts` | `overview()` path builder in `workspaceScoped` |
| `packages/views/layout/route-icon-components.tsx` | `LayoutDashboard` icon mapping |
| `packages/views/locales/*.ts` (all 8 locales) | import + register the `overview` namespace from `locales/<locale>/overview.json` |
| `packages/views/i18n/resources-types.ts` | declare the `overview` namespace in the global `Resources` interface |
| `packages/views/locales/*/layout.json` | `nav.overview` label (read via `WORKSPACE_PAGES` `navKey` by nav rendering and the search palette) |
| `packages/views/locales/*/overview.json` | overview/board copy (owned content, upstream-independent files) |
| `packages/views/search/use-root-model.ts` | `overview` entry in `PAGE_KEYWORDS` + Web-only filter in the palette's nav pages |
| `packages/views/layout/panels/team-panel.tsx` | Overview link in the Squads & members section (Web shell only) |
| `packages/views/layout/panels/boards-panel.tsx` | Boards rail-space panel (stays in views: it uses views' `panel-nav` primitives and must not create a views ↔ custom-overview dependency cycle) |
| `packages/views/search/search-command.test.tsx` | desktop-filter regression test for the Overview page |
| `packages/views/package.json` | exports `./layout/page-header` and `./issues/utils/status-label` consumed by `@multica/custom-overview` |
| `apps/web/package.json` | `@multica/custom-overview` dependency |
| `apps/web/next.config.ts` | `@multica/custom-overview` in `transpilePackages` |
| `apps/web/app/[workspaceSlug]/(dashboard)/overview/page.tsx` | one-line route re-export |
| `apps/web/app/boards/[board]/route.ts` | thin Next route adapter over `@multica/custom-overview/server/boards/*` |
| `apps/web/public/boards/*.html` | standalone board artifacts served by the route above |

### Token usage board (MULT-3)

`packages/custom-overview/overview/usage-board.tsx` adds a fourth deep-linkable
view, `?board=usage`, to the overview page. It drills down
workspace → project → task → role (the executing agent) and uses only existing
authenticated APIs: `/api/dashboard/usage/daily`, `/api/dashboard/usage/by-agent`,
`/api/dashboard/agent-runtime`, `/api/issues/:id/usage` and
`/api/issues/:id/task-runs`. No backend change and no new seam are required;
the board is workspace-scoped, so the workspace/global scope switcher is hidden
while it is active. Aggregation helpers live in `overview/usage-model.ts` with
unit tests; the `overview` i18n namespace gained the `usage_*` keys in all eight
supported locales.

#### Per-task time consumption (MULT-15)

The task drill-down of `?board=usage` now shows Token and time side by side:
totals, per-run detail, a daily trend and a per-agent split. Time is derived
from `started_at` / `completed_at` on the same
`/api/issues/:id/task-runs` rows MULT-3 already reads — no new collection chain
and no backend change. Helpers live in `overview/time-model.ts` with unit
tests. Only terminal runs (completed/failed/cancelled) with both timestamps
contribute, matching the server's `ListDashboardAgentRunTime` /
`ListDashboardRunTimeDaily` SQL: duration is `completed_at - started_at`
truncated to whole seconds. Runs without a finite duration are labelled
"未上报" (terminal, missing timestamps) or "进行中" (non-terminal) instead of
being counted as zero; the UI states the source next to each time panel. The
`usage_time_*` copy was added to all eight supported locales.

Rules of thumb:

- New customization UI, models, queries, and server helpers go in the
  customization package, never inside `packages/core` or `packages/views`.
- Seams stay additive and minimal (one to a few lines), ideally in registry
  shapes (`WORKSPACE_PAGES`, export maps, i18n namespace registration) so an
  upstream change nearby merges cleanly.
- Do not import `@multica/custom-overview` from `packages/views` or
  `packages/core`; the dependency direction is
  `custom-overview -> core + ui + views -> core + ui`.
