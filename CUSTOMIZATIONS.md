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

## server/internal/custom/taskphase (CUST-4, per-phase run measurement)

Owns the daemon's activity meter and the server's phase store. `meter.go`
partitions a run's wall time across real activity phases (prepare / waiting /
reasoning / tool / finalize) and attributes token deltas to whichever phase was
open when the backend's cumulative counters advanced, so per-phase tokens sum
back to the run total. `store.go` writes and reads the `task_phase_timing` /
`task_phase_usage` rows.

Nothing here is derived from server timestamps, and a run that reported nothing
stores nothing — which is what lets the read side answer "not reported" instead
of fabricating an empty breakdown. Historical runs are not backfilled.

This is the first Go-side customization package. It exists because
`packages/custom-*/` is a pnpm/TypeScript workspace that Go code cannot live in,
so `server/` had no customization landing spot at all before this.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/daemon/daemon.go` | 1 import + 6 single-line calls: `taskphase.WithNewMeter` + `defer d.reportTaskPhases` in `handleTask`, `Observe` in `runTask`'s `OnUsage`, `Enter` at turn completion and at runtime start, `observeTaskPhaseMessage` in `executeAndDrain`'s drain loop | **High.** All six are inside function bodies, and `executeAndDrain`'s message loop and `runTask`'s `OnUsage` are upstream's most active code. Upstream has no extension point at either place, so these cannot be moved out; re-apply them by hand after any merge that touches those functions. |
| `server/internal/daemon/task_phase_meter.go` | thin adapter only: meter constructor/context wrappers, the recorder-sample → `taskphase.MarkSample` conversion, and type aliases for the wire shapes | Low. Own file, no upstream counterpart. |
| `server/internal/daemon/task_phase_timing.go` | `samples` field + `Samples()` on the upstream `taskPhaseRecorder`, so the marks it already logs can be reported without a second measurement path | Medium. The recorder is upstream and its log behaviour is unchanged. |
| `server/internal/daemon/client.go` | `ReportTaskPhases` POST to `/api/daemon/tasks/:id/phases`; skips the request entirely for a run that measured nothing | Low. New method beside `ReportTaskUsage`. |
| `server/internal/handler/daemon.go` | `ReportTaskPhases` handler delegating to `taskphase.Store.Write`, `hydrateTaskPhases` delegating to `taskphase.Store.Load`, `taskPhaseRuntimeProvider` | Low. New functions; the one in-body call is a single line in `ListTasksByIssue`. |
| `server/internal/handler/agent.go` | `PhaseTimings` / `PhaseMarks` / `PhaseUsage` fields on `AgentTaskResponse` plus two type aliases over the custom package's shapes | Low. Additive fields, `omitempty` so a run with no rows omits them entirely. |
| `server/cmd/server/router.go` | one route line: `POST /tasks/{taskId}/phases` | Low. Registry shape. |
| `server/cmd/migrate/main.go` | four `concurrentIndexCleanups` entries for the phase indexes | Low. Required by the migration rule. |
| `server/pkg/db/queries/task_phase_timing.sql` + `generated/` | upsert/list queries for both tables | Low. sqlc-generated; regenerate with `make sqlc`. |
| `server/pkg/db/queries/issue.sql`, `workspace_delete.sql` + `generated/` | phase-row sweeps for issue deletion and workspace teardown (no FKs, per repo rule) | Low. Additive CTEs. |
| `server/migrations/783`–`787` | `task_phase_timing` / `task_phase_usage` tables and their concurrent indexes | Numbering only. Renumbered from 782–786 after merging upstream `main`, which took 782 for `doc_position`; originally renumbered from 757–761 because the deployed database already carries upstream 757–763. Renumber again against the latest `origin/main` before any future merge, per the migration rule. |
| `packages/core/types/agent.ts`, `types/index.ts` | `TaskPhaseTiming` / `TaskPhaseUsage` response types | Low. Additive. |
| `packages/views/locales/*/overview.json` (all 8 locales) | `usage_phase_*` copy | Low. Owned content. |
| `packages/custom-overview/overview/phase-model.ts` + `usage-board.tsx` | the board's phase breakdown, built from daemon measurements only | Own package. |

Known limitation, stated plainly: the six `daemon.go` hooks do not satisfy
`AGENTS.md`'s rule that a customization must not require resolving a conflict
inside an upstream function. They are inside function bodies because the
upstream drain loop and `OnUsage` callback expose no extension point, and
measurement has to attach to exactly those two places. The rule's remedy — move
it back into the custom package — is already applied to everything that could be
moved; what remains is six single-line registrations that must be re-applied by
hand after a merge touching those functions. Verify all six after every upstream
merge.

## server/internal/custom/requirementmgmt + packages/custom-requirements (CUST-5, requirement management)

Requirement management is a workspace-level default: every workspace gets the
`类型` / `来源` / `目标版本` property definitions, the `需求` and `来源:*` labels,
the `需求池` / `PRD` / `调研` doc folders with their two templates, and the
`需求池` saved view that lists unplanned requirements by priority.

`server/internal/custom/requirementmgmt` owns the seeding (`Ensure`) and the
backfill (`Backfill`). Seeding is idempotent and never overwrites a definition,
label, folder, doc or view whose name the workspace already has, so a member's
later edit survives a re-run and an existing workspace can be backfilled in
place. `server/cmd/backfill_requirement_mgmt` is a new command (own file, no
upstream counterpart) that seeds every workspace that already exists.

`packages/custom-requirements` owns the requirement start page (research brief →
requirement issue → workbench) and the coverage panel that shows sub-issue
progress, which PRD acceptance criteria a sub-issue covers, and what is split at
the wrong level. The model is pure and unit-tested; the components only
orchestrate existing core queries and mutations.

The start page replaced the one-pass wizard MULT-25 shipped: `requirements/new`
and `requirements/pipeline` render it and `wizard.tsx` is gone. It creates the
research brief and the requirement issue, files the issue under a project bound
to the nine-station workflow with that workflow's first column as its status
(`stationTarget`), and opens `/requirements/collab/<issueId>`. It describes no
flow of its own: the front-end pipeline state machine (8 stages, 5 gates,
dispatch / gate / return comments) and its detail page are gone, and the
workflow's own columns and handoff instructions are the flow. The retired state
machine's markers (`pipeline:dispatch`, `pipeline:return`, its stage and gate
ids) are no longer parsed and no migration was written; the workbench keeps
reading the `collab:*` and `pipeline:gate|artifact` records it writes itself.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workspace.go` | one guarded call to `h.seedRequirementDefaults(...)` after the issue-status seed, inside `CreateWorkspace`'s transaction | **Medium.** Inside an upstream function body: a merge that rewrites `CreateWorkspace` can drop it. Re-apply by hand and keep it after the status seed. |
| `server/internal/handler/requirement_seed.go` | thin adapter only: the `requirementmgmt.Ensure` call plus its log line and error response | Low. Own file, no upstream counterpart. |
| `packages/views/locales/*/requirements.json` (all 9 locales) | the `requirements` namespace copy | Low. Owned content. |
| `packages/views/locales/*.ts` (all 9 locales) | import + register the `requirements` namespace | Low. Registry shape. |
| `packages/views/i18n/resources-types.ts` | declare the `requirements` namespace in the global `Resources` interface | Low. Registry shape. |
| `apps/web/package.json` | `@multica/custom-requirements` dependency | Low. |
| `apps/web/next.config.ts` | `@multica/custom-requirements` in `transpilePackages` | Low. |
| `apps/web/app/globals.css` | one `@source` line for `packages/custom-requirements` | Low. Without it the pipeline page's Tailwind classes are never generated (verified: `from-sky-500`, `border-primary/25`, `bg-gradient-to-r` and 7 more appear only here). Re-apply after a merge that rewrites the `@source` block. |
| `apps/web/app/[workspaceSlug]/(dashboard)/requirements/new/page.tsx` | one-line route re-export of the start page | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/requirements/pipeline/page.tsx` | one-line route re-export of the start page | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/requirements/collab/[issueId]/page.tsx` | thin client route rendering `RequirementWorkbench` | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/issues/[id]/page.tsx` | render `RequirementCoveragePanel` above `IssueDetailRoute` | Low. The panel renders nothing for an issue that is not a requirement. |

Rules of thumb, unchanged: customization logic stays in the custom packages;
these seams stay additive. The requirement vocabulary (`需求`, `来源:*`,
`需求池`, the property names) is defined once in `requirementmgmt` and mirrored
in `packages/custom-requirements/model.ts`, and the nine-station workflow's
name is defined once in `stationflow` and mirrored there as
`STATION_WORKFLOW_NAME` — change both sides together. The unified workflow's
name is defined once in `unifiedpipeline` as `WorkflowName`; the unified stage
model must mirror it as `UNIFIED_WORKFLOW_NAME` — change both sides together.

### Project-bound pipeline launch (MULT-41)

`packages/custom-requirements/project-entry` owns the launch entry: it creates
the project's root requirement issue (with `project_id`, so the collab
workbench resolves that project's workflow) and opens the workbench. A project
has one root — the issue description carries
`<!-- requirement:pipeline:root project=<id> -->` and a click re-reads the
project's root issues before creating, so a second click opens the existing
root instead of starting a second pipeline.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/projects/components/project-detail.tsx` | optional `headerAction` slot rendered beside the sidebar toggle in both project headers | Low. Additive prop; without it the page renders exactly as before. |
| `apps/web/app/[workspaceSlug]/(dashboard)/projects/[id]/page.tsx` | one import + pass `headerAction={<RequirementPipelineLaunchEntry projectId={id} />}` | Low. Thin route adapter; the entry only exists on this page. |

The entry deliberately does not touch `packages/views` internals beyond the
slot: the launch logic, idempotency marker and copy live in the custom package,
and the workbench address comes from `requirementWorkbench` in
`packages/core/paths`.

### Workspace-level workbench entry

A second entry in the same package gives the nine-station workbench a stable
workspace-level URL: `/{workspace}/workbench`, with no issue id in the path.
`NineStationWorkbenchEntry` resolves the seeded station workflow (the one with
`station_1`), the active project bound to it, and that project's root
requirement, then renders the same `RequirementWorkbench` the collab route
uses. It only navigates: a workspace that was never seeded, or a project with
no root yet, sees an explicit message and a "创建根需求项" button rather than a
silent implicit create. The pure resolution rules live in `workbench-model.ts`
so they are testable without a DOM or query client.

This entry shares the project page's launch semantics: both file a root issue
at the project's workflow first column (`initialWorkflowStatus` in `model.ts`),
never at a hardcoded `backlog` the station workflow has no column for. The two
entries differ only in depth: the launch button is project-scoped, the sidebar
link is workspace-scoped.

Seams in upstream files (thin adapters, each re-apply after an upstream merge):

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/paths/paths.ts` | one `workbench()` builder beside `requirements`/`devPipeline` | Low. Own builder, no upstream counterpart. |
| `packages/core/paths/route-icons.ts` | `workbench` in `NavLabelKey`, `WorkspacePageKey` and `WORKSPACE_PAGES` | Low. Type-level registration; omission fails typecheck. |
| `packages/core/paths/spaces.ts` | `workbench: "work"` | Low. |
| `packages/views/search/use-root-model.ts` | one keyword row for `workbench` | Low. `Record<WorkspacePageKey, …>` forces it. |
| `packages/views/layout/panels/work-panel.tsx` | one `PanelLink` in the Work list | Low. |
| `packages/views/locales/*/layout.json` | `nav.workbench` in all 9 locales | Low. |


## server/internal/custom/stationflow (CUST-7, nine-station pipeline)

`agent-pipeline/` is a CodeBuddy team pack: nine stations, nine gates, run from
inside the IDE with `hooks/gate.py` keeping the gate records in
`gates/G{n}.json`. This package is the same pipeline expressed as platform data,
so the requirement workbench draws it and the platform — not a hook script — is
what stops an issue at a gate.

Seeding creates, per workspace:

- 19 status columns: `station_1`…`station_9` (`started`, blue) each followed by
  `gate_1`…`gate_9` (`started`, grey), plus `released` (`done`, green). None of
  them is a built-in status, so the workbench keeps every column on the main
  chain.
- 9 agents (`Researcher`, `ProductAnalyst`, `PRDWriter`, `Designer`, `Architect`,
  `Splitter`, `Developer`, `Tester`, `Releaser`) whose `instructions` are the
  condensed form of `agent-pipeline/agents/*.md`: what the station produces, what
  it must leave to a person, and that it must never advance a gate itself.
- One workflow, `人机协作研发流水线`, whose `steps` alternate agent column and
  member column and end with `released`. The trailing column is not decoration:
  `gateIndexesOf` in `packages/custom-requirements/collab/workflow.ts` reads a
  member-handled column as a gate only when an agent handles the column after it,
  so without a column past gate 9 the last gate would render as a station.
- One project, `人机协作研发流水线`, bound to that workflow. `project.workflow_id`
  is how an issue finds its flow; an issue outside the project falls back to the
  workspace's requirement flow.

Seeding is idempotent and additive, in the same style as CUST-5: a status, agent,
workflow or project whose key or name already exists is left exactly as it is, so
a member's later edit survives a re-run. It takes the status-catalog lock first,
so a concurrent create and backfill cannot both seed one workspace.
`server/cmd/backfill_station_flow` seeds every workspace that already exists, in
one transaction per workspace.

Seeding itself is not in this package any more. `stationSeeds` is turned into a
`pipeline.Declaration` — the columns in flow order, the executor of each column
(an agent, a squad or a person), its instruction and its optional next and back
columns — and `server/internal/custom/pipeline/` validates the declaration and
writes it. The rules above (status-catalog lock first, key-or-name idempotency,
archived agents reused, a same-named workflow returned untouched, a same-titled
project kept) live there, and the nine-station rows they write are unchanged.
A second pipeline is a second declaration, not a second copy of the seeding
code. `pipeline` is a custom package that imports only `server/pkg/...`, so the
dependency graph stays acyclic; `stationflow` imports it, never the reverse.

The station order, the gate each station hands to, and the human-confirmation
rule come from `agent-pipeline/agents/pipeline-lead.md`; the seeded instructions
are a summary of the pack's agent definitions, not a replacement for them. Change
the two together.

The workbench reads this workflow: it resolves an issue's flow through its
project's binding and falls back to `WorkflowName` (`STATION_WORKFLOW_NAME` in
`packages/custom-requirements/model.ts`), so a seeded project's nine stations
render and an issue outside the project still finds the pipeline. The page
creates no workflow of its own; a workspace without this workflow is told so.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workspace.go` | one guarded call to `h.seedStationPipeline(...)` right after `seedRequirementDefaults`, inside `CreateWorkspace`'s transaction | **Medium.** Inside an upstream function body: a merge that rewrites `CreateWorkspace` can drop it. Re-apply by hand, after the requirement seed and after the status seed both packages depend on. |
| `server/internal/handler/station_seed.go` | thin adapter only: the `stationflow.Ensure` call plus its log line and error response | Low. Own file, no upstream counterpart. |

The seams are unchanged by the data-driven seeding: `station_seed.go` still
calls `stationflow.Ensure` with the same signature, and `workspace.go` still
makes the same one call.


## server/internal/custom/devpipeline (CUST-8, five-stage AI R&D pipeline)

A second pipeline in the same workspace as CUST-7: five R&D stages separated by
human gates — 确认基线 → AI 设计开发 → 独立验证与候选 → 人类业务验收 → 发布与反馈.
Where the nine-station pipeline hands a column to one agent, this one hands the
build, verification and candidate columns to squads, which is why it is a
separate declaration rather than more `stationSeeds` rows.

Seeding creates, per workspace:

- 9 status columns, all prefixed `dev_` so they never collide with the nine-station
  keys: `dev_baseline` (entry station, handed to a person) → `dev_build` (squad) →
  `dev_gate_design` (gate) → `dev_verify` (squad) → `dev_gate_evidence` (gate) →
  `dev_candidate` (squad) → `dev_acceptance` (gate) → `dev_release` (agent) →
  `dev_released` (`done`).
- 2 squads — `研发交付小队` (`研发编排 Leader` leading `研发架构 Architect` and
  `研发实现 Developer`) and `质量保障小队` (`质量审查 Reviewer` leading `质量验证 QA`)
  — plus a sixth agent, `发布 Agent`, for the release and terminal columns.
- One workflow, `AI 研发流水线`, and one project of the same title bound to it.

Three gates carry a `BackStatusKey` so a rejection returns work to the stage that
can fix it: `dev_gate_design` → `dev_build`, `dev_gate_evidence` → `dev_verify`,
`dev_acceptance` → `dev_build`. No column pins a `NextStatusKey`, so an issue
advances by board order.

A person-handled column is a gate only between two AI stages: the workbench
(`gateIndexesOf` in `packages/custom-requirements/collab/workflow.ts`) reads it
as one when an agent or squad handles the column after it and a column before it
already has a handler. `dev_baseline` is the first column, so no AI stage
precedes it — it is the pipeline's entry station, where a person freezes the
baseline before any agent runs, and the workbench draws it as a station rather
than a gate. `pipeline.Validate` states that rule: apart from the first column,
a person column with no agent or squad column before it is rejected, as is one
an agent or squad does not follow.

The agent instructions carry the hard constraints as shared constants rather
than per-agent prose — never advance a gate, a 3-round rework cap past which
automatic rework stops and escalates, red lines escalate but never auto-downgrade,
evidence must come from real run records and artifacts, Reviewer may not change
the acceptance expectations, QA re-verifies the same commit, the candidate build
is based on the final merge SHA, and release stays inside the G5 authorization
and promotes the same artifact. Tests assert on that text, so a copy change
cannot quietly drop a rule.

**Names must stay distinct from CUST-7.** Seeding reuses an existing status,
agent, squad, workflow or project by key or name, so a collision would hand this
pipeline's issues to the nine-station executor, whose instructions are a
different contract. That is why the keys are `dev_*`, the terminal column is
`研发已发布` rather than `已发布`, and the agents are prefixed 研发/质量/发布.
`TestTheTwoPipelinesDoNotShareRows` seeds both pipelines into one in-memory store
and fails if either workflow picks up the other's columns or executors.

Seeding goes through `server/internal/custom/pipeline/`, which owns validation
and the writes; this package is the declaration and nothing else.
`server/cmd/backfill_dev_pipeline` seeds every workspace that already exists, in
one transaction per workspace. Seeding reuses a status the workspace already has
under the column's key or name, so a workspace whose catalog cannot give every
column an active status — an archived row still owns the key or the name — is
refused with an error naming the workspace, the column and the key, and the pass
writes nothing at all.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workspace.go` | one guarded call to `h.seedDevPipeline(...)` right after the nine-station seed, inside `CreateWorkspace`'s transaction | **Medium.** Inside an upstream function body: a merge that rewrites `CreateWorkspace` can drop it. Re-apply by hand, after the station seed (both pipelines take the same status-catalog lock, and each declares its own keys). |
| `server/internal/handler/dev_pipeline_seed.go` | thin adapter only: the `devpipeline.Ensure` call plus its log line and error response | Low. Own file, no upstream counterpart. |
| `server/internal/handler/dev_pipeline_seed_test.go` | DB-level tests: one creates a workspace through the real `CreateWorkspace` handler and reads back the five-stage workflow, its handlers, the three fallback routes, the `dev_*` columns, the roster and the project binding, plus the nine-station pipeline in the same workspace; the other drives `UpdateIssue` in that workspace and checks that an AI stage column queues a run for its squad's leader, a gate column queues nothing, and the stage's run cannot move the issue past the gate | Low. Test file only, no upstream counterpart. It needs `DATABASE_URL`; without one the package's `TestMain` exits before any test runs. |

## packages/custom-devpipeline (CUST-9, R&D pipeline cockpit)

The cockpit page for the pipeline CUST-8 seeds: five stages with what is
running in each, the task queue by recent activity, the metrics bar, and the
gate approval that hands a task to the next column. It reads the seeded
workflow by name, the status catalog and the project's issues; only the
9 columns -> 5 stages grouping is a constant here, so a renamed column, a
recoloured status or a gate handed to somebody else shows up without a code
change. A workspace without the seeded workflow gets an explanatory empty
state instead of an error.

Its own query key sits under the upstream `["issues", wsId]` prefix, so the
websocket handlers that invalidate issue caches refresh the cockpit too.

Seams in upstream files:

| File | Change |
| --- | --- |
| `apps/web/package.json` | `@multica/custom-devpipeline` dependency |
| `apps/web/next.config.ts` | `@multica/custom-devpipeline` in `transpilePackages` |
| `apps/web/app/globals.css` | one `@source` line for `packages/custom-devpipeline`; without it the cockpit's Tailwind classes are never generated |
| `apps/web/app/[workspaceSlug]/(dashboard)/dev-pipeline/page.tsx` | one-line route re-export of the cockpit page |
| `packages/core/paths/paths.ts` | `devPipeline()` path builder in `workspaceScoped` |
| `packages/core/paths/route-icons.ts` | `dev_pipeline` in `NavLabelKey`, `devPipeline` in `WorkspacePageKey` and `WORKSPACE_PAGES` (reuses the existing `Workflow` icon name) |
| `packages/core/paths/spaces.ts` | `"dev-pipeline": "work"` in `SPACE_BY_SEGMENT` |
| `packages/views/layout/panels/work-panel.tsx` | one `PanelLink` to the cockpit beside the requirement pipeline entry |
| `packages/views/search/use-root-model.ts` | `devPipeline` entry in `PAGE_KEYWORDS`, which is a total `Record` over `WorkspacePageKey` |
| `packages/views/locales/*/layout.json` (all 9 locales) | `nav.dev_pipeline` label |

## packages/custom-devpipeline 证据面板 + PR head SHA (CUST-10, candidate evidence panel)

The cockpit's right column gains the candidate and its evidence chain for the
selected task: the code version, the build record, the environment, the five
evidence items and the needs → requirements → 用例 → MR → 制品 trace.

The candidate is not an entity. It is a read over records the platform already
holds — the issue's column, its linked pull requests, its runs, its environments
and its comment attachments — recomputed whenever those change. Nothing is
stored, so a pull request that gains a commit invalidates the previous candidate
by construction: the panel re-derives the version lock from current data instead
of being told that something went stale.

Two of the five evidence items are explicit about what the platform cannot see:

- **代码版本锁定** locks only when the build run started after the pull
  request's last recorded update, and only while exactly one open pull request
  is linked. The platform records no commit per build, so a run that began
  before the pull request moved — even one that finished after it — may have
  read the old head and is left unlocked; equal timestamps are read
  conservatively as unlocked too, because the server truncates to seconds. The
  price is calling a possibly still-valid candidate stale; the price of the
  other direction is claiming a version the build never read.
- **needs / 用例** have no entity, and no column is recorded against a comment
  attachment. The needs ring reads the human-uploaded comment files uploaded
  before the issue's earliest run — the baseline window the seeded
  `dev_baseline` gate defines — and the panel says so. The 用例 ring states
  that the platform cannot tell those files apart rather than repeating them as
  cases. While the issue's runs cannot be read there is no baseline window at
  all, and neither ring claims one. `requirements` are child issues and an MR
  is a linked pull request, both real records.

The panel reads only upstream queries and defines no key of its own, so the
websocket handlers that already invalidate issue, task and pull-request caches
refresh the evidence with no realtime import.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/github.go` | `HeadSHA string \`json:"head_sha,omitempty"\`` on `GitHubPullRequestResponse`, filled from `p.HeadSha` in `issuePullRequestRowToResponse` | **Low.** Additive with `omitempty`, so old clients are unaffected. A merge that rewrites the response struct or the row mapper can drop both lines — re-add them together. |
| `server/internal/handler/vcs_webhook.go` | `HeadSHA: p.HeadSha` in `vcsPullRequestRowToResponse`, so Forgejo / Gitea / GitLab pull requests on the same issue list carry it too | Low. Additive. |
| `server/internal/handler/github_test.go` | `TestIssuePullRequestResponseCarriesHeadSHA` — pure mapper test, no database | Low. Test only. |
| `packages/core/types/github.ts` | optional `head_sha?: string` on `GitHubPullRequest` | Low. Optional field. |
| `packages/core/api/schemas.ts` | `head_sha: z.string().optional().catch(undefined)` on `GitHubPullRequestSchema` | Low. `catch(undefined)` is required: without it a malformed value throws the whole PR list away through `parseWithFallback`, hiding every PR on the issue. |
| `packages/core/api/schemas.test.ts` | `GitHubPullRequestSchema head_sha` drift tests | Low. Test only. |

**`head_sha` is not a merge commit.** The platform stores a pull request's head
commit and nothing else — `merge_commit_sha` appears nowhere outside one GitLab
webhook test fixture. Fork UI that wants "the final merge SHA" has to say what
it is actually showing rather than label the head SHA that way.


## server/internal/custom/unifiedpipeline (CUST-11, unified full-chain pipeline)

The one full-chain R&D pipeline a new workspace opens onto: a single
`IssueWorkflow` that runs from customer research through knowledge capture, in
the same workspace as the two legacy lines (CUST-7, CUST-8) until they retire.
It is built on the nine-station base — agent station alternating with person
gate, G1-G9 human gates — and appends an archive block. The four stage blocks
the UI will fold into are groups of this workflow's column keys, not separate
workflows.

Seeding creates, per workspace:

- 22 status columns: `station_1`…`station_9` (`started`, blue) alternating with
  `gate_1`…`gate_9` (`started`, grey), then `released` (`done`, green), then
  `archive_summary` (`started`, purple), `archive_confirm` (`started`, grey) and
  `archived` (`done`, green). The nine-station keys are shared with CUST-7 so
  agents and statuses are reused and a backfill maps old rows by key.
- 10 agents: the nine station agents plus `Archivist`, which drafts and files
  the archive doc. Station instructions are a condensed form of the same
  station roles in CUST-7.
- One workflow, `统一研发流水线`, whose steps alternate agent column and member
  column and end on the agent terminal `archived`. The trailing agent column is
  required: `gateIndexesOf` in `packages/custom-requirements/collab/workflow.ts`
  reads a member-handled column as a gate only when an agent handles the column
  after it, and `pipeline.Validate` rejects a person column that ends the chain.
- One project, `统一研发流水线`, bound to that workflow. `project.workflow_id` is
  how an issue finds its flow.

Seeding is data, not copied logic: a `pipeline.Declaration` is built here and
handed to `server/internal/custom/pipeline/`, which validates it and writes it
with the same key-or-name idempotency, status-catalog lock and archived-row
reuse as CUST-7 and CUST-8. `unifiedpipeline` imports `pipeline`, never the
reverse, so the dependency graph stays acyclic.

The backfill (`backfill.go`, command `server/cmd/backfill_unified_pipeline`)
seeds the unified pipeline into a workspace that predates it, then moves issues
off the two retired lines onto the unified project, one transaction per
workspace. Nine-station issues share their status keys with this workflow, so
only their project is rebound. Five-stage issues are re-keyed in flow order:
`dev_baseline`→`gate_6`, `dev_build`→`station_7`,
`dev_gate_design`→`gate_7`, `dev_verify`→`station_8`,
`dev_gate_evidence`→`gate_8`, `dev_candidate`→`station_9`,
`dev_acceptance`→`gate_9`, `dev_release`→`released`,
`dev_released`→`archive_summary` (the old terminal enters the new
knowledge-capture block so a released requirement can receive the archive doc).
Only `status` and `project_id` are written; `parent_issue_id` and every other
field are left alone, so the issue tree survives. Re-running is a no-op: moved
issues are no longer under a legacy project, and seeding leaves a workspace's
own renamed columns, agents and projects untouched.

The workflow name is defined once here as `WorkflowName`; the unified stage
model must mirror it as `UNIFIED_WORKFLOW_NAME` — change both sides together.

Terminal-column archiving lives here too. `archive-model.go` mirrors the pure
summarizer in `packages/custom-requirements/pipeline/archive-model.ts`: the four
gate/stage name tables and the rendered doc must stay identical on both sides.
`archive.go` loads the four-layer issue tree, gate and artifact markers from the
root issue's comments, and the PRD body, then files one doc through the same
doc-row/version/revision sequence as the doc API, inside one transaction. It
fires only when a root issue enters `archived` under this workflow; re-entry and
a same-titled doc already in the target folder are no-ops. The logical folder
`{parentTitle, title}` comes from `workspace.settings.unified_archive_folder`
(same shape as the TS `ArchiveFolderDestination`), defaulting to
`需求池 / 知识沉淀`, and is resolved to a real folder id by title. No new table,
migration or foreign key is involved.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workspace.go` | one guarded call to `h.seedUnifiedPipeline(...)` after `seedDevPipeline`, inside `CreateWorkspace`'s transaction | **Medium.** Inside an upstream function body: a merge that rewrites `CreateWorkspace` can drop it. Re-apply by hand, after the two legacy seed calls (all three take the same status-catalog lock). |
| `server/internal/handler/unified_pipeline_seed.go` | thin adapter only: the `unifiedpipeline.Ensure` call plus its log line and error response | Low. Own file, no upstream counterpart. |
| `server/internal/handler/issue.go` | one call to `h.archiveUnifiedPipelineTerminal(...)` after the actor is resolved in `UpdateIssue`, once the issue write has succeeded | **High.** Inside an upstream function body with no extension point; a merge that rewrites `UpdateIssue` can drop it. The adapter resolves the project workflow name, then delegates all behavior to the custom package. Re-apply after the actor resolution and before the event publish. |
| `server/internal/handler/unified_pipeline_archive.go` | thin adapter only: project-workflow lookup, transaction-starter bridge and logging | Low. Own file, no upstream counterpart. |

### Four-block stage grouping (packages/custom-requirements/unified)

The unified workflow's 22 columns fold into four stage blocks on the page:
`客户调研与需求` (`station_1`…`station_6` + `gate_1`…`gate_6`), `研发`
(`station_7`, `gate_7`, `station_8`, `gate_8`), `上线` (`station_9`, `gate_9`,
`released`) and `知识沉淀` (`archive_summary`, `archive_confirm`, `archived`).
The grouping is by column key only — `UNIFIED_STAGES` lists every key once, and
`stageOfStatus` rejects any status outside the chain, so a column cannot land
in two blocks. Development and test stay two distinct columns behind G7 and
G8. `UNIFIED_WORKFLOW_NAME` mirrors `unifiedpipeline.WorkflowName` in
`packages/custom-requirements/model.ts` next to `STATION_WORKFLOW_NAME`; change
both together.

Gate flags reuse `gateKeysOf` in `packages/custom-requirements/collab/workflow.ts`,
a thin wrapper over the existing `gateIndexesOf` rule: a member column is a
gate only when the next column is agent-handled and an earlier column already
has a handler. The archive confirmation therefore reads as the tenth gate and
the trailing `archived` agent column keeps it from being mistaken for a plain
step.

The view is rendered at the existing `/{workspace}/workbench` route so the
consolidated single-sidebar-entry work keeps a stable path while the
nine-station entry retires.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `apps/web/app/[workspaceSlug]/(dashboard)/workbench/page.tsx` | one-line route re-export of `UnifiedPipelineView` from `@multica/custom-requirements/unified` instead of `NineStationWorkbenchEntry` | **Medium.** Replaces the route body; the path and page key stay `workbench` so installed deep links and the tab title keep resolving. Re-apply after a merge that touches this route. |

### Single sidebar entry

The Work panel's three pipeline rows (`requirements()`, `devPipeline()`,
`workbench()`) collapse into one row to `workbench()`, which now renders the
unified view. The other two path builders and their web routes stay in place so
installed deep links keep resolving; no page key, `spaces`, search keyword or
locale entry changes. Web and desktop share this panel, so both show the same
single row.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/layout/panels/work-panel.tsx` | one `PanelLink` to `workbench()` replaces the three pipeline rows | Low. Mount-point-only change; re-apply after a merge that rewrites the Work list. |
