# Customization integration seams (CUST-*)

This repository is a downstream fork of Multica. Product customizations live in
dedicated packages (currently `packages/custom-*` and `server/internal/custom/*`)
so upstream merges stay cheap. The `Customization Boundary` section of `AGENTS.md` is the rule:
customization code belongs in `packages/custom-*/`, and upstream files may hold
only thin adapters. Everything else a customization needs from upstream code is
a small, enumerated "seam" edit listed here. When merging upstream, re-apply any
seam the merge dropped; when adding a customization, add its seams to this
list.

## Workspace board and relay integration checks

- `packages/views/boards/task-board/task-delivery-stage-table.tsx` — use the shared muted and faint tones for the stage matrix's empty cells.
- `packages/views/resources/pages.test.tsx` — verify that the return link uses the board's localized navigation label and retains the activity filters.
- `packages/views/settings/components/relays-tab.test.tsx` — represent missing timestamps in offline and revoked primary relay samples as the relay schema does.
- `packages/views/settings/components/code-tab.test.tsx` — supply the code settings navigation hook and link from a single mock regardless of module load order.

## Versioned delivery evidence and next step

The evidence journal lives under `server/internal/custom/rundelivery`. An
issue lock orders revisions, receipts, independent checks and explicit review
bindings. There is no execution trigger. The three workbench routes share
`packages/custom-requirements/cockpit/next-step-card.tsx`, with existing task
navigation as the only action.

- `server/cmd/server/router.go` and `server/internal/handler/run_delivery_fork.go` mount evidence reads and writes behind existing visibility and actor checks.
- `server/internal/handler/run_delivery_fork_test.go` exercises the handler and authenticated task fixtures.
- `server/internal/handler/issue.go` passes the locked issue snapshots to the review transaction (high-risk hook).
- `server/internal/handler/issue_review.go` carries the optional binding, checks the handoff and commits evidence alongside the existing activity (high-risk hook).
- `server/migrations/20261231165228_run_delivery_revision.up.sql` and `server/migrations/20261231165228_run_delivery_revision.down.sql` create and remove the empty journal independently of task history.
- `server/pkg/db/queries/run_delivery.sql` and `server/pkg/db/generated/run_delivery.sql.go` implement scoped, revision-bound reads and inserts.
- `server/pkg/db/queries/issue.sql`, `server/pkg/db/queries/workspace_delete.sql` and `server/internal/handler/workspace_delete_manifest_test.go` clean evidence with its owning records.
- `server/pkg/db/generated/models.go`, `server/pkg/db/generated/issue.sql.go` and `server/pkg/db/generated/workspace_delete.sql.go` are generated model and cleanup adapters.
- `pnpm-lock.yaml` registers the existing schema dependency for the requirements package.

## Run evidence, delivery and issue intake (VTX-538)

`packages/custom-overview/run-delivery` owns the scoped queries, safe display
projection, localized views and editor. Issue creation retains the existing
assignee picker, workflow and submission path. The review uses the existing
issue review preview and mutation with both scope and delivery revisions.

- `packages/views/common/run-extension.tsx` — injectable slots and plain host contracts shared by browser and desktop.
- `packages/views/package.json` — export the slot contract without depending on a custom package.
- `apps/web/components/web-providers.tsx` — mount the run and intake provider for web.
- `apps/web/app/globals.css` — register the package for the web style scan.
- `apps/desktop/src/renderer/src/App.tsx` — mount the provider for main and entity windows.
- `apps/desktop/src/renderer/src/globals.css` — register the package for the desktop style scan.
- `packages/views/issues/components/issue-runs-dialog.tsx` — mount summaries, scoped details and visible source anchors, keeping narrow layouts operable.
- `packages/views/issues/components/execution-log-section.tsx` — mount the shared reason beside each execution log row.
- `packages/views/agents/components/tabs/activity-tab.tsx` — mount the same summary in recent activity.
- `packages/views/common/task-transcript/agent-transcript-dialog.tsx` — mount the delivery disclosure in authorized transcripts and delegate diagnostic rendering.
- `packages/views/modals/create-issue.tsx` — mount the intent guide in both editors and delegate note formatting for existing issues (high-risk submit hook).
- `packages/views/issues/components/retry-run-button.tsx` — honor the server's retry veto and legacy output-limit marker (high-risk shared eligibility hook).
- `packages/core/types/agent.ts` — optional retry policy field on the existing outcome.
- `packages/core/api/client.ts` — forward a stable per-call idempotency key for manual reruns and wake-ups (high-risk request hooks).
- `apps/docs/content/docs/issues.fr.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.ja.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.ko.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.pt-BR.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.zh-Hant.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.zh.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/issues.mdx` — describe draft guidance and non-triggering notes.
- `apps/docs/content/docs/tasks.fr.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.ja.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.ko.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.pt-BR.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.zh-Hant.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.zh.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/tasks.mdx` — document recovery, delivery and independent acceptance.
- `apps/docs/content/docs/analytics.fr.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.ja.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.ko.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.pt-BR.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.zh-Hant.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.zh.mdx` — distinguish reported run limits from output counts.
- `apps/docs/content/docs/analytics.mdx` — distinguish reported run limits from output counts.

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

## server/internal/custom/runmetrics and server/internal/custom/runevidence

Provider evidence, limits, safe preparation errors and CLI projection live
in `runmetrics`. `runevidence` validates the same facts for callbacks, stored
rows and events. It reuses the delegated-failure outbox. Only a confirmed cap
suppresses whole-run retry. Missing telemetry stays absent. Read authorization,
certificate checks, repository write rules and chat privacy remain mandatory.

Every function-body integration below is a **high-risk seam**. Check the
terminal, reconnect, replay and cancellation paths together on an upstream merge.

| File | Reason |
| --- | --- |
| `server/pkg/runoutcome/outcome.go` | Optional, typed evidence and diagnostic fields. |
| `server/pkg/protocol/messages.go` | Optional partial output on existing failure reports. |
| `server/pkg/agent/agent.go` | Result carries observed provider facts. |
| `server/pkg/agent/acp_stop_reason.go` | Recognize an explicit output cap. |
| `server/pkg/agent/claude.go` | Capture reported usage, request limits and visible partial output. |
| `server/pkg/agent/codex.go` | Snapshot token evidence before parking a process. |
| `server/pkg/agent/codex_process.go` | Clear the snapshot on reattach. |
| `server/pkg/agent/dsh.go` | Deduplicate observed turns and keep the first terminal result. |
| `server/pkg/agent/pi.go` | Carry run usage and classify provider-specific length signals. |
| `server/internal/daemon/client.go` | Send the optional partial output. |
| `server/internal/daemon/daemon.go` | Connect preflight, terminal gating, safe logging, partial work and retry handling. |
| `server/internal/daemon/health.go` | Project checkout errors without forwarding secrets or command output. |
| `server/internal/daemon/prompt.go` | Distinguish allowed read work from unapproved writes. |
| `server/internal/daemon/run_outcome.go` | Attach observed evidence and delegate startup diagnostics. |
| `server/internal/daemon/terminal_report_queue.go` | Preserve the sanitized outcome across durable replay. |
| `server/internal/daemon/types.go` | Carry a draft separately from the error. |
| `server/internal/handler/agent.go` | Return the authorized projection of both legacy results and current rows. |
| `server/internal/handler/chat_task_privacy.go` | Clear derived outcome fields when redacting a chat. |
| `server/internal/handler/daemon.go` | Route legacy capped completions to failure and pass viewer scope to the projection. |
| `server/internal/handler/issue_context_export.go` | Apply the same public diagnostic summary to exports. |
| `server/internal/handler/issue_timeline_task.go` | Forward the outcome from the compact timeline query. |
| `server/internal/handler/task_runs_scope_test.go` | Exercise timeline parity with the existing authenticated fixture. |
| `server/internal/service/delegated_failure.go` | Supply a remaining-work prompt for capped delegated runs. |
| `server/internal/service/delegated_failure_recovery_test.go` | Exercise signal idempotency with the existing delegation fixture. |
| `server/internal/service/run_outcome.go` | Project stored and emitted evidence through a common classifier. |
| `server/internal/service/task.go` | Apply the retry gate and preserve existing authorization, cleanup and notification checks. |
| `server/pkg/db/queries/agent.sql` | Store optional drafts atomically and include evidence in the timeline projection. |
| `server/pkg/db/generated/agent.sql.go` | Generated query bindings, regenerated with `make sqlc`. |
| `server/cmd/multica/cmd_issue.go` | Clean legacy payloads and print measured turn, run and limit values. |
| `server/cmd/multica/cmd_repo.go` | Use safe diagnostics for checkout and read-scope errors. |
| `apps/docs/content/docs/cli.fr.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.ja.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.ko.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.pt-BR.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.zh-Hant.mdx` | Document the optional run counters. |
| `apps/docs/content/docs/cli.zh.mdx` | Document the optional run counters. |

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
`类型` / `来源` / `目标版本` / `需求类型` / `起始阶段` property definitions, the
`需求` and `来源:*` labels, the
`需求池` / `PRD` / `调研` doc folders with their two templates, and the
`需求池` saved view that lists unplanned requirements by priority.

`server/internal/custom/requirementmgmt` owns the seeding (`Ensure`), the
property backfill and the requirement flow rules (MULT-92: derived seven-state
lifecycle, project pool slices, G2–G5 gate/artifact checks and the
`## 来源追溯` section). Seeding is idempotent and never overwrites a definition,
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
renders it and `wizard.tsx` is gone. The start page
creates the research brief and the requirement issue, files the issue under a
project bound to the nine-station workflow with that workflow's first column as
its status (`stationTarget`), and opens `/requirements/collab/<issueId>`. It
describes no flow of its own: the front-end pipeline state machine (8 stages, 5
gates, dispatch / gate / return comments) and its detail page are gone, and the
workflow's own columns and handoff instructions are the flow. The retired state
machine's markers (`pipeline:dispatch`, `pipeline:return`, its stage and gate
ids) are no longer parsed and no migration was written; the workbench keeps
reading the `collab:*` and `pipeline:gate|artifact` records it writes itself.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workspace.go` | one guarded call to `h.seedRequirementDefaults(...)` after the issue-status seed, inside `CreateWorkspace`'s transaction | **Medium.** Inside an upstream function body: a merge that rewrites `CreateWorkspace` can drop it. Re-apply by hand and keep it after the status seed. |
| `server/internal/handler/requirement_seed.go` | thin adapter only: the `requirementmgmt.Ensure` call plus its log line and error response | Low. Own file, no upstream counterpart. |
| `server/cmd/server/router.go` | three route lines: `POST /api/requirements/gate`, `POST /api/requirements/gate-decision` and `POST /api/requirements/direct-input` in the auth-only group, guarded by `RequireHumanActor`; all handlers check membership/project visibility themselves | Low. Registry shape. |
| `server/internal/handler/requirement_flow.go` | new file (no upstream counterpart): thin HTTP adapter for the MULT-92 requirement flow endpoints; validation, lifecycle, gate/PRD checks, decision choices and source-trace formatting delegate to `requirementmgmt` | Low. Own file; business rules stay in the custom package. |
| `server/internal/handler/requirement_gate_decision.go` | new file (no upstream counterpart): thin HTTP adapter for `POST /api/requirements/gate-decision`; auth/issue loading and comment write only, current-gate/item/option validation delegates to `requirementmgmt` (MULT-276) | Low. Own file; no upstream counterpart. |
| `packages/views/locales/*/requirements.json` (all 9 locales) | the `requirements` namespace copy | Low. Owned content. |
| `packages/views/locales/*.ts` (all 9 locales) | import + register the `requirements` namespace | Low. Registry shape. |
| `packages/views/i18n/resources-types.ts` | declare the `requirements` namespace in the global `Resources` interface | Low. Registry shape. |
| `apps/web/package.json` | `@multica/custom-requirements` dependency | Low. |
| `apps/web/next.config.ts` | `@multica/custom-requirements` in `transpilePackages`; `experimental.proxyTimeout: 120000` so `/api/workbench/assistant` model calls are not cut off by Next's 30s rewrite proxy default (stays above the server's 100s reply budget) | Low. Build/proxy registration only. |
| `apps/web/app/globals.css` | one `@source` line for `packages/custom-requirements` | Low. Without it the pipeline page's Tailwind classes are never generated (verified: `from-sky-500`, `border-primary/25`, `bg-gradient-to-r` and 7 more appear only here). Re-apply after a merge that rewrites the `@source` block. |
| `apps/web/app/[workspaceSlug]/(dashboard)/requirements/new/page.tsx` | one-line route re-export of the start page | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/requirements/collab/[issueId]/page.tsx` | thin client route rendering `RequirementWorkbench` | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/issues/[id]/page.tsx` | render `RequirementCoveragePanel` above `IssueDetailRoute` | Low. The panel renders nothing for an issue that is not a requirement. |

Rules of thumb, unchanged: customization logic stays in the custom packages;
these seams stay additive. The requirement vocabulary (`需求`, `来源:*`,
`需求池`, the property names) is defined once in `requirementmgmt` and mirrored
in `packages/custom-requirements/model.ts`. The requirement workbench and start
page read the flow from the workspace's workflow config: the issue's project
binding wins, else the first non-default custom workflow; no workflow name is
hardcoded.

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

### Analysis station workspace (packages/custom-requirements/collab)

The collaboration workbench's product-analysis station renders a three-pane
workspace (`collab/analysis.tsx`) when the selected step is the product
drafting / analysis column (`isAnalysisStep` in `collab/analysis-brief.ts`,
covering `isPrdStep`, `prd`, `station_2`, `station_3`, `station_4` and
columns titled 产品分析 / 需求分析 / UED 设计). Adjacent analysis stations
fold into one `StepChain` card (`需求分析`), and inside the workspace a
phase tab bar (`AnalysisPhaseTabs`) switches between the individual steps so
each keeps its own gate. The stations keep their own gates and workflow
columns; only the workspace presentation is shared. No new route, table,
backend call or upstream seam was added:

- `collab/analysis-brief.ts` is pure and unit-tested. It parses `REQ-xxx`
  Markdown blocks (priority, source, mapping percentage, explicit status,
  business rules, acceptance criteria) from the PRD document registered as the
  product step's `prd` artifact (`scopeArtifacts(...).current.prd`), falling
  back to the root requirement body; a body without REQ blocks stays empty.
  Item status is derived (explicit label, else complete → 待评审, incomplete →
  草稿); `aligned` is never inferred. Filters, outline counts, traceability
  gaps against the research brief and the gate readiness checklist (scope
  artifact rules plus spec gaps) are pure selectors.
- `collab/analysis.tsx` renders inputs/outline on the left, the REQ matrix and
  selected item detail plus the station's gate form and checklist in the
  middle, and the existing `ChatPanel` on the right. The detail also carries a
  UED wireframe slot (`UI 交互线框图与 UED 协同稿`) that links the registered
  UED document when present, otherwise names the step and gate that will
  produce it. `ChatPanel` gained one optional `messageActions` slot so review
  comments can offer “采纳并写入 PRD / UED / Issue”; adoption reuses
  `cockpit/requirement-writeback.ts` (`adoptCommentToPrd` /
  `adoptCommentToIssue`), which already appends idempotently under the managed
  `## 采纳的批注` section. Review comments come from `collab/comments.ts`,
  which hides `/note` state records and gate markers so system notes are not
  shown as review feedback.
- `collab/requirement-workbench.tsx` resolves the PRD and UED documents through
  `docDetailOptions` and passes the analysis brief, links and write-back
  callback into `CollabWorkbench`; no customization logic was added to
  upstream files. Copy lives in `COLLAB_COPY.analysis` (`collab/copy.ts`),
  not i18n.

### Research assistant (packages/custom-requirements/collab + server/internal/custom/workbench)

The right-hand 「调研追问助手」 answers a question about the selected
requirement issue with the deployment's server-internal LLM layer
(`MULTICA_LLM_*`), and records both sides of the conversation as comments on
the requirement issue.

- `collab/chat.ts` owns the conversation comment format: the platform's
  `/note` prefix plus `<!-- workbench:chat role=user|assistant -->`. The prefix
  keeps chatting from starting an agent run; the explicit role is needed
  because both sides are posted by the signed-in member. Assistant replies have
  HTML comments neutralised (`withoutMarkerComments`) before they are posted,
  so a quoted gate/step/dispatch marker can never be read back as flow state.
  Messages are capped at 4000 code points, matching the server.
- `collab/assistant.ts` validates the endpoint response and posts
  `{issueId, stageId, message}` to `POST /api/workbench/assistant` through
  `api.request`. The research workbench (`cockpit/research/api.ts`) posts
  `{projectId, stageId, message}` to the same endpoint for project-scoped
  questions.
- `collab/workbench-effects.ts` posts the question comment first, asks the
  endpoint, posts the answer comment, and settles the chat with an explicit
  outcome (`replied` / `unavailable` / `refused` / `forbidden` /
  `post_failed` / `reply_failed`). `collab/workbench-state.ts` keeps a pending
  question and a status line for those outcomes; `collab/side-panel.tsx`
  renders the pending turn, the status and the assistant/user bubbles.
- `collab/comments.ts` shows workbench-chat comments with their side and keeps
  ordinary review comments (minus markers and `/note` records). Chat comments
  are skipped by the flow marker readers (`dispatch/markers.ts`,
  `dispatch/adapter.ts`) by the same role rule the server uses.
- `server/internal/custom/workbench/` is the Go custom package. The endpoint
  fixes the system prompt, model and token budget server-side; the caller only
  sends the issue id, selected stage and question. It verifies workspace
  membership itself (403 for a non-member before any read), returns
  `{available:false, reason}` with 200 when no model is configured or the
  upstream answer is unusable, and otherwise assembles the prompt from the
  issue title/status/body, uploaded attachment **filenames** only, the workflow
  main chain, the selected stage's four blocks (person/squad/artifacts/gate)
  and sub-tasks/handoffs, the latest requirement comments, the newest 20
  workbench-chat turns and the workspace directory. For issue-scoped
  questions, document bodies and attachment contents are never read;
  project-scoped questions read only the project's knowledge-base tree (below).
  Upstream failures degrade to an unavailable answer after a 100s timeout
  (above it sit the 115s client request budget and the 120s Next rewrite proxy
  timeout, so a slow reasoning model yields a structured timeout reply rather
  than a bare 500 or a client abort).

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/cmd/server/router.go` | route lines: `POST /api/workbench/assistant` and `POST /api/workbench/knowledge-drafts` in the auth-only group, guarded by `RequireHumanActor`; `POST /api/workbench/knowledge-entries` in the same group without the human guard because non-human actors may still write `待确认` entries (the service enforces the confirmed-entry and human-only action rules); membership is checked inside the endpoints so a non-member gets 403 rather than the workspace middleware's 404 | Low. Registry shape; no generic LLM passthrough. |
| `server/internal/handler/workbench_assistant.go` | thin handler resolving user/workspace and calling `workbench.Endpoint{Store: h.Queries, Model: h.LLM, ProjectGuard: h.requireProjectVisible(...)}.Reply` | Low. Adapter only; no logic. |
| `server/pkg/llm/client.go` | package doc consumer list adds the workbench assistant | None. Comment only. |
| `server/pkg/llm/outbound_contract_test.go` | comment wording covers private workbench context | None. Test only. |
| `.env.example`, `apps/docs/content/docs/environment-variables*.mdx` (7 locales) | LLM consumer list adds the workbench assistant and the unconfigured fallback | Low. Docs only. |
| `server/pkg/llm/client.go` | `Config.ReasoningEffort` / `MULTICA_LLM_REASONING_EFFORT` override applied to `GenerateText` and `GenerateJSON` (also lets `GenerateJSON` replace the GPT default), plus `ReasoningEffort()` accessor | Low. Additive optional field; empty keeps every existing per-model default, and the unsupported-parameter compatibility retry still drops `reasoning_effort` |
| `server/cmd/server/main.go`, `server/cmd/server/router.go`, `server/internal/handler/handler.go` | validate `MULTICA_LLM_REASONING_EFFORT` at boot (`parseLLMReasoningEffort`), pass it through `RouterOptions`/`Config` into `llm.New` and the startup retry-policy log | **Medium.** Startup wiring; re-apply around merges touching `main.go` LLM config or `RouterOptions` |
| `.env.example`, `apps/docs/content/docs/environment-variables*.mdx` (7 locales) | document `MULTICA_LLM_REASONING_EFFORT` (set `low` on reasoning-only gateways whose default effort outlasts the workbench reply budget) | Low. Docs only. |

Beyond these seams, the workbench feature lives in
`packages/custom-requirements/collab` and `server/internal/custom/workbench`.

### Material -> knowledge draft extraction (MULT-93 follow-up, same workbench package)

`POST /api/workbench/knowledge-drafts` complements the research assistant: a
caller names `{projectId, materialId}` and the endpoint reads only that
material's `可检索文本` plus the existing knowledge entries (bounded, for
deduplication), then asks the server-configured model for candidate
`{category, title, content}` entries. The system prompt, model and token
budget stay fixed server-side; the response is
`{available:true, entries:[{category,title,content,source}]}` with `source`
always overwritten to the material's `MAT-NNN` id, or `{available:false,
reason}` with 200 when the model is unconfigured/fails/unparsable. Drafts are
never written by the server: `packages/custom-requirements/cockpit/research`
allocates stable category-prefixed ids from the fresh catalog, skips titles
already present, and saves the entries as `待确认` through
`POST /api/workbench/knowledge-entries` (batched `entries` upsert, human-only
confirmation still enforced server-side); a person still edits or locks them to
`已确认`. Material detail's 「提炼知识」 button and an archived drop-box note
call `POST /api/workbench/knowledge-drafts` directly and write the returned
entries as `待确认` in one step; the research assistant's draft-review card
remains available for previewing and confirming drafts into `已确认`.

Materials without searchable text but with original attachments are prepared by
the extraction endpoint itself: document formats handled by the local extractor
(PDF/Word/Excel/PowerPoint) are parsed first and feed the existing text path;
when none yields text (scanned or image-only PDF, unparsed formats) the original
attachment is forwarded to the model as file input
when the injected model implements `AttachmentModel` (`llm.Client` does:
PDF via `file` content part, images via `image_url`; aliases
`llm.FileAttachment`). `Endpoint.Attachments` loads the workspace-scoped
attachment bytes through the handler adapter; limits are 10 MiB and 100 PDF
pages per file, at most 4 attachments per request, and unsupported/rejected,
too-large, or unreadable attachments return explicit `{available:false, reason}`
texts (`reasonAttachmentUnsupported` / `reasonAttachmentTooLarge` /
`reasonAttachmentUnreadable`) instead of an empty draft list. All source ids
still pass through the existing requested-material allowlist and fall back to
the first processed material. The frontend treats any material with a
resolvable attachment as extractable, hydrates PDF text layers automatically,
and keeps 「补录正文」 as the manual fallback. Tests live in
`server/internal/custom/workbench/{drafts_test,attachments_test,llm_attachment_test}.go`.

Additional upstream seams for this endpoint:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/workbench_agent.go` | `workbenchEndpoint()` passes `Model: h.LLM` and `Attachments: workbenchAttachmentLoader{h: h}` so both the knowledge-drafts endpoint and the assistant `extract_drafts` intent can use the attachment fallback | Low. Two fields in the existing thin adapter; no logic. |
| `server/internal/handler/workbench_attachments.go` | new thin adapter implementing `workbench.AttachmentLoader`: workspace-scoped `GetAttachment`, `Storage.GetReader`, `LimitReader` up to `workbench.MaxModelAttachmentBytes`, returning `workbench.ErrAttachmentTooLarge` over the cap | Low. Own file, no upstream counterpart; no extraction logic. |
| `server/pkg/llm/client.go` | `GenerateJSONWithAttachments` (PDF `file` content part / image `image_url` data URL), `FileAttachment`, `ErrUnsupportedAttachment`, and the shared `generateJSONMessages` helper; package doc consumer list notes the optional attachment input | Low. Additive method + refactor; `GenerateJSON` behavior unchanged; attachment-rejection errors map to `ErrUnsupportedAttachment`. |

### Project-scoped knowledge retrieval (research workbench assistant)

Project-scoped questions (`{projectId, stageId, message}`) answer from the
project's knowledge-base tree only, read through `knowledgebase.LoadCatalog`
(the same catalog the knowledge-base API uses). `server/internal/custom/workbench/project.go`
assembles a compact index of material/knowledge ids, titles and statuses (rune
budgeted) plus the chunks selected by `retrieveProjectContext` in
`retrieval.go`, replacing the old fixed 6000/8000-rune body truncation. The
retrieval layer chunks each material's `可检索文本` and each knowledge entry
body at sentence/paragraph boundaries with overlap, scores chunks against the
question (explicit `MAT/BP/BR/TM/RL/PN/OQ-NNN` ids, ASCII terms, CJK bigrams
after removing question scaffolding), caps chunks per parent and per section,
and returns nothing when the question has no lexical match. The fixed system
prompt requires citing source ids (`MAT-NNN` / category ids), never invents
ids, and marks `待确认` / `已废弃` entries as such instead of presenting them as
confirmed. Tests live in `server/internal/custom/workbench/retrieval_test.go`
and `project_test.go`. No new table, route or upstream seam was added.

### Office/PDF document attachment text extraction (research materials)

Delivering a material with a Word, Excel, PowerPoint or PDF attachment fills
its `可检索文本` automatically so the user does not have to transcribe it
manually before 提炼知识. `server/internal/custom/knowledgebase/document_text.go`
reads the XML text parts out of `.docx` (`word/document.xml`), `.xlsx`
(`xl/sharedStrings.xml` + `xl/worksheets/sheetN.xml`) and `.pptx`
(`ppt/slides/slideN.xml`) zip packages, bounded to 20000 runes and 16 MiB per
decompressed part. PDFs are read from their text layer through
`github.com/ledongthuc/pdf` (first 200 pages, bounded by the same 20000-rune
limit; a PDF without a text layer returns an empty string and is handled by the
workbench direct-to-model fallback). Image attachments (png/jpg/jpeg/webp/gif)
run OCR through the configured LLM vision channel, and audio attachments
(m4a/mp3/wav/ogg/flac/aac and audio/webm) are transcribed through the same
gateway's OpenAI-compatible `/audio/transcriptions` endpoint. Extracted text is
normalized and bounded by the same 20000-rune limit; image OCR is capped at
10 MiB and audio at 25 MiB (`413 payload_too_large`), with handler timeouts of
60s/100s and stable codes (`ocr_unavailable` / `transcription_unavailable` 503,
`media_extraction_timeout` 504, `media_unreadable` 422,
`media_upstream_failed` 502, empty result 200 `{text:""}`). Legacy
`.doc`/`.xls`/`.ppt` formats keep the manual 「补录正文」 path or the model
fallback. `MULTICA_LLM_MEDIA_MODEL` overrides the image OCR model (empty uses
the default model); `MULTICA_LLM_TRANSCRIPTION_MODEL` overrides the audio
transcription model (default `whisper-1`). When the channel does not support a
modality the endpoint answers 503 and the workbench shows an explicit
unavailable reason with 「重试解析」/「补录正文」.

The frontend (`packages/custom-requirements/cockpit/research/`) reads plain-text
attachments in the browser and calls the extraction endpoint for Office and PDF
documents during delivery, material-detail upload, draft hydration and when a
material without searchable text is opened. Extracted text is written into the
material doc's `## 可检索文本` section and existing auto-extraction runs as soon
as the material has text. Tests live in
`server/internal/custom/knowledgebase/document_text_test.go` and
`packages/custom-requirements/cockpit/research/{model,research-workbench}.test.*`.

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/attachment_document_text.go` | thin handler loading the attachment with the existing `loadAttachmentForRequest` checks, streaming bytes and calling `knowledgebase.ExtractDocumentText` / `ExtractMediaText` by kind; no extraction logic in the handler | Low. Adapter only. |
| `server/internal/custom/knowledgebase/media_text.go` | media kind detection, image OCR prompt/JSON parsing, audio transcription wrapper, error sentinels and size limits | Low. Custom package only. |
| `server/pkg/llm/audio.go` | additive `TranscribeAudio` helper and `ErrAudioTranscriptionUnsupported` over the existing SDK client (reuses base URL/API key/HTTP client/retry budget); no change to existing `client.go` behavior | Low. Additive file in the LLM seam package. |
| `server/cmd/server/router.go` | one route line `GET /api/attachments/{id}/text` beside the existing `/content` route | Low. Registry shape; reuses workspace-membership attachment access. |
| `server/go.mod`, `server/go.sum` | `github.com/ledongthuc/pdf` module for the custom PDF text-layer reader | Low. New dependency only used by `knowledgebase/document_text.go`. |

### Project resources in the research workbench (read-only Q&A + material import)

Research workbench tasks may read the project's attached Git repository or
local directory (Multica project resources) as read-only evidence, and the
workbench can import files from them as `MAT-NNN` materials.

- `server/internal/custom/workbench/project_resources.go` loads the project's
  resources (`ListProjectResourcesInWorkspace`, added to the package-local
  `Store` interface in `store.go`), renders a `【项目资源】` pointer section
  (never file contents) into project prompts, and gates resource use to
  non-`docs.*` stages (`researchStageUsesProjectResources`).
- `citations.go` / `project.go` / `workshop.go` accept `{"type":"file",
  "path","quote"}` citations only when the project has resources
  (`citationCatalog.allowFiles`), normalize paths to repository-relative form
  and reject absolute paths, drive letters, `..` and overlong paths.
- `project_import.go` adds the `import_resources` intent: with no project
  resources it returns an empty candidate list immediately
  (`immediate: empty_project_import`); otherwise it queues the research
  assistant agent with a fixed import prompt (`attach_project_resources`) and
  validates the returned `{"materials":[{path,title,materialType,content}]}`
  (max 8, deduped, normalized paths, content capped at 6000 runes, title at
  120, enum fallback). Legacy `outdated.go` server-model fallback was retired
  in MULT-287; `import_resources` now runs as an ordinary chat task like the
  other intents.
- `cockpit/research/{model,api,copy,index,research-workbench}.ts(x)` and the
  new `import-resources-dialog.tsx` add `fetchProjectResources` /
  `importProjectResources`, the cold-start and material-header import entries,
  the candidate dialog (writes selected materials through the normal doc API)
  and `type=file` citation rendering (non-clickable, shows the relative path).

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/daemon.go` | inside the existing custom workbench claim branch: when `wb.AttachProjectResources && wb.ProjectID != ""`, resolve `resolveClaimProjectContext` and `projectCtx.applyTo(&resp)` so the daemon receives `project_resources` / `repos` (same helper as issue/quick-create claims) | **Medium.** In-body hook inside `buildClaimedTaskResponse`; additive and guarded by the task context flag, re-apply if upstream rewrites the workbench claim branch. |
| `server/internal/daemon/execenv/runtime_config_sections.go` | `writeAvailableCommandsWorkbench` / `writeWorkflowWorkbench` take `TaskContextForEnv`; when `len(ctx.ProjectResources) > 0` they describe read-only project resources (`multica repo checkout`, relative-path citations) and `writeOutput` allows mentioning resource paths; no-resource text is unchanged | **Medium.** Signature change of two workbench-only helpers inside an upstream file; additive text only. |
| `server/internal/daemon/execenv/workbench_brief_test.go` | new `TestWorkbenchAssistantBriefMentionsAttachedProjectResources` covering the resource-enabled brief | None. Test only. |

The workbench package tests for this live in
`server/internal/custom/workbench/{project_resources,project_import}_test.go`,
`assistant_test.go` (`fakeStore.ListProjectResourcesInWorkspace`), and the
frontend tests in
`packages/custom-requirements/cockpit/research/{model,import-resources-dialog,research-workbench}.test.*`.

### Workbench assistant rides the ordinary chat chain (MULT-287)

Workbench assistant requests (research Q&A, knowledge drafts, gap scan, spec draft, project import, auto chain)
are now executed as ordinary chat tasks on hidden `chat_session.origin = 'workbench'` sessions instead of
quick-create workbench tasks gated by the `workbench-assistant-v1` runtime capability. The server-built prompt
is written as the task's `role='user'` chat message; the client contract, Poll/Cancel protocol and JSON
parsing stay unchanged. `h.LLM` remains only as the optional direct parser for attachment-only materials
without locally extracted text; text materials never require `MULTICA_LLM_*`.

- New `server/internal/custom/workbench` logic: `runner.go` dual-format `TaskContext` (legacy top-level
  `workbench_assistant` vs nested `workbench` envelope with `type=workbench_chat_turn`),
  `IsChatCarrierTaskContext`, `MarshalChatTurnContext`, `AgentRunner.EnqueueWorkbenchChat`;
  `async.go` builds the chat-turn context and enqueues through `EnqueueWorkbenchChat`; `outdated.go` and the
  runtime-capability / outdated fallback branches are removed; `drafts.go` only uses the direct model for
  attachment-only materials (returns `reasonModelUnconfigured` when `h.LLM` is absent).
- `server/internal/handler/workbench_agent.go`: `ResolveAssistant` no longer inspects `runtime.Metadata`;
  `EnqueueWorkbenchChat` resolves the agent row and delegates to `TaskService.SendWorkbenchChatTurn`;
  the enqueue log carries `request_id/task_id/carrier_chat_session_id/transcript_chat_session_id/agent_id/kind/step`.
- `server/internal/service/task_workbench.go`: `SendWorkbenchChatTurn` creates the hidden
  `origin='workbench'` session, chat task, input owner and prompt user message in one transaction with
  direct-human attribution, requester timezone, fresh-session pin and post-commit runtime wakeup.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/migrations/20261228080023_chat_session_origin.{up,down}.sql` | add `chat_session.origin` (`'chat'` default, CHECK `chat`/`workbench`); down deletes workbench sessions then drops the constraint/column | Low. Additive column, old code ignores it; down removes only hidden rows. |
| `server/pkg/db/queries/chat.sql` | add `CreateWorkbenchChatSession`; add `AND cs.origin = 'chat'` to `ListChatSessionsByCreator`, `ListAllChatSessionsByCreator`, `GetPublicChatSessionInWorkspace` | Low. One filter per user-facing chat query; hidden sessions stay invisible. |
| `server/pkg/db/generated/{chat,account_deletion}.sql.go`, `models.go` | sqlc regeneration for `origin` column and the new query (hand-trimmed to the chat-related diff) | Low. Generated code only. |
| `server/internal/handler/workbench_agent.go` | remove `runtimeHasCapability` gate; replace `EnqueueTask` with `EnqueueWorkbenchChat` via `SendWorkbenchChatTurn` | Low. Adapter only; no workbench logic in handler. |
| `server/internal/service/task.go` | gate chat completion/failure/cancel/retry side effects on `IsWorkbenchCarrierTask`: skip resume pointer updates, assistant message writes, `chat:done` broadcast, quick actions and auto-retry; add carrier terminal log | **Medium.** In-body hooks in `CompleteTaskWithTransition`, `failTaskWithTransition`, `CancelTaskWithResult`; additive guards around existing chat side effects, re-apply if upstream rewrites these terminal paths. Legacy `workbench_assistant` tasks are unaffected because `IsWorkbenchCarrierTask` only matches the new chat-turn envelope. |
| `server/internal/handler/daemon.go` | inside the chat claim branch, parse `workbench.ParseTaskContext(task.Context)` and, when `attach_project_resources` is set with a project id in the same workspace, use that project id for `resolveClaimProjectContext` (the hidden carrier session itself has no `project_id`) | **Medium.** In-body hook in the chat claim branch beside the existing `chatRunProjectID` call; workspace equality is checked before mounting project resources, and ordinary chat tasks without workbench metadata are unchanged. |

Tests for this live in `server/internal/custom/workbench/{chat_runner,async,assistant,drafts,chat_session}_test.go`,
`server/internal/service/task_workbench_test.go` (carrier enqueue, hidden-session filtering, silent completion/failure/cancel,
visible transcript idempotency) and `server/internal/handler/workbench_agent_test.go` (runtime without `workbench-assistant-v1`,
HTTP `/api/workbench/assistant` + `/knowledge-drafts` enqueue, carrier claim project resources); docs in
`docs/workbench-assistant-agent.md`.

## server/internal/custom/stationflow retired (CUST-7, nine-station pipeline)

The nine-station pipeline is retired and its package, declaration, tests,
`server/cmd/backfill_station_flow` command, team pack in `agent-pipeline/` and
PRD in `docs/flow.md` are deleted. New workspaces seed only the unified
pipeline (CUST-17); no legacy name, status key or backfill compatibility is
kept, and the workbench backend falls back to the workspace's first non-default
workflow with steps.


## server/internal/custom/devpipeline retired (CUST-8, five-stage AI R&D pipeline)

The five-stage AI R&D pipeline is retired and its package, declaration, tests
and `server/cmd/backfill_dev_pipeline` command are deleted. New workspaces seed
only the unified pipeline (CUST-11); no legacy name or `dev_*` key mapping is
kept.

## packages/custom-devpipeline retired; PR head SHA retained (CUST-10, API response field)

The five-stage cockpit and its candidate evidence panel (formerly CUST-9) were
removed with the five-stage line: `packages/custom-devpipeline` is deleted
together with its `/dev-pipeline` route and registry entry. The additive
`head_sha` response field that the evidence panel introduced stays at the API
boundary as response compatibility (optional / `omitempty`, old clients
unaffected), with its mapper and schema tests.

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


## packages/custom-requirements/delivery-control (CUST-12, delivery control)

The delivery console UI has been removed, along with its Work sidebar entries.
The retired `/delivery` route still redirects into the research workbench, and
`packages/custom-requirements/delivery-control` now only keeps the requirement
data projection consumed by the cockpit (`model.ts`), the spec-status labels
(`copy.ts`) and `useDeliveryRequirements` (`use-delivery-requirements.ts`).
Each requirement row is an Epic-level projection of Multica data: spec
finalization from the triage labels (`ready-for-agent` / `ready-for-human` /
`needs-info`) and blocking open questions, the unresolved question count parsed
from the Epic body's `开放问题` section, slice completion from the workspace
child-progress map, and explicit human todos (gate, clarification and pending
questions). Gate todos reuse the collab workflow's own gate keys
(`findCollabWorkflow` / `gateKeysOf`) and link to the requirement workbench,
where gates are approved or returned through the existing collab workflow gate
and return mechanism; no second gate system exists and the package performs no
writes. Multica remains the agent runtime; the outer delivery workflow stays
deterministic.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `apps/web/app/[workspaceSlug]/(dashboard)/delivery/page.tsx` | legacy route redirect into the research workbench via `legacyCockpitRedirectTarget` | Low. Thin adapter only; no workflow behavior. |
| `packages/core/paths/paths.ts` | `delivery()` workspace path builder | Low. Path registry only; kept for the legacy redirect route. |
| `packages/core/paths/spaces.ts` | maps the `delivery` segment to the `work` space | Low. Registry entry only; keeps legacy route bucketing stable. |
| `packages/core/diagnostics/diagnostic-context.ts` | adds the `delivery` route pattern | Low. Bucketing registry only; keeps the path-builder coverage test green. |
| `packages/core/paths/spaces.test.ts` | delivery space-mapping regression case | Low. Test only. |

## packages/custom-omac (CUST-13, local omac delivery console)

A local-first Wish Studio and delivery pipeline. The custom package owns the
console UI, blueprint validation, loopback-only Node bridge, `.omac/` contract
and evidence state, external omac process adapter, and the real Multica REST
synchronization client. It does not fall back to fabricated dispatch results:
without `OMAC_BIN` a contract is saved with `execution=not_configured`, and
without Multica credentials it remains local with `sync=disabled`.

Built-in Multica dispatch fills the executor gap when no external omac binary
exists: with Multica credentials plus at least one agent mapping
(`MULTICA_AGENT_PLANNER` / `MULTICA_AGENT_ORCHESTRATOR` / `MULTICA_AGENT_WORKER` /
`MULTICA_AGENT_REVIEWER`, or `MULTICA_AGENT_DEFAULT` as the fallback) a dispatch
starts without spawning a process (`execution=started`, `/api/health` reports
`executor=true`). Synchronized issues are assigned to the mapped agent
(`assignee_type=agent`), so Multica's own assignment rule enqueues the first
unblocked task; the contract comment is posted with `suppress_agent_ids` for
that agent so it does not start a second run beside the assignment-triggered
one. Tasks with `blocked_by` are created unassigned and assigned in
a second write so they stay parked until the blocker wakeup fires. Sync failure
flips a built-in `started` contract to `execution=failed`. `POST
/api/multica/refresh` also creates and links missing issues for a contract saved
while Multica was unconfigured, and upgrades its execution state to `started`.
Without any agent mapping the bridge keeps the previous behavior: issues are
created unassigned and the console remains local-only when credentials are
absent.

For a deployed server the bridge runs as its own container (`Dockerfile.omac-bridge`)
bound to loopback, and the public nginx includes `deploy/nginx-omac-bridge.conf`
to expose it at the same-origin `/omac-bridge/` path. The nginx snippet renders
the bridge's `OMAC_BRIDGE_TOKEN` into its upstream HTTP header and WebSocket
token argument, so frontend builds do not need `NEXT_PUBLIC_OMAC_BRIDGE_TOKEN`
and a browser on a non-loopback origin falls back to `/omac-bridge` at runtime
when `NEXT_PUBLIC_OMAC_BRIDGE_URL` is absent. The bridge also receives a
non-loopback `OMAC_ALLOWED_ORIGINS` and the mounted repository as
`OMAC_WORKSPACE_DIR`. Local defaults are unchanged: loopback origins without
the URL variable keep using `http://127.0.0.1:4399`. Wish Studio refreshes
the task blueprint each turn through the bridge's `/api/wish/plan` endpoint,
using an OpenAI-compatible planner configured by `OMAC_PLANNER_BASE_URL`,
`OMAC_PLANNER_MODEL`, optional `OMAC_PLANNER_API_KEY` and
`OMAC_PLANNER_TIMEOUT_MS`; without planner configuration it falls back to a
clearly labeled deterministic local baseline planner. Blueprints carry open
questions and glossary/ADR conflicts; blocking questions or unresolved blocking
conflicts prevent dispatch in both the console and `/api/wish/dispatch` (HTTP
400). `/api/wish/plan` also accepts an optional bounded `requirementContext`
(the requirement issue/PRD projection); the model planner receives it as a fact
source, and the local baseline planner maps its open questions into
`blueprint.openQuestions`. Dispatched contracts persist the blueprint's
`openQuestions` and `conflicts` for cockpit read-back. The planner receives
bounded contents of uploaded text/Markdown attachments under
`.omac/attachments` plus bounded `GLOSSARY.md` and `docs/adr/*.md` excerpts;
repo-path attachments stay path-only. Child issues
attach to a parent Epic when the dispatch request supplies `parentIssueId` or
the bridge sets `MULTICA_PARENT_ISSUE_ID`; the bridge resolves the reference to
an issue UUID before creating issues with `parent_issue_id`.

The console route `/omac` and its Work-panel entry were retired when the OMAC
console merged into the cockpit's engineering cabin: the web route and the
desktop tab path redirect `/omac` to `/cockpit?view=engineering`, and the nav
link, path builder, page keys, search keywords and locale label are gone. The
package and its bridge remain because the cockpit imports `OmacWorkspace` and
the shared bridge state.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `apps/web/app/[workspaceSlug]/(dashboard)/omac/page.tsx` | thin redirect to the cockpit engineering cabin for the retired OMAC entry path | Low. Own route. |
| `apps/web/package.json` | workspace dependency on `@multica/custom-omac` | Low. Dependency registration only. |
| `Dockerfile.web`, `Dockerfile.web.heap` | copy the custom package manifest during dependency resolution, and accept optional `NEXT_PUBLIC_OMAC_BRIDGE_URL` / `NEXT_PUBLIC_OMAC_BRIDGE_TOKEN` build args | Low. Build registration only. |
| `apps/web/next.config.ts` | `transpilePackages` entry for the custom package | Low. Build registration only. |
| `apps/web/app/globals.css` | Tailwind `@source` entry for the custom package | Low. Style scanning only. |
| `packages/core/diagnostics/diagnostic-context.ts` | `omac` workspace route pattern | Low. Diagnostic route registration only; keeps the legacy redirect path bucketable. |
| `packages/core/paths/spaces.ts` | `omac: "work"` mapping so the legacy redirect stays in the Work shell | Low. Space mapping only. |
| `apps/desktop/src/renderer/src/stores/tab-store.ts`, `apps/desktop/src/renderer/src/stores/tab-store.test.ts` | normalize the retired `/omac` tab path to `/cockpit?view=engineering`; regression test covers the legacy path | Low. Desktop tab-path normalization only. |
| `apps/desktop/package.json` | workspace dependency on `@multica/custom-omac` | Low. Dependency registration only. |
| `apps/desktop/src/renderer/src/globals.css` | Tailwind `@source` entry for the custom package | Low. Style scanning only. |

## packages/custom-requirements/cockpit (CUST-14, FDE workbench shell)

### MULT-90 FDE workbench shell and route convergence

`/cockpit` is now the shared FDE workbench shell with three peer workbenches:
`/cockpit/research` (调研工作台, default), `/cockpit/docs` (文档工作台) and
`/cockpit/dev` (研发工作台). The shell keeps one shared header with the
three-workbench switcher, a persistent project selector, a requirement
selector and a non-clickable five-stage progress rail; `?project=` is the
single project context (missing param restores the last accessible project or
stops at a select-project empty state without mounting workbench content) and
`?req=` selects a requirement from the shared project pool. Slices reuse the
MULT-92 lifecycle fields when present (`workbenchSlices`/`lifecycle`) and fall
back to the same derived rules from issue status; research shows candidates,
docs shows pending/analyzing standard requirements, dev shows analysis-passed,
direct-input and delivered requirements. Requirement detail is shared across
workbenches with context-specific actions; the retro dual-sign panel is
rendered only in the dev workbench during the retro stage, while other
workbenches show a read-only notice with a jump. Legacy `/cockpit?view=`,
`/omac`, `/delivery` (`?tab=requirements`) and `/requirements/new` normalize to
the new subpaths on web redirects and desktop tab-path sanitization; global
search no longer carries the retired cabin aliases.

Seams added for this shell:

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/paths/paths.ts` | `cockpitResearch` / `cockpitDocs` / `cockpitDev` / `cockpitWorkbench` path builders | Low. Path registration only. |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/page.tsx` | server redirect through `legacyCockpitRedirectTarget` (inherits `project`/`req`) | Low. Own route. |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/{research,docs,dev}/page.tsx` | one-line route wrappers rendering `CockpitPage` with the workbench prop | Low. Thin route adapters. |
| `apps/web/app/[workspaceSlug]/(dashboard)/{delivery,omac}/page.tsx`, `requirements/new/page.tsx` | server redirects to the canonical workbench path | Low. Own legacy routes. |
| `apps/desktop/src/renderer/src/routes.tsx` | `cockpit/research`, `cockpit/docs`, `cockpit/dev` child routes | Low. Thin route adapter. |
| `apps/desktop/src/renderer/src/stores/tab-store.ts` | `sanitizeTabPath` normalizes old `/cockpit`, `/omac`, `/delivery` and `/requirements/new` tabs to workbench subpaths | **Medium.** Existing persisted tab state passes through this normalizer. |
| `packages/views/search/use-root-model.ts` | `cockpit` search keywords updated to 调研/文档/研发工作台; retired dual-cabin aliases removed | Low. Search aliases only. |

The older CUST-14 notes below describe the P0/P1 data model services the shell
still composes (requirement projection, OMAC workspace, progress and detail
actions); the dual-cabin view preference and `?view=` switch are retired from
the UI.

### MULT-94 文档工作台四 Zone

`/cockpit/docs` renders `DocsWorkbench` (`packages/custom-requirements/cockpit/docs/`)
with four zones: 概览 (stage-doc category counts, 待分析/分析中 standard
requirements, G2–G5 to-dos and recent stage docs), 需求分析 (the docs slice
table, `补充需求/来源` standard-candidate creation, per-requirement G2→G5 gate
progression, PRD REQ-matrix and UED-slot previews, artifact selection/creation
and registration, and knowledge write-back), 阶段文档 (7-category filter, stage
doc creation in `03 阶段文档`, Markdown editing with comments/version history,
knowledge reference append) and 知识引用 (6 knowledge categories, OQ list,
entry create/edit). Artifacts and knowledge entries are stored in the project
knowledge-base docs created by CUST-15; gate decisions and artifact
registration go through the existing `POST /api/requirements/gate` and
`pipeline:artifact` root-issue comments, so no new table, migration, document
storage or review object is introduced. The analysis slice only includes
standard requirements in 待分析/分析中 (lightweight requirements are excluded),
and 已确认 knowledge status is only selectable manually in the entry form.
There are no upstream seams beyond the `cockpit-page.tsx` workbench branch
already registered under MULT-90; the shell now mounts `DocsWorkbench` for the
docs workbench even when the project has no requirements, because stage docs
and knowledge are project-level and the supplement form creates the first
requirement.

### Spec & UED Studio（规格工作室）

`/cockpit/docs` 的默认分区新增「规格工作室」（`cockpit/docs/spec-studio.tsx` +
`cockpit/docs/studio-model.ts`），原有四 Zone（概览 / 需求分析 / 阶段文档 / 知识引用）
全部保留。工作台两栏（左队列 240px + 主区，容器查询断点 812px；见「工作台两栏布局与容器宽度适配（VTX-431）」）：
左栏把 `02 业务知识` 的 BP/BR/TM/RL/PN 条目归并为
MOD/FLOW/RULE/CONST 只读引用资产（`[+ 引用]` 挂载为 Copilot 上下文）并列出
`03 阶段文档` 的 PRD/UED/契约文档；中栏在双屏联动 / 纯 PRD / 纯 UED / 覆盖率体检之间切换，
PRD 按结构化 REQ 块解析字段表、交互规则与验收标准，UED 依据字段控件与 `IF … -> …`
交互规则做实时校验、必填/数值/长度/文件格式检查、按钮置灰与编号逻辑标注，支持桌面/移动视口与
离线 HTML 演示包导出；覆盖率视图把上游规则与 REQ 引用矩阵比对并标红未覆盖、未知引用与待确认规则；
右栏 Copilot 快捷生成 PRD / UED / 状态机 / 覆盖率核验，产物卡片支持应用覆盖中栏、归档至
`03 阶段文档`、派生验收标准，自由指令走现有项目级 `POST /api/workbench/assistant`（`stageId=docs.spec`）。

- 所有持久化仍走既有 `useCreateDoc` / `useUpdateDoc`、`api.getDoc` 与
  `GET /api/projects/{id}/knowledge-base/changes`；没有新表、迁移、路由或存储对象。
- `cockpit/docs/studio-model.ts` 为纯模型（资产归并、结构化 PRD 解析/渲染、UED 校验求值、
  覆盖率、草稿生成、上游修订同步、HTML 导出），`cockpit/docs/spec-studio.tsx` 为三栏界面；
  `cockpit/docs/model.ts` 补充结构化知识点字段与变更记录解析，`api.ts`/`use-knowledge-base.ts`
  增加变更读取与工作室助手调用，`docs-workbench.tsx` 仅把 `studio` 作为默认 zone 挂载。
- 新增单测：`cockpit/docs/studio-model.test.ts`（17 条纯模型用例）与
  `cockpit/docs/docs-workbench.test.tsx` 的 Spec & UED Studio 集成用例（双屏校验、覆盖率、
  阈值编辑回流、草稿生成/应用/归档、Copilot 指令、上游波纹同步、知识库同步）。
- 无新增上游接缝（定制逻辑全部在 `packages/custom-requirements/cockpit/docs/`）。

### MULT-99 需求分析会话与 G2 范围确认卡

`/cockpit/docs` 需求分析 Zone 选中标准需求后自动创建/恢复分析会话：会话启动与对话写入需求
Issue 评论（`<!-- analysis:session requirement=... -->` 与 `role=user|assistant`），范围/排除项与
OQ/待确认知识处理写入结构化决定评论（`<!-- analysis:decision requirement=... -->`），G2 放行仍
调用现有 `POST /api/requirements/gate`（人工身份，`gateId=gate_2`，自动生成门禁备注）。分析包由
需求正文 `## 来源追溯` 与项目知识库目录装配，展示素材/关键知识/未决 OQ/相关阶段文档/范围与
排除项/缺口清单；缺口与引用可跳转阶段文档或知识分类。会话追问复用
`POST /api/workbench/assistant`（`stageId=docs.analysis`），服务端校验项目/需求可见性并投影有界
分析包上下文，助手不可用时返回明确不可用态且不伪造回复。G2 预检校验来源追溯、范围与排除项、
待确认知识/OQ 结论或显式豁免，未通过返回既有 409 `problems` 结构。无新增表、存储或路由。

- 前端：`cockpit/docs/analysis-model.ts`（解析/装配/预检/标记纯模型）、
  `cockpit/docs/analysis-session.tsx`（会话与确认卡）、`requirement-analysis.tsx` / `api.ts` /
  `docs-workbench.tsx` 挂载；`collab/chat.ts` 识别分析会话标记避免影响流程状态。
- 服务端：`server/internal/custom/workbench/analysis.go` 投影需求级分析包并扩展助手响应可选
  `scopeDraft`/`exclusionDraft`/`oqSuggestions`；`server/internal/custom/requirementmgmt/analysis.go`
  解析决定评论并提供 `G2RangeProblems`。
- 新增单测：`analysis-model.test.ts`、`docs-workbench.test.tsx` 会话/G2 用例、
  `server/internal/custom/workbench/analysis_test.go`、`server/internal/custom/requirementmgmt/analysis_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/requirement_flow.go` | G2 分支内加载项目知识库状态并调用 `requirementmgmt.G2RangeProblems` 追加预检 problems | Low. One conditional block inside the existing gate decision; G3–G5 unchanged. |

### MULT-100 G3 PRD 自动生成、自动登记产物与确认卡

G2 通过后的标准需求进入 G3 时，前端基于分析包与项目 `02 业务知识` 规则资产确定性生成
PRD 草稿（`cockpit/docs/prd-model.ts` 复用 `studio-model.ts` 的 `parsePrdSpec`/
`generatePrdDraft`/`renderSpecRequirement`），写入 `03 阶段文档` 的 `PRD` 分类，元信息头记录
项目、关联需求、文档类型、来源知识条目/规则 ID、上游 revision（如有）与生成方式（AI 草稿），
并自动在需求 Issue 写入 `pipeline:artifact stage=station_3 kind=prd` 登记评论；无需人工选择
文档或点击登记。G3 确认卡（`cockpit/docs/prd-confirmation.tsx`）展示 REQ 数量、AC 覆盖、
已确认 `BR-*` 规则覆盖、待确认/风险项、PRD 文档链接与 revision、相对上一版差异摘要；支持
`通过 G3 PRD 确认`（调用既有 `/api/requirements/gate`，`gateId=gate_3`，人工身份）、`继续修改`
（会话反馈 → 可审阅差异 → 基于最新 revision 应用，409 冲突时不覆盖人工编辑并重新生成差异）与
`自动修订`（最多 1 轮，补齐缺失验收标准与未覆盖已确认规则，未知引用保留给人工）。人直接编辑
PRD 文档后自动重算预检并刷新确认卡；无新增表、存储或路由。

- 前端：`cockpit/docs/prd-model.ts`（生成/预检/差异/修订/自动修订纯模型）、
  `cockpit/docs/prd-confirmation.tsx`（G3 确认卡）、`model.ts`（阶段文档元信息头可选
  `上游 revision` / `生成方式` 字段）、`requirement-analysis.tsx`（自动生成与登记、G3 卡挂载、
  文档编辑后刷新）、`copy.ts`、`index.ts`。
- 服务端：`server/internal/custom/requirementmgmt/prd.go` 提供 `G3PRDProblems`（在既有
  `PRDApprovalProblems` 基础上校验已确认 `BR-*` 规则覆盖与未知资产引用），G3 门禁在
  `requirement_flow.go` 中复用同一目录加载并调用它。
- 新增单测：`cockpit/docs/prd-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`
  自动生成/预检/直接编辑刷新/自动修订/继续修改与 409 冲突用例、
  `server/internal/custom/requirementmgmt/prd_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/requirement_flow.go` | 门禁入口在 G2/G3 时加载项目知识库状态与素材 ID；G3 文档校验改调 `requirementmgmt.G3PRDProblems`（内部先调用既有 `PRDApprovalProblems`） | Low. Extends the existing conditional catalog load and swaps one PRD check call; ordering/artifact checks unchanged. |

### MULT-101 G4 UED 自动生成、自动登记产物与确认卡

G3 通过后的标准需求进入 G4 时，前端基于当前 PRD 文档及其 revision 确定性生成 UED 交互稿
（`cockpit/docs/ued-model.ts` 复用 `studio-model.ts` 的 `parsePrdSpec`/`buildUedModel`/
`deriveAcceptance`/`generateUedDraft`），写入 `03 阶段文档` 的 `UED` 分类；元信息头记录项目、
关联需求、文档类型、来源知识条目/规则 ID、`来源 REQ`、上游 `PRD docId@revision` 与生成方式
（AI 草稿）。每个 PRD `REQ` 对应一个 `## REQ-xxx` UED 区块，含字段/控件规格、交互规则、
验收标准与 `正常/空状态/加载中/异常/边界` 状态覆盖（缺失态显式标注 `待补充` 或 `不适用+理由`），
结构可被现有 UED 槽预览复用。写入后自动追加 `pipeline:artifact stage=station_4 kind=ued`
评论登记产物。G4 确认卡（`cockpit/docs/ued-confirmation.tsx`）展示覆盖 REQ 数、状态覆盖、
待补充/不适用项、UED 文档链接与 revision、上游 PRD revision（PRD 修订后标出「上游已变更」
并提示重新生成/diff）、相对上一版差异摘要；支持 `通过 G4`（调用既有
`/api/requirements/gate`，`gateId=gate_4`，人工身份）、`继续修改`（会话反馈 → 可审阅差异 →
基于最新 revision 应用，409 冲突时不覆盖人工编辑并重新生成差异）与 `按最新 PRD 重新生成`
（生成待确认差异，不静默覆盖）。人直接编辑 UED 文档后自动重算预检并刷新确认卡。G4 预检在
客户端与服务端共用口径：覆盖全部 PRD REQ、字段/交互规则逐条对应、五类状态齐全或显式标注
不适用+理由、上游 PRD revision 与 UED 元信息头记录一致。无新增表、存储或路由。

- 前端：`cockpit/docs/ued-model.ts`（生成/解析/预检/差异/修订纯模型）、
  `cockpit/docs/ued-confirmation.tsx`（G4 确认卡）、`model.ts`（阶段文档元信息头可选
  `来源 REQ` 字段）、`requirement-analysis.tsx`（G3 后自动生成与登记、G4 卡挂载、文档编辑后
  刷新、会话修订与重新生成）、`copy.ts`、`index.ts`。
- 服务端：`server/internal/custom/requirementmgmt/ued.go` 提供 `G4UEDProblems`（对照当前 PRD
  校验 UED REQ/字段/交互/状态覆盖与上游 revision），G4 门禁在 `requirement_flow.go` 中加载
  PRD/UED 文档后调用它；PRD 缺失时给出预检问题。
- 新增单测：`cockpit/docs/ued-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`
  自动生成/预检/直接编辑刷新/继续修改与 409 冲突/上游过期重生成用例、
  `server/internal/custom/requirementmgmt/ued_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/requirement_flow.go` | G4 门禁分支捕获已加载的 PRD/UED 文档并调用 `requirementmgmt.G4UEDProblems` 追加预检 problems；缺少 PRD 产物时追加问题 | Low. Extends the existing GateDesign docs loop and adds one post-loop check; ordering/artifact/recording behavior unchanged. |

### MULT-102 G5 4A 架构影响、契约/ADR 生成、预检与交接清单

G4 通过后的标准需求进入 G5 时，前端基于已确认的 PRD/UED 确定性分析 4A 架构影响
（`cockpit/docs/g5-model.ts` 的 `analyzeArchitectureImpact`：业务/应用/数据/技术四维影响点、
`architectureChanged` 结论与依据），并生成契约与决策草稿（`契约与决策` 分类：接口/能力契约
输入/输出/错误/边界、数据模型、关键决策与 ADR、PRD/UED 覆盖映射，未确认规则/缺失项显式标注
待确认）。项目不存在 4A 架构基线且存在架构影响时自动新建包含四章的项目级 4A 架构草稿，并
自动登记 `pipeline:artifact stage=station_5 kind=architecture`；已有基线时仅生成受影响的章节
更新草稿（`buildArchitectureUpdate` 保留人工内容、按需求块插入/替换并记录上游需求/PRD/UED
revision 与插入位置），由人在确认卡应用后才写入并登记。契约草稿写入 `03 阶段文档` 并自动登记
`pipeline:artifact stage=station_5 kind=contract`。架构影响结论持久化在需求评论
`<!-- analysis:impact ... -->`，刷新后可恢复。G5 确认卡（`cockpit/docs/g5-confirmation.tsx`）
展示 PRD/UED/契约/4A 链接与 revision、REQ→契约/字段/交互/数据模型覆盖、4A 影响结论与更新
diff、待确认/风险项、契约 diff 与预检 problems；支持 `通过 G5`（调用既有
`/api/requirements/gate`，`gateId=gate_5`，传 `architectureChanged`，人工身份）、`继续修改`
（会话反馈 → 可审阅 diff → 409 冲突不覆盖人工编辑）与 `按最新 PRD/UED 重新生成契约`。G5 预检
校验产物已登记、PRD/UED/契约/4A 上游 revision 一致、契约覆盖全部 PRD REQ 与 UED 字段/交互、
数据模型字段与约束一致、架构变更时 4A 已记录 revision、未决 OQ/待确认知识有结论或显式豁免。
G5 通过后自动生成交接清单评论 `<!-- analysis:handoff ... -->`（REQ→AC 矩阵、UED 状态覆盖、
契约/数据模型/ADR 入口与 `docId@revision`、4A 引用、排除项/未覆盖项），既有 gate+artifact
标记不变，需求自动进入研发工作台「分析通过的需求」。无新增表、存储或路由。

- 前端：`cockpit/docs/g5-model.ts`（架构影响/基准草稿/更新/契约生成/解析/G5 预检/交接清单）、
  `cockpit/docs/g5-confirmation.tsx`（G5 确认卡）、`model.ts` 既有阶段文档元信息头复用、
  `requirement-analysis.tsx`（G4 后自动生成/登记契约与 4A、影响标记持久化、G5 卡挂载、G5 通过
  后写交接清单）、`copy.ts`、`index.ts`。
- 服务端：`server/internal/custom/requirementmgmt/g5.go` 提供 `G5ContractProblems`（契约覆盖/
  数据模型/上游 revision/4A revision）与 `G5KnowledgeProblems`（未决 OQ/待确认知识豁免），
  G5 门禁在 `requirement_flow.go` 中加载知识库状态并追加检查；产物登记与门禁记录沿用既有逻辑。
- 新增单测：`cockpit/docs/g5-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx` G5 用例、
  `server/internal/custom/requirementmgmt/g5_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/requirement_flow.go` | G5 分支加载项目知识库状态与调用 `G5KnowledgeProblems`；文档循环捕获 PRD/UED/契约/4A 并调用 `G5ContractProblems` 追加预检 problems | Low. Extends the existing catalog load/docs loop with one conditional G5 block; ordering/artifact/recording behavior unchanged. |

### MULT-104 文档工坊 MVP（周报/汇报、需求确认单、评审结论/决策记录）

`/cockpit/docs` 新增与需求分析并列的「文档工坊」Zone，不要求先选需求：提供三类 P0 模板
（阶段进展周报 / 里程碑汇报 → `阶段交流材料`；需求确认单 / 范围与排除确认 → `业务沟通材料`；
评审结论 / 决策记录 → `其他`），不提供调研成稿、会议纪要/会议总结入口或模板。流程为
「参数确认（受众/用途/内部或对外/篇幅/关联需求 0..n + 自动装配的依据来源）→ 大纲确认 → 正文生成 →
审阅与定稿」：上下文按模板有界装配项目知识（已确认条目、待确认条目、未决 `OQ-`）、关联需求与状态、
`03 阶段文档`（PRD/UED/契约/4A 等及 `docId@revision`）与素材，不整项目倾倒。生成文档写入项目
`03 阶段文档`，元信息头记录项目、关联需求、文档类型、模板、受众、用途、可见范围、来源知识条目、
依据素材、依据阶段文档 `docId@revision`、生成方式与文档状态（AI 草稿 / 待审 / 已定稿）；正文关键事实
附来源引用，未确认项标「待确认」，缺失数据留「待补充」不编造。人可通过现有文档编辑器/评论/版本历史
直接修改，也可提交对话修订意见：先生成行级差异预览，确认后基于最新 revision 应用，冲突时不覆盖
人工编辑并提示重新生成；定稿前自检缺失来源、未知来源、未确认项与对外版疑似内部敏感信息。状态由人
点击推进（AI 草稿 → 待审 → 已定稿），不套 G2–G5 门禁、不写 `pipeline:artifact` 标记。对话生成复用现有
项目级 `POST /api/workbench/assistant`（`stageId=docs.workshop`）；服务端仅在自定义 workbench 包内为
该 stageId 选择文档生成系统提示，仍使用原有项目知识库事实与 JSON 响应形状，无新增表、存储或上游接缝。
助手不可用（`available=false` 或请求失败）时显示明确不可用态，并填充本地模板大纲/正文草稿供人工编辑
后继续创建。已生成文档可从工坊列表与 `03 阶段文档` 打开恢复审阅。

- 前端：`cockpit/docs/workshop-model.ts`（模板/参数/上下文装配/元信息头与状态/本地草稿/自检/差异/
  助手消息纯模型）、`cockpit/docs/workshop.tsx`（文档工坊 Zone 与审阅定稿面板）、`api.ts`
  （`askWorkshopAssistant`）、`copy.ts`、`docs-workbench.tsx`（新增 Zone 挂载）、`index.ts`。
- 服务端：`server/internal/custom/workbench/workshop.go` 提供 `docs.workshop` 固定提示词选择，
  `assistant.go` 在项目分支按 stageId 选用提示词。
- 新增单测：`cockpit/docs/workshop-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`
  文档工坊完整流程/助手不可用手动创建/既有文档修订与冲突用例、
  `server/internal/custom/workbench/workshop_test.go`。

### MULT-93 调研工作台四 Zone

`/cockpit/research` now renders `ResearchWorkbench`
(`packages/custom-requirements/cockpit/research/`) instead of a placeholder:
概览 (counts and pending items from the knowledge-base catalog plus the
candidate slice), 素材 (list of `MAT-NNN` documents in `01 原始素材`, create
one, edit its `## 可检索文本`, upload attachments by appending an `## 附件`
section, see linked knowledge and ask the assistant), 知识 (six category tabs,
`### <ID> <标题>` entries add/edit via the server-owned
`POST /api/workbench/knowledge-entries` write endpoint, with persisted
structured fields, confirmation/unconfirmation/arbitration actions and Diff
from `GET /api/projects/{id}/knowledge-base/changes`, 已确认 still
human-only, open questions highlighted, jump-to-analysis link) and 需求产出
(candidate table, new candidate creates an issue with the `需求` label,
`来源:<source>` label, project ownership and standard/调研 requirement
properties, plus source trace, jump-to-analysis and shared
`RequirementDetail`). The right-hand assistant asks
`POST /api/workbench/assistant` with `{projectId, stageId, message}`; the
question and answer are recorded as doc comments anchored on the current
material/entry title, so the workbench never rewrites document bodies through
the assistant. Export/push of the confirmation sheet calls
`POST /api/projects/{id}/knowledge-base/confirmation-sheets` (server-rendered,
idempotent, archived in `04 复盘归档`). All persistence still uses the existing
doc/version/revision tables; no new route surface outside the custom
knowledgebase package, table or migration.

- `cockpit/research/model.ts` owns catalog parsing (`parseKnowledgeBase`),
  summary/open-question derivation, material and knowledge builders/parsers,
  attachment parsing, persisted structured fields/change parsing, candidate
  status/property mapping and trace comments. Rule/flow/constraint lenses read
  the persisted fields instead of regex-guessing prose.
- `cockpit/research/api.ts` owns `GET`/`POST /api/projects/{id}/knowledge-base`,
  `GET .../changes`, `POST .../confirmation-sheets`, the
  `POST /api/workbench/knowledge-entries` write call and the project-scoped
  assistant request; `use-knowledge-base.ts` fetches the catalog and
  auto-ensures it once when `exists=false`, and lazily loads changes keyed
  under the same project key so `refresh()` invalidates both.
- `server/internal/custom/workbench/project.go` extends the
  existing custom endpoint with a project branch: when `issueId` is absent and
  a `projectId` UUID is present, it checks project visibility through the
  handler's `ProjectGuard`, reads the project's parsed materials and knowledge
  entries via `knowledgebase.LoadCatalog`, builds a bounded project prompt and
  replies with the same `{available, reply}` shape; missing project returns
  404. Structured entry fields and attachment names are appended to the
  retrieved fact text; the material draft prompt also lists attachment names.
  Issue-scoped behavior is unchanged. No new upstream seam.
- `cockpit/cockpit-page.tsx` mounts `ResearchWorkbench` for the research
  workbench while keeping the shared header and retro notice; the docs workbench
  is mounted separately by MULT-94 and dev keeps its existing detail panel.

## packages/custom-requirements/cockpit (CUST-14, dual-cabin cockpit)

P0/P1 of the dual-cabin model: one workspace page at `/{slug}/cockpit` with a
five-stage rail (调研 / 分析 / 研发 / 发布 / 复盘), a per-browser cabin
preference (业务需求舱 / 研发蓝图舱, not an account role — the workspace member
model has no such split), and a header badge pairing the selected requirement's
Spec state with the latest linked blueprint version. No new table, backend
route or migration: the cockpit composes two existing read models.

- Business cabin: the delivery-control requirement projection
  (`useDeliveryRequirements` → `Requirement`) as a flat table. The projection
  gained additive `issueId` (issue UUID) and `statusKey` (raw workflow column
  key) fields so stage mapping and contract matching do not depend on edited
  status names; row click selects a requirement, the action opens the existing
  collaboration workbench via the navigation adapter. Each row also shows an
  aggregated progress percentage from child issue slices plus the linked
  contracts' contract tasks (`stage === "merge"` counts as done; no unit shows
  `—`).
- Requirement detail: selecting a row opens `RequirementDetail` beside the
  table. It reads the requirement's issue via `issueDetailOptions`, resolves
  the first `mention://doc/…` PRD link via `firstDocMention` +
  `docDetailOptions`, and builds the bounded `OmacRequirementContext`
  (`cockpit/requirement-context.ts`, `use-requirement-context.ts`) used both to
  seed the planner (the issue's `开放问题` section becomes
  `requirementContext.openQuestions` and enters the blueprint's blocked
  questions) and to display linked contract `openQuestions`/`conflicts`. The
  panel reuses existing issue comments (`issueTimelineOptions` +
  `useCreateComment`) for cross-role annotations, with per-comment “写回
  Issue” / “写回 PRD” actions that append the comment under a managed `##
  采纳的批注` section through `useUpdateIssue` (`description_base`) or
  `useUpdateDoc` (`baseRevision`) and are idempotent on retry.
- Engineering cabin: `OmacWorkspace` (extracted from `OmacConsolePage` in
  `packages/custom-omac`) over the shared `useOmacBridgeState` hook, so the
  cockpit owns contract state for the version badge and the embedded Wish
  Studio / five-stage board swap in without the console page header. Selecting
  a requirement prefills Wish Studio's existing `parentIssueId` field with the
  issue UUID, passes the requirement context into every `/api/wish/plan`
  request, and the chip names the linked requirement.
- Association key: the existing `ContractRecord.parentIssueId` (the contract's
  parent Epic), matched case-insensitively against either the requirement
  identifier or the issue UUID. Blueprint version = the latest linked
  contract's `version` (newest `createdAt`); Spec version is the requirement's
  existing Spec status label (`missing/draft/clarifying/finalized`), since no
  numeric Spec version exists in the data yet.
- Five-stage mapping: `cockpit/five-stage.ts` is the single mapping from
  unified workflow columns onto the five stages, with status-name and
  projection-group fallbacks. The existing delivery console keeps its own
  four-phase rail untouched in this step.
- `FIVE_STAGE_BY_STATUS` covers the legacy unified columns (the unifiedpipeline
  seed and archive server code were retired).
- `packages/custom-requirements` now depends on `@multica/custom-omac` (a
  custom→custom workspace dependency; `custom-omac` does not import
  `custom-requirements`, so the graph stays acyclic).
- Cabin preference is stored under `multica:cockpit:view` through
  `@multica/core/platform`'s `defaultStorage`; `?view=` / `?req=` deep-link the
  cabin and selected requirement and are mirrored back on change with
  `navigation.replace`.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/paths/paths.ts` | `cockpit()` workspace path builder | Low. Path registration only. |
| `packages/core/paths/route-icons.ts` | `cockpit` in `NavLabelKey`, `WorkspacePageKey` and `WORKSPACE_PAGES` (reusing the `Workflow` icon) | Low. Registry entries only. |
| `packages/core/paths/spaces.ts` | `cockpit: "work"` mapping so the Work panel renders on the route | Low. Space mapping only. |
| `packages/core/diagnostics/diagnostic-context.ts` | `cockpit` workspace route pattern | Low. Diagnostic route registration only. |
| `packages/views/search/use-root-model.ts` | `cockpit` search keywords (`cockpit`, `cabin`, `dual`, `双舱`, `协同台`, `业务需求舱`, `研发蓝图舱`) | Low. Search aliases only. |
| `packages/views/layout/panels/work-panel.tsx` | top-level cockpit `PanelLink` after OMAC, with `isPathWithin` | Low. Thin nav adapter; no custom logic. |
| `packages/views/layout/panels/work-panel.test.tsx` | cockpit sidebar href and active-state regression tests | Low. Test only. |
| `packages/views/locales/*/layout.json` | `nav.cockpit` in all 9 locales | Low. Locale registration only; parity test enforced. |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/page.tsx` | one-line route re-export of `CockpitPage` from `@multica/custom-requirements/cockpit` | Low. Thin adapter only. |
| `apps/desktop/src/renderer/src/routes.tsx`, `apps/desktop/src/renderer/src/routes.test.ts` | `cockpit` child route renders `CockpitPage`; regression test covers the path and its tab subject | Low. Thin route adapter over the custom package. |
| `apps/desktop/src/renderer/src/globals.css` | Tailwind `@source` entry for `packages/custom-requirements` | Low. Style scanning only. |

No other upstream seam was added: `OmacConsolePage` keeps its route and header
and now delegates to `OmacWorkspace`; `WishStudio` gained only optional
`initialParentIssueId` / `requirementContext` props, and `custom-omac` exports
the shared `useOmacBridgeState` hook, `OmacWorkspace`, and the
`OmacRequirementContext` / `RequirementQuestion` types for the cockpit.

### P2: orchestration, change circuit breaker, multimodal probe, dual archive, evidence cards

All P2 behavior stays inside `packages/custom-omac`, `packages/custom-requirements`
and the custom requirement helpers; no new upstream file or database
table/migration was added.

- **Wave swimlanes and drag/drop orchestration.** `blueprint-graph-layout.ts`
  derives one-based dependency waves (`BlueprintGraphWave`) from the same DAG
  layers; `blueprint-dag.tsx` renders wave lanes and lets a task node be dragged
  onto another task to add a prerequisite dependency. `addTaskDependency` /
  `dependencyCycleIfAdded` in `model.ts` reject unknown, duplicate, full or
  cyclic connections; `blueprint-editor.tsx` reports rejection as an alert.
- **Requirement change diff and circuit breaker.** `model.ts` adds deterministic
  `contentFingerprint`, `requirementSnapshot`, `RequirementSnapshot` on
  blueprints/contracts, `changeAck`, `requirementChangeState` and
  `affectedContractTasks`. `finalizeWishPlan` carries the snapshot and bumps the
  blueprint version when it changes; `server/http.ts` persists
  `sourceRequirement` on dispatch and exposes `POST
  /api/contracts/requirement/ack`; `bridge-client.ts` exposes
  `ackRequirementChange`. `workspace.tsx`, `stage-board.tsx` and `task-detail.tsx`
  show the changed issue/PRD/questions parts, suspend unfinished affected tasks
  (HITL disabled) and resume only after explicit acknowledgement.
- **Multimodal material parsing.** `server/attachment-parser.ts` extracts bounded
  text operators from raw/FlateDecode PDF streams and reads PNG/JPEG/WebP header
  dimensions. `server/planner.ts` sends `attachmentMaterials` (PDF text, image
  metadata, parse status) alongside `attachmentContents`; the prompt states that
  images have no extracted text and empty/unsupported materials must not be
  fabricated.
- **Repository impact probe.** `server/repo-probe.ts` performs a bounded
  workspace scan (file/byte/term/hit limits, binary skip) exposed at
  `POST /api/repo/probe` and through `OmacBridge.probeRepo`; `impact-probe.tsx`
  is mounted in Wish Studio and lists hits, lines and affected services.
- **Dual-confirmation, dual-artifact archive.** `archive-model.ts` adds
  `archiveConfirmations` (business: explicit marker or G8/G9; engineering:
  explicit marker or `archive_confirm`) and `buildDualArchiveDocs` producing
  separate business and engineering documents, with `ready` true only when both
  confirmations are signed. The server-side archive writer was retired with
  `unifiedpipeline`; the frontend model remains for legacy issues.
- **Video / sandbox evidence cards.** `evidence.ts` extracts and classifies
  http(s) URLs from acceptance evidence; `task-detail.tsx` renders video/sandbox/
  external links as cards with accessible labels.
- **Business-cabin delivery evidence.** `cockpit/model.ts`
  (`requirementDeliveryEvidence`) aggregates accepted task evidence from linked
  contracts through the `@multica/custom-omac/evidence` export;
  `requirement-detail.tsx` renders video/sandbox/link cards, the business
  acceptance handoff to the existing collaboration workbench, and the
  spec-changed banner driven by `requirementChangeSummary` against the live
  requirement context. `cockpit-page.tsx` shows the matching header pill and
  passes the live context and workbench navigation to the detail panel.
- **Retro dual-sign archive panel.** `retro-archive.tsx` renders the merged
  business-knowledge and engineering-practice panels when the selected
  requirement is in the retro stage, derives both signatures from root issue
  gate markers (`archiveConfirmations`), and records each side by posting the
  existing `/note` `pipeline:gate` marker comment (`dualConfirmationComment`)
  through the issue comment API. No new database table, migration or upstream
  seam was added for these cockpit integrations.

## server/internal/custom/knowledgebase (CUST-15, project knowledge base conventions)

MULT-91 implements section 5 of the FDE workbench Level 1 design: the
workspace knowledge-base tree `项目知识库/<项目名> (<projectId>)` with the four
fixed subfolders `01 原始素材` / `02 业务知识` / `03 阶段文档` / `04 复盘归档`, the
six business-knowledge documents (`业务流程`/`业务规则`/`业务术语`/`角色与职责`/
`业务痛点与目标`/`待确认问题`), and pure parsers/builders for the `MAT-NNN`,
`BP/BR/TM/RL/PN/OQ-NNN`, stage-doc and requirement-trace conventions. It adds
no table, migration, metadata store or alternate doc write path: document
bodies are parsed on demand, and all writes still go through the existing doc
API/CLI (optimistic lock / version history / selection comments unchanged).

`catalog.go` locates or explicitly ensures the folder tree and six base
knowledge docs idempotently inside one doc-tree-locked transaction; matching a
project folder parses the UUID suffix, so a renamed project still finds its
folder. `parse.go` parses material metadata (including `## 附件` links into
`attachments[]` and flags attachments whose `## 可检索文本` is missing/empty),
`### <ID> <标题>` knowledge entries (persisted optional structured fields
`条件/动作/例外`, `流程步骤/流程异常分支`, `约束类别/影响`, and confirmation/
arbitration metadata `确认人/确认时间/确认版本/裁决/裁决时间`), stage-doc
headers, requirement `## 来源追溯` sections and gate doc-revision markers
(`<!-- pipeline:doc-revision gate=<gate> doc=<docId> revision=<n> -->`, which
sits beside the existing `pipeline:gate` marker without changing its syntax).
`trace.go` derives the bidirectional requirement/material/knowledge trace graph
from parsed docs at read time.

`write.go` / `sheet.go` / `changes.go` implement the server-side knowledge
governance on the same doc tables (no new table, migration or metadata store):
`WriteEntries` validates and applies `upsert/confirm/unconfirm/deprecate/
arbitrate` inside one locked transaction, keeps confirmation/arbitration
human-only, rejects non-human edits to `已确认` entries, records who/when/which
source revision confirmed an entry, stores arbitration as structured fields
without appending to `内容`, and splits a category into `业务规则（N）` when the
next entry would exceed 60,000 characters. `WriteConfirmationSheet` renders the
confirmation sheet server-side and idempotently writes one stable-titled doc in
`04 复盘归档` (no date in the title). `LoadChanges` compares current entries
with the previous `doc_version` snapshot to report added/revised/unchanged and
changed fields. `ConfirmedEntriesPreserved` is the guard the generic doc write
path uses so non-human `PATCH /api/docs/{id}` / `POST /api/docs/{id}/edits`
cannot alter, remove or duplicate confirmed entries.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/project_knowledge_base.go` | thin adapter only: project visibility check (`requireProjectVisible`), transaction bridge for `knowledgebase.Ensure`, JSON responses | Low. Own file, no upstream counterpart. |
| `server/internal/handler/workbench_knowledge.go` | thin adapters only: membership/visibility checks, transaction bridge for `knowledgebase.WriteEntries` / `WriteConfirmationSheet`, JSON handlers for KB-04/05/06 | Low. Own file, no upstream counterpart. |
| `server/cmd/server/router.go` | route lines under `/api/projects/{id}`: `GET /knowledge-base`, `POST /knowledge-base`, `GET /knowledge-base/trace`, `GET /knowledge-base/changes`, `POST /knowledge-base/confirmation-sheets`; auth-only `POST /api/workbench/knowledge-entries` | Low. Registry shape; re-apply on merges touching the project/workbench routes. |
| `server/internal/handler/doc.go` | pre-check in `UpdateDoc` before the collab/transaction path for non-member content edits on knowledge docs, plus `403` mapping for the `commitDocWrite` guard error | **Medium.** In-body guard; upstream has no extension point. The one check only rejects when `knowledgebase.ConfirmedEntriesPreserved` fails, so non-knowledge docs are untouched. |
| `server/internal/handler/doc_collab.go` | `ConfirmedEntriesPreserved` guard in `commitDocWrite`, preview guard in `EditDoc`'s collab path, and `errConfirmedKnowledgeEntry` (`403` mapping) | **Medium.** In-body guard; re-apply after upstream merges touching doc write/collab. Non-knowledge docs always pass. |

### MULT-105 4A 架构基线生成与变更章节维护

文档工作台「文档工坊」新增「4A 架构基线」视图（不新增 Zone/路由），用于生成与维护项目级
`03 阶段文档` 下的 `4A 架构` 基线：固定四章（业务架构 / 应用架构 / 数据架构 / 技术架构），每章含
`现状 / 约束 / 关键决策 / 待确认缺口`，正文事实引用知识条目 ID 或 `docId@revision`，缺失内容显式标注
「待确认」，不编造系统/接口/数据。生成流程沿用「范围确认（受众、详略、纳入层级、关联需求、补充指令 +
自动装配依据来源）→ 大纲确认 → 正文生成 → 审阅定稿」，元信息头兼容 `03 阶段文档` 与 G5 的
`上游 revision` 检查（记录 `PRD docId@rev`、`UED docId@rev`、`契约 docId@rev`、`知识 docId@rev`、
`来源 REQ`、来源知识条目与生成方式），状态由人从 AI 草稿推进到待审与已定稿，不套 G2–G5 门禁、
不写 `pipeline:artifact`。增量维护：解析基线元信息头的 `上游 revision`，对比当前阶段文档（PRD/UED/
契约）revision、知识文档 revision 与 `knowledge-changes`、新增关联需求以及需求 Issue 评论中的 G5
架构影响标记（`analysis:impact`），列出新增/修改/删除项与受影响章节；生成修订时仅在受影响章节的托管
`### 变更记录（AI 草稿）` 块（`<!-- 4a:change chapter=... -->`）插入/替换内容并更新头字段，保留人工
编辑的章节正文，先展示行级 diff，人确认后基于最新 revision 写入新 revision，冲突时不覆盖人工修改。
知识/OQ 回写：根据变更、未确认知识/OQ 与助手建议生成待确认回写建议，人工勾选确认后才通过现有
知识文档更新写入 `02 业务知识`，保留原来源并标记新条目为 `待确认`，已确认知识冲突显式提示。
助手复用项目级 `POST /api/workbench/assistant`（`stageId=docs.architecture`），服务端仅在自定义
`workbench` 包内选择 4A 架构固定提示词，无新增表、存储或上游接缝。

- 前端（均在现有定制包 `packages/custom-requirements/cockpit/docs/` 内）：新增
  `architecture-model.ts`（上下文装配/大纲/本地草稿/元信息头与状态/四章解析/自检/助手消息/变更检测/
  增量修订 diff/知识回写建议）、`architecture-baseline.tsx`（4A 架构基线视图与审阅更新面板）、
  `architecture-model.test.ts`；修改 `workshop.tsx`（工坊内视图切换挂载）、`api.ts`
  （`askArchitectureAssistant`）、`copy.ts`、`index.ts`、`docs-workbench.test.tsx`。
- 服务端：修改 `server/internal/custom/workbench/workshop.go`、`workshop_test.go`（新增
  `docs.architecture` 固定提示词选择），未触碰上游文件。
- 新增单测：`cockpit/docs/architecture-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`
  MULT-105 用例（生成/助手降级/增量修订与冲突/知识回写）、`server/internal/custom/workbench/workshop_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/workbench/workshop.go` | 新增 `ArchitectureStageID` 与固定 4A 架构系统提示词，并在 `projectSystemPromptForStage` 增加一个分支 | Low. Own custom package; other stage prompts unchanged. |

### MULT-106 交付与沟通材料模板扩展（变更说明/方案汇报/手册 FAQ/验收交付/上线公告）

`03 阶段文档` 分类新增 `交付与培训`（前端 `STAGE_DOC_CATEGORIES` 与服务端
`knowledgebase.StageCategories` 同步更新，解析/筛选/新建/编辑与既有分类回归通过，旧文档不受影响）。
文档工坊在 P0 模板外新增五类 P1 模板：`变更说明与影响告知`（业务沟通材料）、`方案汇报材料`
（阶段交流材料）、`用户操作手册 / 培训材料 / FAQ`（交付与培训）、`验收清单 / 交付确认单`
（交付与培训）、`上线 / 交付公告`（业务沟通材料），不提供调研成稿/会议纪要/会议总结模板。
上下文按模板有界装配：`变更说明`读取阶段文档当前/上一版本内容生成 `docId@rev` 差异并携带范围/排除项；
`方案汇报`在对外版隐藏内部未决项与内部追踪号并显式提示；`用户手册`解析 PRD REQ/字段/交互并只引用
`BR/TM/BP` 知识，步骤标注 `REQ`/规则 ID；`验收清单`解析 PRD 验收标准矩阵并引用研发工作台契约任务的
真实交付证据链接与发布状态（不复制、不伪造证据）；`上线公告`只写范围/时间/影响/支持渠道，缺失事实
保持「待补充/待确认」。生成/修订/定稿、元信息头、来源标注、定稿前自检与版本历史沿用文档工坊底座，
不新增表、存储、路由或 G2–G5 门禁逻辑；研发/测试/发布证据仍归研发工作台，仅只读引用。服务端
`docs.workshop` 固定提示词补充 P1 模板的引用/脱敏/不编造约束，响应 JSON 形状不变。

- 前端（现有定制包内）：`cockpit/docs/model.ts`（分类扩展）、`workshop-model.ts`（五类模板/上下文
  装配/本地草稿/自检/助手消息）、`workshop.tsx`（模板卡、范围/排除项参数、阶段文档历史版本快照加载、
  上下文展示）、`copy.ts`、`docs-workbench.tsx` 与 `cockpit-page.tsx`（将项目需求池与研发工作台
  contracts 传入工坊，仅只读引用交付证据/发布事实）。
- 服务端：`server/internal/custom/knowledgebase/conventions.go` 新增 `交付与培训` 分类；
  `server/internal/custom/workbench/workshop.go` 固定提示词补充 P1 约束并更新测试。
- 新增/更新单测：`cockpit/docs/workshop-model.test.ts`（五类模板的上下文装配/生成/自检/差异/证据）、
  `cockpit/docs/model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`、
  `server/internal/custom/knowledgebase/delivery_category_test.go`、`server/internal/custom/workbench/workshop_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/knowledgebase/conventions.go` | `StageCategories` 新增 `StageCategoryDeliveryTraining = "交付与培训"` | Low. Own custom package; existing categories and parsing unchanged. |
| `server/internal/custom/workbench/workshop.go` | `docs.workshop` 固定系统提示词补充 P1 模板引用/脱敏/不编造约束 | Low. Own custom package; stage dispatch and JSON response shape unchanged. |

### MULT-107 多版本脱敏、自动起草与对外项目总结

文档工坊新增第三个视图「多版本与草稿」（`data-workshop-panel="variants"`，不新增路由/Zone），
并从同一母版派生 `对内版 / 客户版 / 精简汇报版`：各版本为独立 `03 阶段文档`，元信息头记录
`变体类型`、`来源母版 docId@revision`、受众、可见范围、依据阶段文档/归档与 `需求状态快照`，
保留独立 revision 与人工编辑。母版/依据文档 revision 或关联需求状态变化后，版本与草稿箱条目
显示「依据已变更」及原因；重新生成仅产出待应用差异，按最新 revision 写入，冲突时不覆盖人工修改，
并支持查看母版/版本差异。

对外版（`可见范围：对外`）定稿前执行脱敏检查：识别内部 Issue 标识（`MULT-*`）、内部风险/未决项、
内部评论/批注/人员信息、未确认知识/OQ 与 `待确认/待补充` 标注；可一键脱敏处理（移除相关内容并重置
`脱敏确认`），人工确认检查结果（写入 `脱敏确认：已确认`）后才允许从 `待审` 定稿为 `已定稿`。
内部版保留内部信息，但未确认知识/OQ 逐行标注 `待确认`，不得写成结论。

新增模板 `retro_summary`「对外项目总结 / 复盘摘要」：项目知识库目录解析补充 `04 复盘归档`
`archive_docs`（只读摘要），上下文只引用归档标题与 `docId@revision`、需求交付/发布事实，不复制
归档正文、不修改归档目录约定；缺失归档时明确标注缺口与「待补充」。模板按工坊既有参数→大纲→正文→
审阅→定稿流程生成，不套 G2–G5 门禁。

「按节奏起草」不新增后台调度器/队列/表：由人在面板点击「按节奏起草周报 / 阶段汇报」按需生成，
定时/事件触发复用现有多任务平台按需调用同一生成入口；草稿仅进入草稿箱（`AI 草稿`，不自动发送、
不自动定稿），元信息头记录起草节奏/生成方式，关联文档或需求事实变化时提示过期并支持查看差异后
一键更新。助手不可用时显示明确不可用态并回退本地确定性草稿；对话仍复用项目级
`POST /api/workbench/assistant`（`stageId=docs.workshop`），服务端仅在自定义 workbench 包内
补充对外项目总结与脱敏约束，无新增表、存储、路由或上游接缝。

- 前端（均在现有定制包 `packages/custom-requirements/cockpit/docs/` 内）：新增
  `variant-model.ts`（多版本生成/对外脱敏检查与处理/确认门禁/来源与依据过期检测/差异重建）、
  `variant-panel.tsx`（多版本生成、差异、草稿箱与按节奏起草）、`draft-model.ts`（节奏预设/
  草稿箱/过期刷新）、对应 `variant-model.test.ts`、`draft-model.test.ts`；修改 `model.ts`
  （解析 `archive_docs` 为 `archiveDocs`）、`workshop-model.ts`（新增 `retro_summary` 模板与
  归档引用/缺口/自检/助手消息、元信息头扩展、定稿门禁字段、`excludeStageDocIds`）、`workshop.tsx`
  （多版本面板挂载、来源展示、对外脱敏确认卡与定稿门禁）、`copy.ts`、`index.ts`、
  `docs-workbench.test.tsx`、`workshop-model.test.ts`。
- 服务端：修改 `server/internal/custom/workbench/workshop.go` 固定提示词补充对外脱敏与
  `04 复盘归档` 只读引用约束，并同步 `workshop_test.go` 断言。
- 新增/更新单测：`cockpit/docs/variant-model.test.ts`、`cockpit/docs/draft-model.test.ts`、
  `cockpit/docs/workshop-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx`、
  `server/internal/custom/workbench/workshop_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/workbench/workshop.go` | `docs.workshop` 固定系统提示词补充对外脱敏与对外项目总结/`04 复盘归档` 只读引用约束 | Low. Own custom package; stage dispatch and JSON response shape unchanged. |

## server/internal/custom/runfast (CUST-16, run context observability and aggregated context read)

MULT-117 adds two small, additive capabilities without touching prompt
assembly, skill materialization, worktree lifecycle, the database schema or
the UI:

- **Receipt observability.** `runfast.StablePrefixDigest` fingerprints the
  managed runtime brief with `sha256("runfast.stable_prefix.v1\x00" || brief)[:12]`
  and `StablePrefixBytes` reports its byte length. `runfast.WarmReuse` derives
  a five-value `warm_reuse` (`fallback_fresh` > `reused_session_workdir` >
  `reused_workdir` > `reused_session` > `cold`) from the existing launch facts
  `EnvReused`, `ResumedSession` and `FreshRetry`. Nothing here changes prompt
  content, reuse decisions or the worktree lifecycle (worktree mode still
  rebuilds its env root each run).
- **Aggregated context read.** `GET /api/issues/{id}/context` and
  `multica issue context <id>` return the issue, recent root comments, project
  and matched workflow step in one bounded response. `runfast` owns the pure
  field/limit parsing, UTF-8 truncation, 400-byte excerpt and 32 KiB total
  excerpt budget; the handler only loads rows through existing queries
  (`loadIssueForUser`, `ListRootCommentsForIssue`, `ListPinnedCommentsForIssue`,
  `issueworkflow.ForProject`) and writes JSON. Existing `issue get` and
  `comment list` behavior is unchanged.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/daemon/context_receipt.go` | additive `ContextReceipt` fields (`stable_prefix_sha256`, `stable_prefix_bytes`, `warm_reuse`), `contextReceiptInput.EnvReused`, and calls to `runfast.StablePrefixDigest` / `StablePrefixBytes` / `WarmReuse` in `buildContextReceipt` | Low. Additive wire fields; existing fields and semantics untouched. |
| `server/internal/handler/task_context_receipt.go` | additive fields on `contextReceipt`, `valid()` checks for sha length (≤32), non-negative bytes and `warm_reuse` enum (`runfast.IsValidWarmReuse`); empty values keep legacy receipts valid | Low. Additive struct/validation only; unknown fields still dropped as before. |
| `server/cmd/server/router.go` | one route line `r.Get("/context", h.GetIssueContext)` in the `/api/issues/{id}` group | Low. Registry shape; re-apply on merges touching issue routes. |
| `server/internal/daemon/daemon.go` | one line in the launch-site `contextReceiptInput` literal: `EnvReused: envReused` | **Medium.** Launch-point single-field pass-through of an existing local; re-apply on merges touching the receipt input assembly. |
| `server/internal/handler/issue_context.go` | new handler file (thin adapter: auth via `loadIssueForUser`, existing queries, calls `runfast` for DTO/truncation/budget) | Low. Own file, no upstream counterpart. |
| `server/cmd/multica/cmd_issue_context.go` | new CLI command file with its own `init()` registration on `issueCmd` | Low. Own file; `cmd_issue.go` untouched. |

### MULT-108 调研工作台：调研成稿与会议总结生成（归属调研工作台）

XHB 明确调研成稿 / 会议纪要与会议总结归调研工作台，文档工作台只引用不生产。
调研工作台新增「调研成稿 / 会议总结」视图（`cockpit/research` 内，不新增主导航层级或路由）：
提供 `调研成稿 / 调研报告` 与 `会议纪要 / 会议总结` 两类模板，参数确认（素材/受众/用途/是否对外/篇幅/
关联需求）→ 大纲 → 正文 → 人工修订/定稿；输出写入项目知识库 `03 阶段文档`（`03 阶段文档` 分类新增
`调研成稿`、`会议纪要`），元信息头记录文档类型、关联素材 `MAT-*`、素材来源版本 `MAT-xxx@rev`、关联需求、
来源知识条目、受众/用途/可见范围、文档状态（AI 草稿 / 待审 / 已定稿）与生成方式；人工修订与状态变更
走现有 doc API，保留 revision 与版本历史，无新增表或存储。

助手复用 `POST /api/workbench/assistant` 项目级调用（新增 `stageId=research.report|research.meeting`
固定提示词，只使用项目知识库与给定依据，不编造、缺失标待确认/待补充）；助手不可用时展示明确不可用态
并回退本地确定性草稿。定稿前自检标注缺失来源、未知引用、未确认知识与对外版内部敏感信息。
成稿中的 `待确认` 项与 `建议补充业务规则/术语/流程…` 行生成写回建议，必须人在调研工作台逐条确认后
才通过 `POST /api/workbench/knowledge-entries` 以 `待确认` 状态写回 `02 业务知识`/`OQ-`，不覆盖已确认
/已废弃条目，不自动设置 `已确认`。

文档工作台边界：不新增调研成稿 / 会议纪要 / 会议总结模板或生成入口（既有 9 个模板与边界回归通过）；
但文档工作台把研究成稿/会议纪要作为 `03 阶段文档` 引用来源展示（方案汇报/业务沟通/阶段汇报等模板
上下文纳入这两类，分析包背景按需求关联纳入），来源引用显示 `docId@revision` 且可点击打开阶段文档。

- 前端（均在现有定制包 `packages/custom-requirements/cockpit/` 内）：新增
  `research/deliverable-model.ts`（模板/参数/上下文装配/元信息头与状态/本地草稿/自检/助手消息/
  写回建议与冲突保护）、`research/research-deliverable.tsx`（成稿/会议总结面板）、
  `research/deliverable-model.test.ts`、`research/research-deliverable.test.tsx`；修改
  `research/model.ts`（解析 `stage_docs` 为 `stageDocs`）、`research/api.ts`
  （`askResearchDeliverableAssistant`）、`research/copy.ts`、`research/index.ts`、
  `research/research-workbench.tsx`（左栏新增成稿入口并挂载面板）；`docs/workshop-model.ts` 与
  `docs/architecture-model.ts` 将 `调研成稿`/`会议纪要` 纳入引用来源阶段文档分类；`docs/workshop.tsx`、
  `docs/architecture-baseline.tsx` 的来源阶段文档 `docId@revision` 可点击打开对应阶段文档；
  `docs/copy.ts`、`docs/docs-workbench.test.tsx`、`docs/analysis-model.test.ts`。
- 服务端：修改 `server/internal/custom/knowledgebase/conventions.go`（`StageCategories` 新增
  `调研成稿`/`会议纪要`）与 `server/internal/custom/workbench/workshop.go`（新增
  `research.report`/`research.meeting` 固定提示词并接入 `projectSystemPromptForStage`）；
  新增 `server/internal/custom/knowledgebase/research_category_test.go`，更新
  `server/internal/custom/workbench/workshop_test.go`。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/knowledgebase/conventions.go` | `StageCategories` 新增 `StageCategoryResearchReport = "调研成稿"` / `StageCategoryMeetingNotes = "会议纪要"` | Low. Own custom package; existing categories and parsing unchanged. |
| `server/internal/custom/workbench/workshop.go` | 新增 `ResearchReportStageID` / `ResearchMeetingStageID` 固定系统提示词与 stage dispatch；4A 架构提示词补充保留人工编辑说明 | Low. Own custom package; existing docs prompts/JSON shape unchanged. |

## server/internal/custom/linearflow + packages/custom-requirements/linear-flow (CUST-17, linear six-stage pipeline)

The linear R&D pipeline defined by Declarative config (`pipeline.yaml` embedded
by `linearflow`, optional external override via `MULTICA_LINEARFLOW_CONFIG_DIR`;
columns, handlers, instructions, confirm_before_advance, skippable, strict,
max_returns, next/back):
`需求池 → 待办 → 方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证 → 人工验收 → 待合并/批量发版`,
plus `阻塞/需介入` (`blocked`) and built-in `done` / `cancelled`.
`需求池` (`backlog`) is the parking column (`none` handler): issues parked there
start no run and can only route to `待办`. `待办` (`todo`) is queued work and
starts `FlowDesigner` on entry: its instructions are the design brief, it is
`strict` and advances straight to `方案确认` (`flow_design_review`); `方案设计`
(`flow_design`) stays as the fallback column that `方案确认` and later stages
bounce an issue back to for a fresh design run. Each other stage hands off to
one fixed handler: agent stages run `FlowDesigner` / `FlowDeveloper` /
`FlowReviewer` / `FlowTester` / `FlowMerger`; `方案确认`
(`flow_design_review`), `人工验收` (`flow_review`) and `阻塞/需介入` (`blocked`)
are handled by the workspace owner (`member`), and entry/terminal columns use
the `none` handler. `blocked` is the platform built-in status key and is marked
`member_exit: true`.
The web workbench starts a new dev issue on `待办` when the workflow lists it
(`devWorkflowStart`), while candidate requirements created from the research or
manual-entry dialogs start in `需求池` (`backlog`) when the workflow lists it.
No stage carries `confirm_before_advance` in the seed: every agent stage
(`方案设计`, `开发中`, `AI 代码自审`, `业务验证`, `待合并/批量发版`) advances
to the next stage on its own, while the flag stays editable per column. Agent
columns `todo`, `flow_design`, `flow_dev`, `flow_self_review`, `flow_test` and
`flow_merge` are `strict: true`; all except `todo` and `flow_design` carry
`max_returns: 3` (enforced by the workflow engine: at most 3 returns to
`back_status_key`, then the run must stop at `blocked`). `方案设计` itself has
no `back_status_key`/`max_returns` (a rejected design is re-run in `方案设计`
when `方案确认` bounces it back, and a breaker escalation moves it to
`blocked`), so it only advances or blocks. `待合并/批量发版` (`flow_merge`) routes
`back_status_key` to `开发中` (`flow_dev`) so a merge or CI failure returns to
the stage that can change code, and advances to `已完成` (`done`). `人工验收`
(`flow_review`) also routes `back_status_key` to `开发中` (`flow_dev`) so a
rejected business result sends the issue straight back to the developer.
`方案设计` and `待办` share the structured design brief
(`instructions/design.md`: range boundary, design/API contract, impact and
rollback, atomic dev checklist; no code edits or commits; a `<details>`
design-summary JSON at the end of the comment; stop and ask the owner when the
requirement is missing or contradictory). The manual gate columns carry their
own briefs instead: `方案确认` uses `instructions/design-review.md` (first human
gate: approve the core spec or bounce to `方案设计`), `人工验收` uses
`instructions/acceptance.md` (second human gate: sign off on the 《验收证据包》
or bounce to `开发中`), and `阻塞/需介入` uses `instructions/blocked.md` (exit
rules: resume to `开发中`, redo the design in `方案设计`, or cancel).
`开发中` (`flow_dev`) uses `instructions/dev.md`: implement the confirmed spec
on an isolated branch following repository `docs/branch-naming.md` (base
`origin/vertex-dev`, branch `<user.name 原样小写>/fea_<标识>`, commit prefix
`MULT-<编号> <type>(<scope>): <subject>` or `MULT-<编号> <type>: <subject>`),
never push directly to `vertex-dev`/main, run unit tests and lint, push the
task branch without opening a PR, and post a handoff comment with the remote
branch, latest commit hash, changed files and test/lint results; a fatal spec
flaw stops coding and bounces back to `方案设计`, and a repeated failing fix
(`{{max_returns}}` attempts, 3 by default) stops and moves to `阻塞/需介入` (`blocked`).
`AI 代码自审` (`flow_self_review`) uses `instructions/review.md`: pull the
latest remote task branch named in the comments and review it against the
confirmed spec on contract consistency, code quality and conventions, security
and dependency risks, and test coverage; report `【审查通过】` to advance to
`业务验证`, otherwise list blocking defects as file path + line + description +
suggestion and bounce back to `开发中`. It states its own circuit breaker
(【熔断机制】: repeated bounce of the same problem `{{max_returns}}` times → stop
bouncing and
move to `阻塞/需介入`), so `own_breaker: true` and the shared breaker line is
not appended to it.
`业务验证` (`flow_test`) uses `instructions/test.md`: pull the latest remote
task branch and run automated validation against the spec's acceptance criteria
(environment/build startup without error logs, E2E or API cases for happy paths
and edge cases), then post a structured `《验收证据包》` comment with test totals,
key screenshots/recordings or request/response summaries, and preview URLs when
available; report `【验证通过】` to advance to `人工验收`, otherwise write repro
steps, actual vs expected difference and error logs and bounce back to
`开发中`. It states its own circuit breaker (【熔断机制】: the same problem still
failing after fixes for `{{max_returns}}` times → stop bouncing and move to
`阻塞/需介入`), so
`own_breaker: true` skips the shared breaker line.
`待合并/批量发版` (`flow_merge`) uses `instructions/merge.md`: pull the latest
remote task branch named in the comments, check merge conflicts against the
default integration branch `origin/vertex-dev`, open a PR/MR whose title
contains the issue id targeting `vertex-dev` (unless the repository requires
another target), merge per repository workflow, delete the merged remote task
branch once CI passes, and post a merge summary with PR/MR link, merge commit
hash and changed files; unresolvable Git conflicts or a failing post-merge build
bounce back to `开发中` with conflict files and failure logs (no force push);
repository permission/workflow blocks move the issue to `阻塞/需介入` (`blocked`).
Agent prompts (`agents/*.md`) follow the same repository rules and role
boundaries: `FlowDesigner` is the design specialist (no dispatch/scheduling of
other agents or squads, no code edits or commits, escalate missing/conflicting
requirements or architecture/security risks to the human owner, move the issue
to `blocked` when human intervention is needed); `FlowDeveloper` works only on
the isolated task branch with `origin/vertex-dev` base and repo branch/commit
rules, never opens a PR, fixes review/QA feedback item by item with the latest
commit hash in comments, and stops retrying after the configured
`{{max_returns}}` failed attempts on the same
error to move the issue to `blocked`; `FlowReviewer` audits only (never edits
code or commits), posts review conclusion/evidence, lists defects as file path +
line + description + suggestion and bounces to `开发中`, moving to `blocked`
after `{{max_returns}}` repeated bounces; `FlowTester` validates in a real running environment,
posts the `《验收证据包》` with test totals, screenshots/recordings or
request/response summaries and preview URLs, never edits source, bounces
failures with repro steps and error logs, and moves to `blocked` after
`{{max_returns}}` repeated failures; `FlowMerger` checks conflicts against `origin/vertex-dev`,
opens a PR/MR targeting `vertex-dev`, deletes the merged task branch after CI
passes, bounces conflicts/build failures to `开发中` without force push, and
moves to `blocked` when repository permissions/rules block merging. Every agent
prompt ends with the shared collaboration contract
(`instructions/collaboration-contract.md`): comments are the handoff bus
(branch, latest commit hash and results posted explicitly), downstream agents
work from the latest remote task-branch commit named in the comments, branch
and commit rules follow `docs/branch-naming.md` with `origin/vertex-dev` as the
default integration branch, only `@FlowDeveloper` pushes business code and only
`@FlowMerger` creates PRs/touches integration branches, and `{{max_returns}}` consecutive
bounces/errors in one stage stop automation and move the issue to
`阻塞/需介入` (`blocked`) for the human owner. The shared circuit breaker
(`workflow.circuit_breaker_rule`) is appended to every status with
`max_returns > 0` and `own_breaker: false`: `flow_dev` and
`flow_merge` (the agent stages with a back route and no built-in breaker text in their
instructions). `阻塞/需介入` states the same breaker rule in its own
instructions file and status description. All breaker counts are written as the
`{{max_returns}}` placeholder: column instructions and the appended breaker use
that column's `max_returns`; agent prompts, the collaboration contract, status
descriptions and legacy briefs use the workflow's largest column value (a column
with `max_returns: 0` falls back to it too).
No stage is `skippable` in the default seed (every gate runs; the flag stays
editable per column in the
workflow editor. Status keys are `backlog`, `todo`, `flow_design`, `flow_design_review`, `flow_dev`, `flow_self_review`, `flow_test`,
`flow_review`, `flow_merge`, `blocked`, `done`, `cancelled`. The declaration sets
`ReuseNamedStatuses`, so a workspace that already has an active status with the
same name (for example `开发中` under `station_7`) keeps that status and the
declaration's initial/next/back routing is remapped onto the resolved keys
(`flow_dev` becomes `station_7` on such workspaces).

New workspaces seed it inside the creation transaction (after the requirement
defaults): the `线性研发流水线` workflow, five `Flow*` agents grouped under the
`线性研发小队` squad (leader `FlowDesigner`), and its statuses, with no project
created. The squad is a workspace roster only (name/description/leader/members),
created by the seed; it does not participate in workflow dispatch or
scheduling. The squad's members carry role labels matching their stages:
`FlowDesigner` `leader` (the squad leader), `FlowDeveloper` `developer`,
`FlowReviewer` `reviewer`, `FlowTester` `qa`, `FlowMerger` `merger`. Seeding
fills a blank role on an existing squad member from the declaration while
keeping a role a person already set. Existing workspaces get it through `go run ./cmd/backfill_linear_pipeline`
(idempotent: existing workflows, agents, squads, statuses are kept). The
backfill upgrades a legacy-six-stage `线性研发流水线` workflow in place when it
lacks current stage keys (same workflow id), or when its steps still carry the
earlier short work summaries as handoff instructions instead of the dedicated
stage briefs, and — because `RestoreArchivedStatuses` is set — reactivates
archived statuses that still own the pipeline's keys (`flow_design`,
`flow_design_review`, `flow_test`, …) under the declared name, description,
category and color. `RefreshStatusDescriptions` also refreshes the description
of existing non-system statuses under the declared keys to the declared copy
while keeping a member-set name. On the
issue page, `LinearFlowBar` shows the current stage and offers the confirm/skip
move when the issue's project is bound to a non-default workflow.
`pipeline.Validate` mirrors the workflow engine's rules before seeding: fixed
statuses `todo`/`done`/`cancelled` are required, `backlog`/`blocked` are
optional and only their positions are fixed (head `backlog → todo`; tail
`blocked → done → cancelled`); terminal (`done`/`closed`) and parked `backlog`
columns cannot hand off; `max_returns` is bounded 0–20 and requires a `blocked`
column; `{{status:<key>}}` references in instructions must name a pipeline
column; and a person-handled column without `member_exit` must be a gate
between AI stages (or the first column). The `linearflow` loader exposes YAML
`strict` and `max_returns` on each status, appends the shared
`workflow.circuit_breaker_rule` only to columns with `max_returns > 0` and
`own_breaker: false`, and substitutes the `{{human_owner}}` / `{{max_returns}}`
placeholders in every configured text (per-column counts for column
instructions and the appended breaker, the workflow maximum elsewhere).

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/linearflow/{seed,backfill,command,config}.go` | Custom package: config loading/validation (`strict`/`max_returns`), declaration (`ReuseNamedStatuses`, `RestoreArchivedStatuses`, one `线性研发小队` squad roster of the five agents), `Ensure`, `Upgrade` (rewrite legacy stage set in place), per-workspace backfill with archived-status restore, `RunBackfillCommand` | Low. Own custom package; seeds only missing rows and validates before writing. |
| `server/cmd/backfill_linear_pipeline/main.go` | New command entry over `linearflow.RunBackfillCommand` | Low. Own command; nothing upstream imports it. |
| `Dockerfile` | Add `./cmd/backfill_linear_pipeline` to the Go build list and copy the binary into the runtime image | Low. Build list/COPY lines only; re-apply on merges touching the Dockerfile binary list. |
| `server/internal/custom/pipeline/declaration.go` | `ExecutorNone` constant; `Column.ConfirmBeforeAdvance` / `Skippable` / `MemberExit` / `Strict` / `MaxReturns` fields; `Agent.Role` squad role label; `Declaration.ReuseNamedStatuses` / `RestoreArchivedStatuses` / `Squads`; project seeding fields removed | Low. Additive fields on the custom pipeline declaration. |
| `server/internal/custom/pipeline/validate.go` | Accept `ExecutorNone`; reject confirmation on non-agent/squad columns, skippable terminal columns, handoff on terminal/parked `backlog` columns, missing/out-of-order fixed statuses (`todo`/`done`/`cancelled` required; `backlog`/`blocked` optional with fixed positions), `max_returns` outside 0–20 or without a `blocked` column, and `{{status:<key>}}` references to unknown columns | Low. Only tightens validation for declarations; mirrors `issueworkflow` rules without importing upstream packages. |
| `server/internal/custom/pipeline/seed.go` | `StoredStep`/`encodeSteps` carry `confirm_before_advance`, `skippable`, `strict` and `max_returns`; `resolveHandler` maps `ExecutorNone` to handler `none`; `ensureStatuses` returns resolved keys, restores archived statuses on opt-in, and `ensureWorkflow`/`encodeSteps` remap initial, next and back routes when `ReuseNamedStatuses` matches an existing status by name; `ensureSquadMembers` seeds declared member roles and fills a blank role on a seated member via `UpdateSquadMemberRole` while keeping a person-set role; `Upgrade` rewrites an older workflow in place; seeds declared standalone squads (`Declaration.Squads`); `ensureAgents` seeds declared agents with `permission_mode: public_to` and an idempotent workspace `agent_invocation_target` row (and upgrades an existing owner-seeded `private` agent of the same name/owner, never a member's own agent), so every workspace member can dispatch pipeline agents; no project is created or bound | Low. Additive JSON fields; existing declarations encode as before; reuse/restore/upgrade paths only run for declarations that opt in. |
| `server/internal/custom/linearflow/config.go` + `config/default/{pipeline.yaml,agents/*.md,instructions/*.md}` | YAML `strict`/`max_returns` fields mapped to `pipeline.Column`; shared `workflow.circuit_breaker_rule` appended only when `max_returns > 0 && !own_breaker`; `{{human_owner}}`/`{{max_returns}}` placeholders substituted at load (per-column count for column instructions and the appended breaker, workflow max elsewhere); default seed uses `blocked` (platform built-in), strict routing with `max_returns: 3` on the returning agent stages (no return route on `flow_design`), dedicated gate briefs `instructions/{design-review,acceptance,blocked}.md` for the manual gates, no `skippable` stage, repo-aligned branch/commit/PR rules (`origin/vertex-dev`, `docs/branch-naming.md`, `MULT-<编号>` commits), no invented protocol markers; squad documented as a seed-only roster | Low. Own custom package; defaults are data, external overrides still replace them wholesale. |
| `server/internal/issueworkflow/issueworkflow.go` | Additive optional `Step`/`storedStep` fields (`confirm_before_advance`, `skippable`), decode/encode round-trip, `NormalizeHandoff` clears confirmation off agent/squad columns, `Validate`/`ValidateHandoff` reject confirmation on non-agent columns and skippable terminal statuses; legacy step-command briefs tell a confirm stage to hold the issue | **Medium.** Touches upstream workflow engine structs and validation; edits are additive and JSON round-trip is covered by `TestEncodeStepsRoundTripsStageFlags`. Re-apply on merges touching `issueworkflow`. |
| `server/internal/issueworkflow/statusmap.go` | Status map entries note confirmation/skip; current confirm stage adds a "do not move the issue" instruction | Low. Additive brief lines only for steps carrying the new flags. |
| `server/internal/handler/issue_workflow.go` | New optional `confirm_before_advance` / `skippable` payload/input fields mapped in `stepToPayload`, `payloadToStep`, `resolveStepInputs` | Low. Additive fields; omitted fields stay false. |
| `server/internal/handler/linear_pipeline_seed.go` | New thin handler adapter calling `linearflow.Ensure` | Low. Own file. |
| `server/internal/handler/workspace.go` | One `if !h.seedLinearPipeline(...)` call after `seedRequirementDefaults` in `CreateWorkspace` | Low. Registry-style call; re-apply on merges touching workspace creation seeding. |
| `packages/core/types/issue-workflow.ts` | Optional `confirm_before_advance` / `skippable` on `IssueWorkflowStep` and `SetWorkflowHandoffRequest` | Low. Additive optional fields. |
| `packages/core/api/schemas.ts` | Optional boolean fields in `IssueWorkflowStepSchema` | Low. Additive; older servers omit them. |
| `packages/views/workflows/handoff-form.tsx` | Editor checkboxes for confirmation/skip, `savedHandoff`/`sameStep`/save payload/brief preview pass the flags through | Low. Additive editing controls; existing handoffs without flags behave as before. |
| `packages/views/workflows/workflow-editor-page.tsx` | Draft `Handoff` type, `draftFrom`, `hasHandoff` and full-save payload carry the flags | Low. Additive field passthrough. |
| `packages/views/locales/*/issues.json` (all 9 locales) | `workflows.handoff.{confirm_before_advance,confirm_before_advance_hint,skippable,skippable_hint}` copy | Low. Additive i18n keys. |
| `packages/custom-requirements/collab/workflow.ts` | Treat `flow_*` stage keys like legacy `stage_*` keys so person-handled pipeline stages render as stage cards; the workspace's first non-default workflow is the fallback flow | Low. Own custom package; Default is never used as a fallback. |
| `packages/custom-requirements/linear-flow/{model,model.test,linear-flow-panel,copy,index}.ts(x)` | New custom files: stage plan model, confirm/skip bar with Chinese copy constants, tests. **Removed 2026-12-25 (VTX-315):** the stage bar was merged into the shared workflow bar (`packages/views/workflows/issue-workflow-bar.tsx`), whose stage plan lives in `packages/core/issue-workflows/stage-plan.ts`. `pipeline-nodes.ts` stays. | Low. Own custom package. |
| `packages/custom-requirements/linear-flow/pipeline-nodes.ts` + `cockpit/{workbench-model,lifecycle,five-stage,workflow-stages,dev/model,docs/split-tree-model,docs/copy}.ts` + `pipeline-console/copy.ts` + `server/pipeline-console/{fixture,demo}.ts` | Linear node model and consumers aligned to the real 12 status keys (`backlog`, `todo`, `flow_design`, `flow_design_review`, `flow_dev`, `flow_self_review`, `flow_test`, `flow_review`, `flow_merge`, `blocked`, `done`, `cancelled`), manual-gate classification via `handler.type === "member"`/`manualGate`, and `blocked` as the only blocked key; legacy stage keys remain only in legacy tables for older workspaces | Low. Own custom package; status-key copy/fixtures and tests updated with the model. |
| `packages/core/issue-workflows/stage-plan.ts`, `packages/views/workflows/issue-workflow-bar.tsx` | `planWorkflowStage` offers the skip action for a skippable next stage even when the current stage advances on its own (`advance` may be null); the bar renders the skip button without an advance button | Low. Fixes `skippable` being dead in config-driven pipelines where agent stages auto-advance; re-apply on merges touching the workflow bar. |
| `packages/custom-requirements/package.json` | Export `./linear-flow` — removed 2026-12-25 (VTX-315) with the stage bar. | Low. Registry line. |
| `apps/web/app/[workspaceSlug]/(dashboard)/issues/[id]/page.tsx` | Mount `<LinearFlowBar issueId={id} />` next to `RequirementCoveragePanel` — mount removed 2026-12-25 (VTX-315); the workflow bar inside `IssueDetail` now shows the stage action. | Low. Thin mount point; the bar renders nothing outside a custom workflow. |

## 工作流无 `todo` 时的起始状态兜底（自定义流水线）

自定义流水线（如 `线性研发流水线`）的状态由 `pipeline` 包直接写入，
不经过 `issueworkflow.Validate`，因此工作流可以不含 `todo`。原实现假定所有工作流都保留
`todo`：创建 Issue 弹窗会把不允许的状态重置为 `todo`，后端未传状态时也默认 `todo`，
项目迁移的 `MoveTarget` 同样兜底 `todo`，导致提交被拒并返回
`status "todo" is not part of this project's workflow ...`。

修复为「起始状态优先取工作流配置的 `initial_status_key`，否则取 `todo`（若列出），
再否则取工作流首个状态；工作流未知/为空时回落 `todo`」：

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/issueworkflow/issueworkflow.go` | Additive `Definition.InitialStatusKey` (decoded from the stored `issue_workflow.initial_status_key` column, only trusted when the key exists in the steps); `Definition.DefaultStatus()` returns the configured initial column, else `todo` (if listed), else the first step; `MoveTarget` fallback uses `DefaultStatus()` | **Medium.** Upstream workflow engine structs/helper used by create/move paths; edits are additive. Covered by `TestDefaultStatusPrefersTheConfiguredInitialColumn` and `TestDecodeCarriesTheInitialStatusKey`. Re-apply on merges touching `issueworkflow`. |
| `server/internal/handler/issue.go` | `CreateIssue` without an explicit status always starts the issue on the effective workflow's `DefaultStatus()` (configured initial column first) and re-runs workflow validation; explicit statuses keep their existing validation | **Medium.** Inside upstream `CreateIssue` body; explicit invalid statuses are still rejected. Covered by `TestCreateIssueWithoutStatusStartsOnTheWorkflowFirstStatus` and `TestCreateIssueWithoutStatusStartsOnTheConfiguredInitialStatus`. |
| `server/internal/service/issue.go` | `createOnce` fallback status changed from `todo` to `def.DefaultStatus()` | Low. Same helper, now honors the configured initial column for non-handler creation paths (autopilot/channel/task). |
| `packages/core/issue-workflows/queries.ts`、`packages/core/issue-workflows/index.ts` | 新增导出 `workflowStartStatus(workflow)`（首列，未知/空回落 `todo`） | Low. Pure helper, additive export. |
| `packages/views/modals/create-issue.tsx` | 状态兜底、工作流切换重置与状态字段默认隐藏判断改用 `workflowStartStatus(createWorkflow)` | Low. Only changes the fallback when a workflow rejects the current status; ordinary workflows starting at `todo` keep behavior. |
| `packages/core/issue-workflows/queries.test.ts`、`packages/views/modals/create-issue.test.tsx` | 覆盖无 `todo` 工作流的起始状态与创建提交 | Low. Tests only. |

## 需求管理 P2：L0→L1 拆分、门禁状态同步与 GWT 可追溯（MULT-149）

`server/internal/custom/requirementmgmt` 新增 P2 纯模型与校验：

- `p2_level_split.go`：新增「需求层级」属性（L0 包需求 / L1 Feature/Story / L2 Task），L0→L1 拆分硬规则（INVEST 可独立验收+可独立交付、禁止按前端/后端/数据库等技术层拆分、NFR 六项前移到 L0 且 L1 继承标注受影响质量属性），G2 拆分签认项与 `G2SplitPackageProblems`。
- `p2_channel.go`：按需求类型/标签自动选择标准/轻量通道；轻量通道跳过 G2/G5，仅保留 `gate_4` 合并一次人工确认（覆盖 G3/G4）；轻量合并设计稿模板与内嵌契约字段自动校验；`PlanGateSync` 计算门禁通过后的根/子 Issue 状态同步（标准 G2–G4 → `gate_2…gate_4`，G5 根 `gate_5` / L1 → `station_6`；轻量合并确认 → `station_7`）。
- `p2_gwt.go`：解析可验证 Given-When-Then 条目；校验 L2 任务卡必须引用 L1 GWT 与当前契约版本，并提供 G8 前未覆盖 GWT 清单。
- `packages/custom-requirements/cockpit/docs/{split-model,gwt-model}.ts` 及单测：与后端一致的纯前端模型并导出到 `cockpit/docs/index.ts`。
- `packages/custom-requirements/workflow-stages.ts`：标准通道 `station_2` 与轻量通道 `station_1` 补充拆分/合并设计稿 instructions，G2 清单补充拆分清单、INVEST、NFR 继承签认项。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/requirementmgmt/p2_{level_split,channel,gwt}.go` | 新增 P2 纯模型：需求层级与拆分校验、双通道门禁/同步计划、GWT 追溯与未覆盖清单 | Low. Own custom package; additive files. |
| `server/internal/custom/requirementmgmt/seed.go` | 新增「需求层级」属性种子（L0/L1/L2 固定 option id） | Low. Additive property seed; idempotent seeding unchanged. |
| `server/internal/custom/requirementmgmt/p2_*_test.go`、`seed_test.go` | 新增 P2 单测并更新属性种子断言 | Low. Tests only. |
| `server/internal/handler/requirement_flow.go` | Gate decision 接入通道门禁规则（轻量仅 `gate_4` 合并确认）、轻量合并设计稿校验、G2 拆分包预检，以及通过后按 `PlanGateSync` 同步根/子 Issue 状态并在响应返回 `statusSync` | **Medium.** Upstream handler body seam; gate handler 仍为 member（`RequireHumanActor`），标准 G2→G5 顺序不变。Re-apply on merges touching `requirement_flow.go`. |
| `packages/custom-requirements/cockpit/docs/{split-model,gwt-model}.ts`、`*.test.ts`、`index.ts` | 新增前端纯模型、单测与导出 | Low. Own custom package. |
| `packages/custom-requirements/workflow-stages.ts` | G2 清单与双通道拆分 instructions 补齐 | Low. Additive copy/config in own custom package. |

## 需求管理 P3：AI 优先入口、分流器与 G1–G9 DoR 预检（MULT-150）

`server/internal/custom/requirementmgmt` 新增 P3 纯模型与规则（不新增表、不做历史迁移，测试不依赖外部 LLM）：

- `p3_intake.go`：AI 可用/降级契约（降级态不返回草稿或通道结论）、四信号分流器（影响面 / 数据模型或外部契约 / 是否需要 UED / 风险等级；不确定默认标准通道并给出「按轻量处理」建议，人工可覆盖一次）、自然语言输入生成 L0 与 L1 Story 草稿（缺失字段一律标「待确认」）、自动选项目/标签/通道、逐字段澄清。
- `p3_precheck.go`：G1–G9 DoR 预检报告（通过/缺项/风险/争议 + 证据链接）；签认界面仅返回缺项与争议项；一键澄清补稿并重算预检，不改门禁 handler 的 member 限制。
- `p3_metrics.go`：打回原因结构化标记（`analysis:return categories=`）与门禁度量（耗时、打回率、缺项类型分布），沿用时间线评论，不新增存储。
- `p3_lightweight.go`：轻量通道端到端计划与校验，只使用既有状态脊柱（`todo → station_1 → gate_4 → station_7 → station_8 → gate_8 → station_9 → archive_confirm`），到上线人工签认 2 次 + 澄清 1 次 ≤ 3 次。
- `packages/custom-requirements/cockpit/p3/`：统一 AI 入口面板、DoR 预检/澄清/打回/度量面板与客户端纯模型、API 解析和单测；由 cockpit 页面与需求分析/研发门禁区域挂载。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/requirementmgmt/p3_{intake,precheck,metrics,lightweight}.go` | 新增 P3 纯模型与规则、降级态契约、门禁预检与度量 | Low. Own custom package; additive files. |
| `server/internal/custom/requirementmgmt/p3_test.go` | 新增分流器、草稿/澄清、G1–G9 预检与降级态、结构化打回与度量、轻量通道预算单测 | Low. Tests only. |
| `server/internal/handler/requirement_p3.go` | 新建薄适配器：成员/项目校验与时间线/文档装载，全部决策委托 requirementmgmt；预检/打回/指标接口不放行门禁；MULT-276 预检补充回读 `KnowledgeEntries`/`ReadGateDecisions`，并把请求中的 `disputed` 项以 `pipeline:gate-disputed` `/note` marker 幂等落库供签认校验 | Low. Own file, mirrors `requirement_flow.go`. |
| `server/cmd/server/router.go` | 认证组新增 7 行路由（`channel-route` / `intake-draft` / `intake-clarify` / `gate-precheck` / `gate-decision` / `return-reason` / `gate-metrics`），均走 `RequireHumanActor` 且 handler 自校验成员 | Low. Registry shape. |
| `packages/custom-requirements/cockpit/p3/*` | 统一入口/预检/打回/度量面板、API 适配与纯模型单测/组件测试 | Low. Own custom package. |
| `packages/custom-requirements/cockpit/{cockpit-page.tsx,index.ts,docs/requirement-analysis.tsx,dev/dev-workbench.tsx}` | 挂载统一 AI 入口按钮与门禁预检面板（定制包内部改动） | Low. Custom package only. |

## 文档工作台 Epic 拆分：AI 生成 L1 建议 + G2 确认清单 + 一键创建子 Issue（MULT-159）

- `server/internal/custom/workbench/{analysis.go,analysis_split.go,assistant.go}`：`docs.analysis` 固定提示词新增 `splitSuggestions` 输出契约；服务端按垂直切片规则（INVEST、禁止技术层拆分、继承 NFR 六项受影响质量属性）与来源可追溯（素材/知识 ID 必须存在于分析包）校验，只返回有效建议并把被拒原因放进 `splitProblems`。
- `server/internal/custom/requirementmgmt/p2_split_create.go`：拆分项校验（含来源与标题唯一）、L1 子 Issue 描述渲染与 L0 拆分包确认评论；`SplitChildrenIdempotencyKey` 用去空白小写标题做重复创建匹配。
- `server/internal/handler/requirement_split.go`：`POST /api/requirements/split-children` 薄适配器，解析工作区「需求」标签与「需求层级」L1 选项，按标题幂等批量创建 L1 子 Issue（父子关系、标签、属性、可选 `gate_2`），并补写拆分包确认评论。
- `packages/custom-requirements/cockpit/docs/{split-model.ts,analysis-model.ts,analysis-session.tsx,requirement-analysis.tsx,api.ts,copy.ts}`：拆分建议解析/草稿校验/批量创建响应解析；G2 确认卡展示可编辑拆分清单（未确认标注 AI 建议）、确认后写入时间线标记并一键创建 L1 子 Issue。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/requirement_split.go` | 新建薄适配器：成员/项目/标签校验，批量创建 L1 子 Issue 并幂等返回已有子项；规则与文案在 requirementmgmt | Low. Own file, mirrors `requirement_flow.go`. |
| `server/cmd/server/router.go` | 认证组新增一行路由 `POST /api/requirements/split-children`（`RequireHumanActor`，handler 自校验成员） | Low. Registry shape. |
| `server/internal/custom/workbench/{analysis.go,analysis_split.go,assistant.go}`、`server/internal/custom/requirementmgmt/{p2_level_split.go,p2_split_create.go}` | 拆分建议提示词、服务端校验、拆分确认文案与创建契约 | Low. Own custom packages; additive. |
| `packages/custom-requirements/cockpit/docs/{split-model,analysis-model,analysis-session,requirement-analysis,api,copy}.ts*` | 前端拆分清单模型、G2 确认卡交互、批量创建调用与文案 | Low. Own custom package. |


## 需求管理工作台：Epic → Feature/Story → 研发 Issue 台账（Requirement Management）

`packages/custom-requirements/management/` 新增只读需求台账（`/cockpit/requirements`）：基于既有需求投影（带「需求」标签的 Issue）、`childrenByParentsOptions` 子 Issue 批量读取、项目绑定工作流与状态目录，按「需求层级」属性挂载 Epic（L0）→ Feature/Story（L1）层级，推导阶段/文档门禁/研发进度，提供指标卡、阶段页签、筛选搜索、层级表格与详情面板（链路、来源追溯、文档门禁、研发 Issue 阶段轨道、时间线）。不新增后端接口、表或迁移；研发 Issue 由研发工作台「研发 Issue」分区通过既有 `useCreateIssue` 创建（`parent_issue_id` 指向 Feature/Story、不贴需求标签、初始状态取项目绑定工作流首列）。

- `packages/custom-requirements/delivery-control/`：投影补充 `level`/`createdAt`/`updatedAt`/`sourceName`/`prdRefs` 与 `total`/`notSeeded`；`model.ts` 增加「需求层级」属性解析/写入。
- `packages/custom-requirements/cockpit/research/`：新建 Epic 候选需求写入「需求层级」L0，文案改为 Epic。
- `packages/custom-requirements/cockpit/dev/`：新增「研发 Issue」分区（`dev-issue-panel.tsx`），两栏结构（左 Feature/Story 单队列 + 中主区）：左栏按研发进度五态（全部 / 待 PRD/UED 完成 / 未创建 Issue / 研发中 / 阻塞 / 已交付）下拉筛选 + 搜索，不再有互斥页签，已有关联 Issue 的条目随时可选中再创建；中栏详情优先，创建表单（目标项目/工作流与初始阶段只读预览 + 不可修改说明/优先级）与关联 Issue 与阶段轨道唯一渲染在同一栏，点「再创建一个研发 Issue」切为创建表单、取消或成功后回详情并刷新；去掉原右栏，初始阶段与工作流保持只读（不新增逐 Issue 覆写）；`cockpit-page.tsx` 传入 `projectRequirements` 并支持 `?zone=issues` 深链与头部「需求管理」入口。
- `packages/custom-requirements/management/`：新增「手工录入」Epic 弹窗（`manual-requirement-dialog.tsx`），在需求管理页直接创建带「需求」标签、需求层级 L0、项目归属与「## 来源追溯」的 Epic，无需跳转调研工作台。

口径对齐（2026-12-25 设计评审，唯一口径见 `docs/requirement-management-design.md`「已确认口径」）：

- **保留入口**：需求管理页保留「手工录入 Epic」（`manual-requirement-dialog.tsx`），与调研工作台新建 Epic 并存；研发工作台保留「工程师直接输入」轻量需求（`origin = direct_input`，来源显示「研发直接输入」），不强制全部经 Feature/Story。
- **推送研发 = 纯推导**：不新增推送状态字段，也不写评论 / 属性标记；Feature/Story 的 `docState.prd` 与 `docState.ued` 均为 `confirmed` 时 `devState` 由 `needs_docs` 变为 `no_issue`，自动出现在研发工作台队列并可创建研发 Issue（`canCreateDevIssue`），取消确认即退出。
- **研发 Issue 判定**：Feature/Story（L1、带「需求」标签）的子 Issue 中**不带「需求」标签**的条目即研发 Issue（`devIssuesOf` 过滤带「需求」标签的子 Issue）；工程师后续在 Multica 直接新建、挂在 Feature/Story 下且不带「需求」标签的普通子 Issue 同样计入，当前不引入显式标记。

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/paths/paths.ts` | `cockpitRequirements()` workspace path builder | Low. Path registration only. |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/requirements/page.tsx` | one-line route wrapper rendering `RequirementManagementPage` | Low. Thin route adapter. |
| `apps/desktop/src/renderer/src/routes.tsx` | one import + `cockpit/requirements` child route | Low. Thin route adapter. |
| `apps/desktop/src/renderer/src/stores/tab-store.ts`, `tab-store.test.ts` | `sanitizeTabPath` passes `/cockpit/requirements` through unchanged (query params preserved); regression test | Low. Desktop tab-path normalization only. |

## 需求管理首屏降噪（VTX-429）

`packages/custom-requirements/management/` 的首屏布局收口：去掉 4 张指标卡与底部常驻的「当前筛选共 N 个 Epic」，`Epic` 总数只保留「全部」阶段页签计数；「待创建 Issue / 研发 Issue（进行中 · 已完成）/ 阻塞」收进阶段页签行右侧的紧凑统计（`CompactStats`，取 `managementMetrics(visible)`，随阶段页签与筛选同步）。阻塞口径统一为 `isBlockedNode(node)`，供「仅看阻塞」筛选与 `managementMetrics.blocked` 共用（数 Epic 行数），勾选「仅看阻塞」后统计阻塞数等于列表行数。筛选栏宽屏单行（`sm:flex-nowrap`，下拉限宽 160px），页头职责说明单行省略（不改按钮层级与入口，仍归 VTX-434）；表格行内纵向内边距 `py-2.5` → `py-2`（不改列与 372px 详情占位，仍归 VTX-430）；底部仅在服务端分页截断时提示。不改接口 / 表 / 迁移 / URL 参数 / 依赖。

## 需求管理表格收列与详情按需抽屉（VTX-430）

`packages/custom-requirements/management/` 的层级表格由 7 列收为 4 列（需求 / 层级、当前进展、研发 Issue、更新 / 操作；展开/收起按钮并入「需求 / 层级」列编号前，去掉「展开」「来源」「文档 / 拆分」列，来源与文档信息只保留在详情中）。表格改为 `table-fixed`、`min-w-[600px]`，列宽 自适应 / 136 / 284 / 136px，去掉原 `min-w-[1120px]`；标题与副信息 `truncate` + `title`，Issue chips 不换行并收紧内边距（`px-1.5`，284px 列内两两并排，Epic 行高 129px → 81px，1280×800 首屏可见 ≥ 8 行），Epic 阶段说明改为徽标 `title`，Feature 行不再重复首个研发 Issue 编号；选中行底色改为 `bg-surface-selected`。右侧常驻 372px 详情面板与未选中空占位删除，详情改为按需右侧 `Sheet`（新增 `requirement-sheet.tsx`，480px、小屏占满，标题「需求详情」），复用现有 `RequirementDetailPanel` 区块（去掉其 `aside` 外壳，标题层级改为 h3/h4）；关闭（Esc / 关闭按钮 / 遮罩）清除 `?req=` 并把焦点还给触发行，触发行被筛选隐藏时聚焦表格容器（`data-requirement-table`、`tabIndex=-1`）。不改接口 / 表 / 迁移 / URL 参数 / 依赖；`model.ts` 与 `use-management-requirements.ts` 不变。

## 需求管理导航与页头入口收敛（VTX-434）

需求管理从 FDE 工作台页头收进应用左侧 rail，成为与「FDE 工作台」并列的独立入口：新增 rail 空间 `requirements`（`RAIL_SPACES` 末尾；`spaceForPath` 先识别 `/cockpit/requirements`，`/cockpit/research|docs|dev|pipeline` 仍归 `cockpit`，`/requirements/*` 仍归 `work`），路由图标 `ListChecks`，`app-rail` 在 `cockpit` 之后追加条目，9 个 locale 的 `layout.nav.requirements` =「需求管理」；在需求管理页只点亮「需求管理」，不再点亮「FDE 工作台」。FDE 工作台页头的「需求管理」入口由外框按钮改为文字链接（`variant="link"`），三个工作台切换组、流水线控制台、选择器与快速录入不变。需求管理页头只保留主按钮「新建 Epic」（去调研工作台）与次级按钮「手工录入 Epic」（打开手工录入 Epic 弹窗）；移除页头「进入文档工作台」，仅在选中 Epic 后的详情面板操作区提供；无 Epic 的空态保留同样两条路径与主次。本地 rail 顺序 `multica_rail_order` 缺 `requirements` 时由既有 `resolveRailOrder` 插到 `cockpit` 之后，无需迁移。不新增接口 / 表 / 迁移 / URL 参数 / 依赖。

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/paths/spaces.ts` | `AppSpaceId`、`RAIL_SPACES` 增 `requirements`；`spaceForPath` 先识别 `/cockpit/requirements` | Low. Registry entry only; other cockpit and `/requirements/*` routes keep their space. |
| `packages/core/paths/route-icons.ts`, `packages/views/layout/route-icon-components.tsx` | `RouteIconName` 增 `ListChecks`；`resolveRouteIconName` 识别 `/cockpit/requirements`；组件登记 `ListChecks` | Low. Registry entries only. |
| `packages/views/layout/app-rail.tsx` | `items` 增 `requirements` 条目（在 `cockpit` 之后） | Low. Rail entry only. |
| `packages/views/locales/*/layout.json` | 9 个 locale 增 `nav.requirements` =「需求管理」 | Low. i18n keys only. |
| `packages/ui/icons/drawings/drawings.mjs`（生成 `glyphs.ts` / `index.ts`） | `ListChecks` 补圆角主体（`icon-body`）供导航激活态着色 | Low. Glyph body marker only; name and meaning unchanged. |
| `packages/custom-requirements/cockpit/cockpit-page.tsx` | 页头「需求管理」按钮 `variant="outline"` → `variant="link"` | Low. Own custom package UI. |
| `packages/custom-requirements/management/{requirement-management-page.tsx,copy.ts}` | 页头移除「进入文档工作台」；`createEpic` 文案改为「新建 Epic」、`manualOpen` 改为「手工录入 Epic」，删除未使用的 `openDocsWorkbench` | Low. Own custom package UI. |

## 流水线控制台（原生数据只读投影）

流水线控制台（`/cockpit/pipeline`）不再读取独立的 `pipeline/state` git 分支，也不新增任何表或迁移：Go 只读聚合接口 `GET /api/pipeline-console/snapshot` 直接读取原生 `issue` / `issue_status` / `issue_workflow` / `project` / `agent_task_queue` / `issue_dependency` / `issue_blocker` / `comment` 与成员/Agent/小队名称，投影为控制台快照；人工决策与后续操作改为写回原生 API（Issue 评论/状态、任务取消、`PATCH /api/issue-workflows/{id}`）。设置页、证据库、追溯链已整体删除；`mode=demo` 保留前端演示 fixture。控制台支持需求树（根 Issue 及其子 Issue）与单 Issue 两种维度，不要求必须存在父需求 Issue。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/pipelineconsole/snapshot.go` | 新增只读投影包：原生表加载、需求树运行投影、过滤、`GET /api/pipeline-console/snapshot` 处理 | Low. Own custom package; 无 schema/迁移变更。 |
| `server/cmd/server/router.go` | 工作区成员分组内一行 `pipelineconsole.RegisterRoutes(...)` 路由挂载 + import | Low. 单行接缝；合并上游时重放路由注册即可。 |
| `packages/core/paths/paths.ts`, `paths.test.ts` | `cockpitPipeline()` workspace path builder | Low. Path registration only. |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/pipeline/page.tsx` | one route wrapper rendering `PipelineConsolePage` | Low. Thin route adapter. |
| `apps/web/app/pipeline-console/*` | same-origin console API routes (`snapshot` / `decision` / `followup` / `workflow` / `workspace`)；`decision` 与 `followup` 经 `route-utils` 写回原生 API | Low. Thin route adapters; logic in custom package. |
| `packages/custom-requirements/{pipeline-console,server/pipeline-console}/*` | 控制台视图（运行总览/详情/待我确认/我的任务/工作流/工作空间/聊天）、演示 fixture（`demo.ts`）、工作空间聚合与测试 | Low. Own custom package. |
| `packages/custom-requirements/cockpit/{cockpit-page.tsx,copy.ts}` | header entry button opening `/cockpit/pipeline` | Low. Own custom package UI. |
| `packages/custom-requirements/package.json` | export maps for `pipeline-console`（含 `decision-model` / `followup-model`）与 `server/pipeline-console` | Low. Registry lines. |
| `docker-compose.selfhost.yml` | 移除前端容器的 `PIPELINE_CONSOLE_*` 状态仓库环境变量与 `.pipeline-state` / `pipeline-product-repo` 挂载 | Low. 前端不再依赖挂载的状态仓库。 |

## 流水线控制台聊天入口（FlowPilot console chat）

控制台左侧导航新增「聊天」（`#view=chat`），在控制台内复刻 Multica「聊天」菜单的主从布局与能力，并复用上游共享聊天控制器与消息/输入组件，会话与工作区聊天页面共享同一份数据与实时事件。

| File | Change | Risk |
| --- | --- | --- |
| `packages/custom-requirements/pipeline-console/{chat-view.tsx,chat-view.test.tsx,console-page.tsx,sidebar.tsx,model.ts,copy.ts,index.ts}` | 新增控制台聊天视图、侧栏入口与 `chat` 视图路由，挂载到控制台页面并排除演示模式徽标 | Low. Own custom package; 逻辑均通过组合上游组件实现。 |
| `packages/views/package.json` | 导出 `./chat/components/*` 的控制器、会话列表、消息列表、输入框、队列、唤醒条与状态横幅，供定制包复用 | Low. Registry lines only; 无上游逻辑改动。 |
| `packages/custom-requirements/assets.d.ts` | 补充 `*.png` / `*.svg` / `*.css` 环境声明，使定制包 tsconfig 引入的上游聊天组件所引用的图片资源可通过类型检查 | Low. Own custom package type declaration. |

## 流水线控制台卡住处理决策依据（FlowPilot console stuck context）

卡住（`inbox.stuck`）卡片展示原生任务执行结果、最近评论与运行状态；Go 投影从 `agent_task_queue` 与 `comment` 生成对应事实，演示 fixture 保留前端预览能力。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/pipelineconsole/snapshot.go` | 从原生任务与评论投影卡住项上下文与建议动作 | Low. Own custom package. |
| `packages/custom-requirements/pipeline-console/{inbox-model.ts,inbox-model.test.ts,inbox-view.tsx}` | 卡住项建议与展示模型 | Low. Own custom package. |

## 流水线控制台接管后后续操作（FlowPilot console follow-up actions）

卡住节点转人工接管后，在「待我确认」页内直接取消活动任务、恢复自动推进、重新派发或终止运行；BFF 路由校验后写回原生 API：`POST /api/tasks/{id}/cancel`、`PUT /api/issues/{id}`、Issue 评论。

| File | Change | Risk |
| --- | --- | --- |
| `apps/web/app/pipeline-console/followup/route.ts` | 薄适配路由：鉴权与校验后转发 Cookie / CSRF / Workspace 头到任务取消、评论与 Issue 状态接口 | Low. Own route adapter; 逻辑在 custom 包。 |
| `apps/web/app/pipeline-console/route-utils.ts`、`apps/web/app/pipeline-console/decision/route.ts` | 共用鉴权、API 基址、请求头转发与 `IssueWritePort`；decision 路由写回 Issue 评论与状态 | Low. Thin route helpers; 无业务逻辑。 |
| `packages/custom-requirements/pipeline-console/{model.ts,followup-model.ts,inbox-model.ts,copy.ts,inbox-view.tsx,index.ts,*.test.*}` | 接管态 `followup` 快照类型、派生与可用性纯函数、后续操作面板、确认框、等待轮询、冲突提示与演示只读 | Low. Own custom package. |
| `packages/custom-requirements/pipeline-console/{decision-model.ts,followup-model.ts}` | 决策与后续操作请求校验/评论组装，服务端 demo fixture 读取保持纯函数 | Low. Own custom package. |
| `docs/pipeline-console-followup-actions-design.md`、`packages/custom-requirements/pipeline-console/prototype-inbox-followup-actions.html` | 设计稿与可交互原型 | Low. Docs/prototype only. |

## 流水线控制台阻塞状态处理（FlowPilot console blocked status）

自定义流水线的阻塞出口使用平台内建状态 `blocked`（状态目录 `category` 仍为 `started`，`member_exit: true`），在快照投影中识别为 blocked 节点，并在「待我确认」页提供恢复到流程工位或终止运行的操作；写回复用现有 followup 路由更新 Issue 状态与评论，由原生工作流交接给目标工位负责人重新派发。人工门禁（`handler.type == "member"`，`blocked` 除外）与 `confirm_before_advance` 统一按待签认识别，`flow_design_review`/`flow_review` 无需 `confirm_before_advance` 也会生成待签认任务。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/pipelineconsole/snapshot.go`、`snapshot_test.go` | 识别阻塞状态（`blocked` 或状态名含「阻塞」「需介入」），投影节点为 `blocked` 并生成 `kind: "blocked"` 的卡住项（不进入 escalation）；`stepManualGate` 统一把 `confirm_before_advance` 或 `handler.type == "member"`（`blocked` 除外）识别为人工门禁并生成 `waiting_signoffs` / `my_tasks` | Low. Own custom package. |
| `packages/custom-requirements/pipeline-console/{model.ts,normalize.ts,inbox-model.ts,copy.ts,inbox-view.tsx,inbox-model.test.ts,stage2-views.test.tsx}` | 解析 `blocked` 类型、按工位 `next_status_key` / `back_status_key` 生成路由目标、阻塞处理面板与确认/等待/冲突提示 | Low. Own custom package. |

## WeLink 通知配置（VTX-329 A-1）

实例级「全局管理员」与设置 › 集成 › WeLink 通知配置页：平台管理员可为任意工作区保存通知策略、模板与接收组；目标工作区的 owner / admin 可管理本工作区的通知策略、模板与接收组（`access=write`），非平台管理员只拿到已校验的目标工作区（`is_global_admin=false`，`workspaces` 仅本区），普通成员 / 访客 / 非成员无入口（VTX-578）；WeLink 连通页仍仅平台管理员可见，投递日志保持本区只读。WeLink 应用尚未接入时，页面如实显示「未接入」与空投递日志（发送、队列与事件钩子属于 A-2）。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/welink_notify_fork.go`、`welink_notify_fork_test.go` | 全局管理员任命/移除、WeLink 通知配置读写与访问判定（VTX-578：目标工作区 owner / admin 可写本区；`listWelinkNotifyWorkspaces` 仅平台管理员枚举；批量策略保存校验策略 ID 归属目标工作区） | Low. Fork-owned handler file; 路由只登记一次。 |
| `server/cmd/server/router.go` | 注册 `/api/welink/notify/*` 与 `/api/global-admins/*`（`RequireHumanActor`） | Low. 仅路由登记。 |
| `server/migrations/20261224014445_welink_notify{.up,.down}.sql` | `global_admin`、`welink_installation`、`welink_user_binding`、`welink_notify_policy` 表 | Low. 新表，无外键。 |
| `packages/core/welink-notify/*`、`packages/core/package.json` | 配置与全局管理员接口的 Query/Zod schema | Low. Own module; 仅 export map 一行。 |
| `packages/views/welink-notify/*` | 配置页四态（可写/只读/无入口/未接入横幅）、工作区选择器、事件行与接收人 chips、空投递日志、i18n（en + zh-Hans，其余语言回退英文） | Low. Own namespace `welink-notify`。 |
| `packages/views/settings/components/settings-page.tsx`、`members-tab.tsx` | 设置页入口（有访问权才显示）与成员页全局管理员卡片/徽标 | Low. 入口与徽标为薄适配，逻辑在 `welink-notify` 与接口里。 |
| `packages/views/locales/*/settings.json` | `page.tabs.welink_notify` 与 `members.global_admin_*` 文案（9 个 locale） | Low. Copy only. |
| `server/internal/handler/workspace.go`、`workspace_delete_manifest_test.go` | 工作区删除图调用 `deleteWelinkNotifyWorkspaceData` 清掉 `welink_notify_policy`；删除清单登记 4 张 WeLink 表（策略随工作区删除，其余 3 张实例级/用户级保留） | Low. 删除图一行调用 + 清单登记；新工作区级表必须同时登记两处。 |
| `packages/views/feature-map/registry.ts`、`registry.test.ts`、`packages/views/locales/*/feature-map.json` | 功能地图登记 `settings_welink_notify` 设置项与 9 个 locale 的用途/关键词文案 | Low. 仅新增一条注册项与文案。 |
| `packages/views/settings/components/settings-page.test.tsx` | 集成区页签清单补上「WeLink notifications」一条 | Low. 既有用例的期望列表随新页签更新一行。 |

## WeLink 通知推送队列与 sender 骨架（VTX-409 A-2）

在 A-1 配置面之上接上「事件 → 队列 → sender（mock 上游）→ 投递日志」全链路：`welink_push_queue` 逐收件人一行、`welink_delivery_log` 追加每次结果（已投递 / 退避重试中 / 失败 / 已过期）；sender 包 `server/internal/integrations/welink/` 按 02-evidence 契约复刻 51019（标记绑定 `needs_follow`，不重试）、48503/网络（指数退避 + 可配配额）、TTL 过期不补发，并带显式闸门 `MULTICA_WELINK_UPSTREAM`（默认 `mock`，保持 inert；`real` 未接线时关闭而非隐式兜底）。事件钩子两处：服务器采样器存样后评估运维告警写队列（`collectServerSample` 一行 seam）、`blocked_notifications.go` 在 email/Lark 之后写阻塞任务队列。绑定 OAuth/扫码 state 机骨架（HMAC 签名、过期、一次性 nonce、mock 回调换 userId）在 sender 包内，B 只接真实回调。配置页在 mock 闸门下显示「已接入（模拟上游）」与 mock 投递日志；`active` 的业务判定仍归 B。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/integrations/welink/*.go` | 新 fork-owned 包：发送契约/错误映射/退避/配额、mock 上游、dm 通知中心与可选 webhook 通道、绑定 state 机、ops 告警评估、队列读写与消费 worker 及单测 | Low. 新包，不依赖 handler / cmd。 |
| `server/migrations/20261225072608_welink_push_queue{.up,.down}.sql`、`20261225073015_welink_push_queue_due_idx`、`20261225073023_welink_delivery_log_workspace_idx` | 新增 `welink_push_queue`、`welink_delivery_log` 表与两个 `CONCURRENTLY` 索引 | Low. 新表，无外键。 |
| `server/internal/handler/welink_notify_fork.go`、`welink_notify_fork_test.go` | 配置响应 `installation.sender` 与真实投递日志查询；工作区删除同时清掉队列与日志 | Low. Fork-owned handler file。 |
| `server/internal/handler/welink_ops_fork.go`、`welink_push_fork_test.go` | 发送闸门状态读取与 ops 告警入队钩子 | Low. Fork-owned handler file。 |
| `server/internal/handler/handler.go` | `Handler.WelinkConfig welink.Config` 字段与 import | Low. 仅配置字段。 |
| `server/internal/handler/workspace_server.go` | `collectServerSample` 存储样本后一行调用 `welinkNotifyOpsSample` | Medium. 上游函数体内一行 seam（无分支逻辑），CUSTOMIZATIONS 登记。 |
| `server/internal/handler/workspace_delete_manifest_test.go` | 删除清单登记 `welink_push_queue` / `welink_delivery_log` 为随工作区删除 | Low. 仅清单登记。 |
| `server/cmd/server/welink_push.go`、`welink_push_test.go`、`blocked_notifications.go`、`main.go` | 启动消费循环（按 env 闸门）；`blocked_notifications.go` 加 email/Lark 之后第三通道写队列（策略收件人 + 私有项目可见性过滤） | Low. 新增文件；blocked_notifications 仅新增一个可选字段与一次调用。 |
| `packages/core/welink-notify/queries.ts` | `installation.sender` 与投递日志字段（queue_id / recipient_name / code / attempts / next_attempt_at / created_at） | Low. 追加字段。 |
| `packages/views/welink-notify/*` | 已接入态（含 mock 上游提示）、投递日志行（已投递/退避重试中/失败/已过期）与 `needs_follow` 警示、i18n（en + zh-Hans） | Low. Own namespace `welink-notify`。 |

## WeLink 绑定与发送端到端（VTX-410 B）

在 A-2 管路上接入真实凭据与真实上游：平台管理员在设置页顶部「WeLink 应用接入」区块录入实例级 App ID / App Secret（secretbox 密封存 `welink_installation`，密钥 `MULTICA_WELINK_SECRET_KEY`，并在 `secretrekey` 登记轮换）；连接测试发送一条测试通知中心卡片，成功才把 `installation.status` 翻为 `active`，失败保持 `not_connected`。成员在 Connected Apps 应用页的 WeLink 卡片自助绑定（复用 A-2 的 OAuth/扫码 state 机，真实回调换 userId；工号兜底走通讯录只读接口），解绑与重新绑定均落 `welink_user_binding`。真实上游 `real.go` 按 02-evidence 契约调用 `messages/v2/send`（不传 publicAccID）与 webhook；`MULTICA_WELINK_UPSTREAM=real` 时消费循环走真实上游，缺密钥或凭据则关闭而非回退 mock。强提醒按「小微权限未获批」分支实现：严重告警在通知中心加「【严重】」标题前缀与说明文案，`StrongReminder` 配置位留给后续 XiaoweiChannel。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/integrations/welink/real.go`、`real_test.go` | 真实 WeLink 开放平台客户端：ticket 缓存、通知中心/ webhook、OAuth 换 userId、工号查询与契约单测 | Low. 新 fork-owned 文件。 |
| `server/internal/integrations/welink/installation.go` | `welink_installation` 读取（secretbox 解密）与 `welink_user_binding` 读写辅助 | Low. 新 fork-owned 文件。 |
| `server/internal/handler/welink_install_fork.go`、`welink_install_fork_test.go` | 凭据保存/连接测试、绑定 begin/callback/employee-no/status/unbind 端点与权限/隔离测试 | Low. 新 fork-owned handler 文件。 |
| `server/internal/handler/welink_notify_fork.go` | 配置响应 `installation` 增加 `app_id` / `has_secret`（不回传密文） | Low. 追加字段。 |
| `server/internal/handler/handler.go` | `Handler.WelinkBox` / `WelinkState` / `WelinkReal` 字段 | Low. 仅配置字段。 |
| `server/cmd/server/welink_push.go` | 读取 `MULTICA_WELINK_SECRET_KEY` 装配 secretbox/state 机；`real` 闸门接真实上游 | Low. 新文件，原启动逻辑不变。 |
| `server/cmd/server/router.go` | 注册 `/api/welink/notify/installation*` 与 `/api/welink/bind/*`（callback 走签名 state，其余 `RequireHumanActor`） | Low. 仅路由登记。 |
| `server/internal/secretrekey/secretrekey.go` | 登记 `MULTICA_WELINK_SECRET_KEY` 的 `welink_installation.app_secret_encrypted` 目标 | Low. 追加一条目标。 |
| `server/internal/integrations/welink/contract.go`、`store.go` | 严重告警在未获批强提醒时的标题前缀与说明文案 | Low. 仅文案常量与入队一处分支。 |
| `packages/core/welink-notify/queries.ts` | 凭据保存/测试、绑定状态/发起/工号/解绑接口与 Zod schema；`installation.app_id` / `has_secret` | Low. 追加接口。 |
| `packages/views/welink-notify/*` | 设置页顶部「WeLink 应用接入」区块（实例级标注、仅平台管理员可写、测试连接、轮换提示与绑定引导）及文案 | Low. Own namespace `welink-notify`。 |
| `packages/views/apps/components/welink-binding-card.tsx`、`welink-binding-card.test.tsx`、`apps-page.tsx` | 应用页 WeLink 个人绑定卡片（扫码/OAuth、工号兜底、解绑/重连、三态回显；不含凭据输入） | Low. 新组件；apps-page 仅一行挂载。 |
| `docker-compose.vertex-harness.yml`、`.env.example` | 透传 `MULTICA_WELINK_SECRET_KEY` / `MULTICA_WELINK_UPSTREAM` 与示例说明 | Low. 部署配置。 |

## 工作区侧边栏选中任务名称加重与悬停轮播（VTX-344）

整个工作区侧边栏里，当前打开的任务无论从哪个列表（收件箱、固定、视图列表、项目树、无项目）进入，其任务名称在所有出现的位置都用中等字重（500）加粗；项目行、视图行、项目文件夹与未打开的任务行保持原字重。加粗与「点亮」高亮分开：高亮仍只落在点击进入的那一个列表（`litSource`），加粗按 `openIssueId` 贯穿全部列表。共用的选中态样式 `panelRowStateClass` 不改。

任务名称过长被省略时，鼠标悬停（或键盘聚焦）会弹出气泡展示全名；全名仍超出气泡宽度时横向来回轮播，两端停顿，完整展示任务名。`prefers-reduced-motion` 下停止轮播并改为在气泡内换行显示全名。视图名/项目名沿用原有的 `TruncatedTooltip`。

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/layout/panels/sidebar-tree.tsx` | `SidebarIssueList` 把 `activeIssueId \|\| openIssueId` 作为 `emphasized` 传给行；`SidebarIssueRow` 按 `emphasized` 加 `font-medium`，标题加 `data-marquee-title` 并包 `TruncatedMarqueeTooltip` | Low. 仅标题文字条件类名与悬停气泡；行容器、图标、角标不变。 |
| `packages/views/layout/panels/pinned-section.tsx` | `PinnedSection` 接收 `openIssueId`；固定任务行按 `active \|\| pin.item_id === openIssueId` 加粗，固定项目不加；任务标题包 `TruncatedMarqueeTooltip` | Low. 仅标题文字条件类名。 |
| `packages/views/layout/panels/inbox-section.tsx` | `InboxSection` 接收 `openIssueId` 并传到收件箱、已延后、已归档列表；各行的 `emphasized` 覆盖「收件箱页打开」与「工作区打开的任务」两种情况，标题包 `TruncatedMarqueeTooltip` | Low. 仅标题文字条件类名与悬停气泡。 |
| `packages/views/layout/panels/views-section.tsx`、`work-panel.tsx`、`guest-work-panel.tsx` | 把工作区当前打开任务 `openIssueId` 贯穿到视图列表、固定、收件箱与项目树 | Low. 仅新增一个 prop 透传，不改高亮判定。 |
| `packages/ui/components/common/marquee-tooltip.tsx` | 新增 `MarqueeText` 与 `TruncatedMarqueeTooltip`：只对截断标题打开，测量标题文本宽度（忽略运行中 shimmer 装饰副本），超宽时按溢出距离轮播 | Low. Own new file，复用既有 `DeferredTooltip` 与 tooltip 样式。 |
| `packages/ui/styles/base.css` | 新增 `marquee-reveal` 关键帧与 `.marquee-track`，并在 `prefers-reduced-motion: reduce` 中停止动画、允许换行 | Low. 新动画类已配 reduced-motion 规则，通过样式审计测试。 |

## 平台管理员（VTX-345）

实例级「平台管理员」与工作区解耦：根由部署配置 `MULTICA_PLATFORM_ROOT_EMAILS` 指定，根在 `/{slug}/platform/admins` 任命/移除任意实例用户；名单与任命权不再挂靠管理租户工作区的所有者。判定只有两个函数 `isPlatformAdmin`（env 根 ∨ `global_admin` 表）与 `canManagePlatformAdmins`（仅 env 根），表结构不变、无迁移。界面词汇统一为「平台管理员」，`/api/global-admins*` 的字段名保持不变。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/platformadmin/{roots.go,service.go,roots_test.go}` | env 根解析（未注册邮箱 warn 并跳过）、名单合并、任命/移除、用户搜索转义与数量夹取 | Low. Own custom package；只读写既有 `global_admin` 表。 |
| `server/internal/handler/platform_admin_fork.go`、`platform_admin_fork_test.go` | 薄适配：`ResolvePlatformAdmins`、`/api/platform/admins`、`/api/platform/users` 与既有 `/api/global-admins*` 委托 | Low. Fork-owned handler file；路由只登记一次。 |
| `server/internal/handler/welink_notify_fork.go`、`welink_notify_fork_test.go` | 访问判定改走 `IsPlatformAdmin` / `CanManage`，删除对管理租户工作区所有者与 `global_admin` 表的直接依赖 | Low. Fork-owned handler file。 |
| `server/cmd/server/router.go`、`handler.go` | 注册 `/api/platform/*`，`/api/global-admins*` 移出工作区成员组；读取 `MULTICA_PLATFORM_ROOT_EMAILS` 并启动时解析根 | Low. 仅路由与配置登记。 |
| `packages/custom-overview/platform/*` | 平台管理员页面（名单、搜索任命、四态、移除二次确认）、零工作区提示条、namespace `platform` 的 i18n（en + zh-Hans，其余语言回退英文） | Low. Own custom package；`package.json` 仅 export map 一行。 |
| `apps/web/app/[workspaceSlug]/(dashboard)/platform/admins/page.tsx` | 一行再导出 `PlatformAdminsPage` | Low. 仅路由登记。 |
| `packages/core/welink-notify/queries.ts`、`packages/core/paths/paths.ts` | `GlobalAdminsSchema` 增 `is_platform_admin`，删任命/移除请求；新增 `platformAdmins()` 路径 | Low. 字段名不变，仅增一个可选字段。 |
| `packages/views/layout/account-menu.tsx`、`packages/views/settings/components/{members-tab,settings-page}.tsx` | 账户菜单入口、成员页只读徽标；删除成员页任命卡片 | Low. 薄适配，逻辑在 `custom-overview/platform` 与接口里。 |
| `packages/views/locales/*/{settings,layout}.json`、`packages/views/welink-notify/locales/*.json` | 9 个 locale 的「平台管理员」文案与账户菜单入口 | Low. Copy only. |
| `server/internal/handler/reserved_slugs.json`、`packages/core/paths/reserved-slugs.ts` | 保留 `platform` 工作区 slug，防止与 `/{slug}/platform/admins` 视觉冲突 | Low. 生成文件由 `pnpm generate:reserved-slugs` 同步。 |
| `packages/views/feature-map/registry-coverage.test.ts` | `platform` 路由列入「无注册项但已说明原因」的清单（实例级页面，不从工作区功能进入） | Low. 仅测试清单。 |

## 零工作区平台管理员提示条（VTX-345）

平台管理员若尚未加入任何工作区，没有 `/{slug}` 可以打开平台管理员页面（无 slug 的 `/platform` 壳属第二步）。已登录用户的落地页 `apps/web/app/(auth)/workspaces/new/page.tsx` 顶部按需显示一条 `role="status"` 提示条，指向完成工作区创建后从账户菜单进入；判断复用 `GET /api/global-admins` 的 `is_platform_admin`（30s 缓存），查询中或失败不显示，不阻塞创建流程。

| File | Change | Risk |
| --- | --- | --- |
| `packages/custom-overview/platform/zero-workspace-notice.tsx` | 提示条组件（`data-testid="platform-admin-zero-workspace"`），样式与文案自包含 | Low. Own custom package。 |
| `apps/web/app/(auth)/workspaces/new/page.tsx` | 在 `<OnboardingFlow />` 前挂一行 `<ZeroWorkspaceNotice hasWorkspaces={wsList.length > 0} />` | Low. 一行 seam，不改引导流程。 |

## 平台管理员页迁入设置「平台」分组（VTX-427）

设置页新增「平台」分组，仅平台管理员可见；平台管理员管理页作为该分组下的 tab 复用现有 `PlatformAdminsPage`（`embedded` 模式去掉独立页头与滚动容器，数据查询与任命/移除逻辑不变）。账户菜单的「平台管理员」入口移除；旧路由 `/{slug}/platform/admins` 重定向到 `/{slug}/settings?tab=platform-admins`，避免双入口。

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/settings/components/settings-page.tsx` | 可选 `extraPlatformTabs` prop；按 `globalAdminsOptions().is_platform_admin` 决定是否显示「平台」分组；不引入 custom 包依赖 | Low. 挂载点 adapter，未传 tab 时不查询、不显示。 |
| `apps/web/app/[workspaceSlug]/(dashboard)/settings/settings-route-page.tsx`、`settings/page.tsx`、`settings/servers/page.tsx` | 薄路由适配：把 `PlatformAdminsPage embedded` 作为 `extraPlatformTabs` 交给 `SettingsPage` | Low. 仅 web 路由接线。 |
| `packages/custom-overview/platform/platform-admins-page.tsx` | 新增 `embedded` prop：复用同一组件，仅省略页头与自身滚动容器；逻辑与查询不变 | Low. Own custom package。 |
| `apps/web/app/[workspaceSlug]/(dashboard)/platform/admins/page.tsx` | 旧路由服务端重定向到设置「平台」tab | Low. 仅路由适配。 |
| `packages/views/layout/account-menu.tsx` | 移除平台管理员入口及其查询 | Low. 单一菜单项。 |
| `packages/views/locales/*/{settings,layout}.json` | 9 个 locale 增加 `page.groups.platform` / `page.tabs.platform_admins`，删除账户菜单 `account.platform_admins` | Low. Copy only. |
| `packages/views/feature-map/registry-coverage.test.ts` | 更新 `platform` 路由的未登记原因（改为重定向到设置） | Low. 仅测试清单。 |

## packages/custom-overview/platform-board (VTX-380, platform management board)

Owns the instance-wide platform management board: `platform-board-page.tsx`,
`platform-board-model.ts`, `platform-board-charts.tsx`, `queries.ts`,
`use-platform-board-access.ts` and its own `platform-board` i18n namespace. The
Go side lives in `server/internal/custom/platformusage/` (company mapping,
scope parsing, project risk, origin folding) plus the thin handler adapter
`server/internal/handler/company_usage_platform_fork.go`.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `packages/core/feature-flags/keys.ts`, `index.ts` | `PLATFORM_ADMIN_GATE_FLAG = "platform_admin_gate"` export | Low, additive |
| `packages/core/company-usage/queries.ts` | `company` / `scope` params on `getCompanyMemberActivity` / `companyMemberActivityOptions`; response schema gains `company`, `scope`, `comparison`, `project_rows`, workspace `origin`, task `blocked`, daily `commits`; `platformAdminAccessOptions()` | Low, additive |
| `packages/views/boards/board-views.ts` | `"platform"` added to `BOARD_VIEWS` | Low, registry shape |
| `packages/views/boards/board-view-icon.tsx` | `platform` icon (Shield) | Low |
| `packages/views/boards/boards-page.tsx` | optional `platformView` prop and a `boardView === "platform"` branch that renders it; keeps `views` free of custom imports | Low, additive |
| `packages/views/boards/locales/*.json` | `platform.title` / `nav.platform` and sync strings (board header types read the view block) | Low, additive |
| `packages/views/feature-map/registry.ts` | `boards_platform` section (first in Boards) and `boards_platform_admin` entry; `platformAdmin` on `FeatureEntry` / `FeatureViewer`; `isFeatureVisible` hides it only while `platform_admin_gate` is on and the viewer is not a platform administrator | Low, registry shape |
| `packages/views/feature-map/use-feature-entries.ts` | `useFeatureViewer` reads `is_platform_admin` only while the gate is on (no request when off) | Low |
| `packages/views/feature-map/registry-coverage.test.ts` | unlisted redirect routes (`cockpit`, `delivery`, `omac`, `requirements`, `company-usage`) recorded | Low, test only |
| `packages/views/locales/*/feature-map.json` | `boards_platform` section, `boards_platform_admin` purpose/keywords, and the renamed overview name in `boards_overview` keywords | Low |
| `packages/views/locales/{en,zh-Hans,zh-Hant}/overview.json` | `nav_overview`: Workspace overview / 工作区总览 / 工作區總覽 | Low |
| `packages/views/layout/app-rail.tsx` | removes the old `CompanyUsageRailEntry` mount | Low |
| `packages/views/company-usage/company-usage-rail.tsx`, `index.ts` | old rail entry removed (file + its test deleted; export dropped) | Low |
| `packages/views/package.json` | exports `./common/use-viewing-timezone`, `./boards/board-live-sync`, `./boards/board-accordion-section` and `./boards/board-views` (the AI delivery board redirects to the Project delivery board when access is refused) for the custom board | Low |
| `packages/views/boards/board-live-sync.tsx` | optional `intervalMs` prop (default unchanged) so the platform board header runs the shared breathing light + hourglass on its own 3-minute cycle | Low, additive |
| `packages/views/boards/board-accordion-section.tsx` | new shared board section accordion (Base UI `Collapsible`, height + opacity motion); the platform board and the task/ops boards use it so every section expands and collapses the same way (VTX-426) | Low, new shared component |
| `apps/web/app/[workspaceSlug]/(dashboard)/boards/page.tsx` | thin route adapter: renders `BoardsPage` with `platformView={<PlatformBoardPage />}` | Low |
| `apps/web/app/[workspaceSlug]/(dashboard)/company-usage/page.tsx` | redirects to `/{slug}/boards?view=platform` (kept for one release) | Low |
| `server/internal/featureflags/keys.go` | `PlatformAdminGate = "platform_admin_gate"` + `PlatformAdminGateEnabled`, published in `EvaluateFrontendPublicFlags` | Low, additive |
| `server/internal/handler/company_admin_workspace.go` | `platformAdminViewer(r)`: gate off = any signed-in user; gate on = `IsPlatformAdmin` only (no legacy union) | Low, new function |
| `server/internal/handler/company_usage_fork.go` | handlers use `platformAdminViewer`; parse `company` / `scope`; response gains `company`, `scope`, `comparison`, `project_rows`, workspace `origin` and `blocked` | Medium, existing handlers |
| `server/internal/handler/company_usage_platform_fork.go` | thin adapter over `platformusage`: previous-period comparison, per-workspace commit origins, project rows, per-workspace blocked tasks | Low, new file |
| `server/migrations/20261225015508_platform_admin_backfill.{up,down}.sql` | one-time seed of the admin workspace's owners/admins into `global_admin` (`appointed_by` = migration source marker) | Low, idempotent |
| `server/internal/handler/company_usage_fork_test.go` | fixture seeds the admin workspace's owner/admin into `global_admin`, matching the migration; access tests follow the gate semantics | Low, test only |

## 平台组看板权限（VTX-586）

工作区所有者、管理员和成员可使用平台管理、AI 协同交付、硅基人协作三个看板。仅平台管理员可跨工作区查看汇总，工作区绑定的个人令牌仍限绑定范围。看板遵循访客与机器身份限制，项目、智能体和会话明细保留各自的可见范围。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/platformusage/visibility.go`、`visibility_test.go` | 复用智能体列表的权限判断，为看板只读查询统一提供可见的数据。聚合查询仅在指定统计项保留平台汇总范围。交付看板按任务筛选智能体时只统计一次。 | Medium |
| `server/internal/handler/company_admin_workspace.go` | `boardAccess(r)` 校验访问身份和工作区成员资格，解析当前请求的可见范围 | High，权限入口 |
| `server/internal/handler/company_usage_fork.go`、`company_usage_platform_fork.go` | 成员数据、上期对比与项目列表使用相同的范围，仅在允许时返回管理工作区信息。仅在统计事务内关闭即时编译 | High，查询接入 |
| `server/internal/handler/ai_delivery_board_fork.go`、`silicon_board_fork.go` | 工作区筛选、近期合并标题、智能体和会话详情沿用同一个请求范围，按模型汇总保留历史用量 | High，查询接入 |
| `server/internal/handler/company_usage_fork_test.go`、`silicon_board_fork_test.go` | 校验身份限制、工作区边界、项目及个人信息的授权范围，验证统计去重和连接设置恢复 | Low，测试 |
| `packages/custom-overview/platform-board/use-platform-board-access.ts` | 仪表盘入口检查通过后，读取 `is_platform_admin` 决定是否展示全工作区筛选 | Low |
| `packages/custom-overview/{platform-board,ai-delivery-board,silicon-board}` | 非平台管理员隐藏公司和工作区筛选，固定请求当前工作区 | Low |
| `packages/views/feature-map/registry.ts`、`registry.test.ts`、`packages/views/layout/guest-sections.ts` | 入口和页面遵循统一的访客限制 | Low |
| `apps/docs/content/docs/boards*.mdx` | 各语言看板权限说明 | Docs only |

## 看板时间范围与费用估算口径统一（VTX-599）

平台管理看板的时间范围增加「今日」并默认展示今日；平台管理、用量与成本、AI 协同交付和硅基人协作看板统一按同一份参考费率表估算费用、统一以美元展示，并在费用估算 KPI 的 `?` 气泡中提供参考费率表入口。费率表组件与文案位于 `packages/custom-overview/reference-rates/`（`reference-rates` 命名空间，仅 en / zh-Hans，其余语言回退英文）。

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/runtimes/utils.ts` | 导出 `formatEstimatedCostUsd`（统一的费用估算美元格式）与 `listReferenceRates`（读取内置参考费率表） | Low. 纯追加导出，不改既有估算逻辑。 |
| `packages/core/company-usage/queries.ts` | `CompanyUsagePeriod` 接受 `1`（今日），供平台管理看板请求 `days=1` | Low. 仅类型放宽；公司用量页周期选项不变。 |
| `packages/custom-overview/platform-board/platform-board-model.ts`、`platform-board-page.tsx`、`locales/{en,zh-Hans}.json` | 周期增加 1 天并默认 1 天；费用类 KPI 帮助气泡改用带参考费率表入口的组件 | Low. 纯前端展示与默认值。 |
| `packages/custom-overview/ai-delivery-board/{queries.ts,kpi-row.tsx,ai-delivery-board-view.tsx}`、`silicon-board/{silicon-board-model.ts,silicon-board-view.tsx}`、各自 `locales/{en,zh-Hans}.json` | 成本 KPI 主值改为所选周期费用、按美元展示（累计费用/单次合入保留为副指标），并接入费用帮助气泡 | Low. 仅展示口径与文案。 |
| `packages/custom-overview/overview/{usage-board.tsx,visual/usage-plot.tsx}` | 参考费用 KPI 增加费用帮助气泡；费用格式与平台管理一致 | Low. 仅展示层。 |
| `packages/custom-overview/reference-rates/`、`packages/custom-overview/package.json` | 新增参考费率表弹窗与 `?` 气泡组件，导出 `./reference-rates` | Low. 新 fork-owned 模块。 |

## 三看板顶部 KPI 统一与活跃成员（VTX-601）

平台管理、AI 协同交付和硅基人协作三个看板顶部改为同一组七项 KPI：智能体、成员数、所选周期代码、累计代码、所选周期合入、成本费用、交付进度。服务端用同一个 KPI 组装函数输出这组卡片，平台管理看板按自身的公司/范围/周期筛选计算同一口径；成员数展示成员总数，活跃成员沿用成员活跃的四项行为去重口径，作为卡片下方小字展示。三个看板共用同一 KPI 组件、进度环样式与费用估算补全逻辑。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/handler/board_kpis_fork.go`、`board_kpis_fork_test.go` | 共用 KPI 组装（七项）与活跃成员、智能体状态读取；平台管理 KPI 并发读取 | Low. 新文件，复用既有统计查询。 |
| `server/internal/handler/{ai_delivery_board_fork.go,silicon_board_fork.go,company_usage_fork.go}` | 三个看板改用共用 KPI 组装；问题计数支持按工作区过滤；平台管理响应增加 `kpis`、`models_total`、`today_merged` | Medium. 既有看板响应新增字段。 |
| `server/internal/custom/platformusage/visibility.go` | 新增 `TotalsReader`，与统计事务的 `Totals` 口径一致 | Low. 纯追加。 |
| `packages/core/company-usage/queries.ts` | 成员活动响应 schema 增加 `kpis`、`models_total`、`today_merged` | Low. 纯追加字段。 |
| `packages/custom-overview/board-kpis.ts`、`ai-delivery-board/{queries.ts,kpi-row.tsx,kpi-row.css,icons.tsx}`、`silicon-board/silicon-board-model.ts` | 费用 KPI 补全抽为共用函数；KPI 组件改为七列共用样式，进度环样式放入 `kpi-row.css` 供三看板共用，成员数卡片位于智能体之后并以下方小字展示活跃数 | Low. 展示层重构，三看板共用。 |
| `packages/custom-overview/platform-board/{platform-board-page.tsx,locales/*.json}` | 平台管理顶部 KPI 改用共用组件与服务端 `kpis`，移除原五项本地 KPI；周期为「今日」时隐藏趋势卡片 | Medium. 顶部 KPI 区替换。 |
| `packages/custom-overview/{ai-delivery-board,silicon-board}/*.css` | 移除各看板独立的 KPI 网格样式，统一由 `kpi-row.css` 提供 | Low. 样式归并。 |

## 任务上下文一键导出（VTX-411）

任务详情页可一键导出任务的完整上下文，便于切换到其他 Agent CLI 继续执行。导出文档为 Markdown，包含任务字段与完整描述、项目与说明、当前工作流步骤及其指令、父子任务、完整评论串（含回复、置顶/已解决/已删除标记，作者与时间）以及最近 20 条执行记录。渲染逻辑（线程树、Markdown 排版、文件名清洗）全部放在 `server/internal/custom/issueexport/`，处理器与 CLI 只是薄适配。

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/custom/issueexport/{export.go,export_test.go}` | 导出文档结构、评论线程树、Markdown 渲染、文件名清洗与格式解析（纯函数，无数据库依赖） | Low. Own custom package. |
| `server/internal/handler/issue_context_export.go`、`issue_context_export_test.go` | 薄适配：`loadIssueForUser` 鉴权，复用既有查询（标签、子任务、项目/工作流、评论列表、任务列表）组装文档，返回 `text/markdown` 附件；`GET /api/issues/{id}/context/export?format=markdown` | Low. 新文件，复用既有权限与查询。 |
| `server/cmd/server/router.go` | 在 `/api/issues/{id}` 组的 `/context` 旁增一行 `r.Get("/context/export", h.ExportIssueContext)` | Low. 仅路由登记。 |
| `server/cmd/multica/cmd_issue_export.go`、`cmd_issue_export_test.go` | 新 CLI 子命令 `multica issue export <id> [-o <path>] [--format markdown]`，通过 `GetBytes` 下载导出文档，不传 `-o` 时输出到 stdout | Low. Own CLI file，独立 `init()` 注册。 |
| `packages/core/api/client.ts` | `exportIssueContext(issueId)`：带 workspace 头请求导出接口，解析 `Content-Disposition` 文件名并返回文本 | Low. 新增方法，不改既有方法。 |
| `packages/views/issues/actions/issue-context-export.ts`、`issue-context-export.test.ts`、`use-issue-actions.ts` | 下载工具与 `exportContext` action（成功/失败 toast） | Low. 新增 action 字段与文件。 |
| `packages/views/issues/actions/issue-actions-menu-items.tsx` | 完整菜单（非侧边栏）在复制操作下方新增「导出上下文」项 | Low. 单个菜单项。 |
| `packages/views/issues/components/issue-detail.tsx` | 标题栏「⋯」菜单左侧新增下载图标按钮，一次点击即导出 | Low. 单个图标按钮。 |
| `packages/views/locales/*/issues.json` | 9 个 locale 的 `actions.export_context` / `export_context_success` / `export_context_failed` 文案 | Low. Copy only. |
| `apps/docs/content/docs/{issues,cli}*.mdx` | 7 个语言版本的「导出上下文」与 `multica issue export` 说明 | Low. Docs only. |

## 工作台两栏布局与容器宽度适配（VTX-431）

文档工作台「规格工作室」与研发工作台「研发 Issue」分区由三栏固定宽度改为「左队列 + 右侧主区」两栏，断点从视口 `xl`（1280px）改为容器查询，第三栏内容收进主区（文档为页签；研发工作台在 VTX-432 去重后关联 Issue 已并入主区详情，无独立第三栏）。不新增接口、表、迁移、配置或依赖。

- `packages/custom-requirements/cockpit/docs/spec-studio.tsx`：外层 `@container/wb`，内层网格 `grid-cols-1 @min-[812px]/wb:grid-cols-[240px_minmax(0,1fr)]`（812 = 左队列 240 + 间距 12 + 主区最小 560；容器查询不能作用于容器自身，故外层容器 + 内层网格）；左栏 `aside` 在窄容器隐藏，顶部出现「素材与归档 (N)」按钮（`data-queue-toggle`），点击以左侧 `Sheet` 打开同一内容；原右栏 Copilot 改为主区「Copilot 文档产物」页签（`data-studio-tab="copilot"`），与「PRD / UED 画布」页签（默认）切换，`applyDraft` 成功后自动回到画布页签；主区 `@container/main`，双屏联动 `@min-[960px]/main:grid-cols-2`，不足时上下堆叠。
- `packages/custom-requirements/cockpit/dev/dev-issue-panel.tsx`：外层 `@container/wb` 与相同的内层两栏网格（`data-issue-panel`）；左队列在窄容器隐藏，顶部出现「队列 (N)」按钮（`data-queue-toggle`）以左侧 `Sheet` 打开同一队列；与 VTX-432 的单队列（研发进度筛选 + 搜索）与详情内关联 Issue / 阶段轨道合并，不改队列语义、表单字段与内容去重口径。
- 保持 `?zone=issues`、`?req=` 等 URL 深链与选中态；页签与队列抽屉开关不改选中态与 URL。
- `packages/custom-requirements/cockpit/docs/copy.ts`、`cockpit/dev/copy.ts`：新增主区页签、队列按钮与抽屉标题文案。
- 测试：`cockpit/docs/docs-workbench.test.tsx`、`cockpit/dev/dev-workbench.test.tsx` 同步更新布局、页签切换、窄容器队列抽屉与深链回归用例。

## 调研工作台资料区对齐原型（MULT-272）

资料区材料详情头部补齐 `原文` / `重新抽取` / `重命名` 操作、元信息 chips 与「已解析 · N 段 · 被 K 个知识页引用 · 原文不可修改」状态行；段落锚点展示来源 / 时间 / 发言人 / 位置（缺省继承材料级来源与采集时间），知识页 / 需求详情 / 审核队列（含冲突裁决）的引文卡统一展示 `材料名 · p-NN` 与锚点四要素。原文正文只读，重命名仅改标题，补录仅解析失败且仅一次。全部改动位于定制包，无新增上游接缝、无数据库迁移、无接口或国际化改动。

- `packages/custom-requirements/cockpit/research/`：`model.ts`（段落元信息与原文只读类型/解析/写入、`knowledgeLinkedToMaterial` 计入证据引用反链）、`evidence-model.ts`（段落四要素解析、`materialSpeakerSummary`、`materialBodyWriteDecision`）、`evidence-references.ts`、`evidence-pipeline.ts`（补录写保护并写入 `原文只读：是`）、`material-paragraphs.tsx`、`material-detail.tsx`、`evidence-reference-card.tsx`、`review-queue.tsx`、`conflict-arbitration.tsx`、`research-workbench.tsx`（冲突裁决传入 `catalog`）、`copy.ts` 及对应测试。
- `server/internal/custom/knowledgebase/{parse.go,parse_test.go}`：解析可选 front-matter `原文只读` 与可多行 `段落元信息`，输出 `original_readonly` 与 `paragraph_meta`；旧文档缺少这两行时按字段缺失兼容。
- 数据格式仅新增两个可选 front-matter 行（`原文只读：是`、`段落元信息：p-NN 来源=…；时间=…；发言人=…；角色=…；位置=…`），不进入 `## 可检索文本`，旧解析器与旧客户端忽略未知字段。

## 调研工作台交付物「生成需求规格」对齐原型（MULT-270）

调研工作台交付物区改为「交付物」头部 + 需求规格说明书汇总卡（标题、签认徽标、版本与覆盖/最近更新/负责人、来源范围与证据回链、更新文档 / 在文档工作台打开）+ 三步生成说明 + 复用说明；「生成需求规格」与「更新文档」打开范围勾选与模板选择弹窗（默认勾选已确认 + 已排期，待确认项可勾选并标「待客户确认」）；需求详情右上新增「生成需求规格」入口与「与文档工作台的衔接」说明卡。生成、版本、门禁与签认仍全部复用文档工作台，不新增存储、接口、表或迁移，不改上游文件。

- `packages/custom-requirements/cockpit/research/spec-handoff-model.ts` + `spec-handoff-model.test.ts`：新增纯模型（`SPEC_TEMPLATES`、`buildSpecScopeOptions`、`buildSpecHandoffParams`、`buildSpecCardModel`、更新时间格式化）。
- `packages/custom-requirements/cockpit/research/generate-spec-dialog.tsx` + `generate-spec-dialog.test.tsx`：新增范围勾选 / 模板选择弹窗。
- `packages/custom-requirements/cockpit/research/{research-deliverable-spec.tsx,requirement-detail.tsx,research-workbench.tsx,copy.ts}` 及对应测试：交付物卡片、弹窗挂载与深链跳转、需求详情入口与交付物跳转。
- `packages/custom-requirements/cockpit/workbench-model.ts` + 测试：`WorkbenchUrlParams.reqPending` 序列化与按 `reqs` 子集过滤。
- `packages/custom-requirements/cockpit/cockpit-page.tsx`、`cockpit/docs/{docs-workbench.tsx,docs-chat-shell.tsx,copy.ts}` + 测试：解析 `reqPending` 并透传 `deliverablePendingRequirementIds`，聊天上下文与首条引用标注「待客户确认」。

## server/internal/custom/workbench + packages/custom-requirements (MULT-267, review queue persistence)

The research workbench review domain (candidate facts, merge proposals, review
records, decided fingerprints and counters) is persisted per project in the
`project_research_review` JSONB document with a `revision` optimistic lock.
`server/internal/custom/workbench/review_state.go` holds the pure merge/decision
rules (dedupe by fingerprint, CP/CF/RR id allocation, legacy localStorage merge,
defer-customer OQ follow-up); `review_store.go` orchestrates the transaction so
a decision locks the review row first and then calls the unchanged
`knowledgebase.WriteEntries` (doc tree lock) in the same transaction, rolling
the whole decision back on a 409. The handler exposes four project-level
endpoints; decisions and legacy imports require a human actor. The frontend
keeps review state in TanStack Query (`use-research-review.ts`) and only reads
the old localStorage key once for an explicit import banner.

Seams in upstream files:

| File | Change | Risk |
| --- | --- | --- |
| `server/migrations/20261226160424_project_research_review.{up,down}.sql` | new table `project_research_review` (no foreign keys/cascades; JSONB object check; PK `(workspace_id, project_id)`); down drops it | Low. Own fork migration. |
| `server/pkg/db/queries/research_review.sql` + `server/pkg/db/generated/{research_review.sql.go,models.go}` | get/get-for-update/insert/update/delete-by-project queries and generated `ProjectResearchReview` model | Low. sqlc-generated surface; regenerate with `make sqlc`. |
| `server/cmd/server/router.go` | four route lines under `/api/projects/{id}`: `GET /research-review`, human-guarded `POST /research-review/{extractions,decisions,legacy-import}` | Low. Registry shape. |
| `server/internal/handler/project.go` | one cleanup call `DeleteProjectResearchReviewByProject` inside `DeleteProject`'s transaction | Medium. In-body seam with no extension point; re-apply after merges touching `DeleteProject`. |
| `server/pkg/db/queries/workspace_delete.sql` + `server/pkg/db/generated/workspace_delete.sql.go` | `deleted_project_research_reviews` CTE in `DeleteWorkspaceLeafData` (no FK, so teardown removes rows) | Low. Additive CTE beside `deleted_delivery_packages`. |
| `server/internal/handler/workspace_delete_manifest_test.go` | `"project_research_review": workspaceDelete` entry in `workspaceDeletionManifest` | Low. Test-only contract. |
| `server/internal/custom/workbench/review_state.go`, `review_store.go`, `review_state_test.go`, `review_store_test.go` | pure review state rules, transaction orchestration, in-memory fakes | Own custom package. |
| `server/internal/handler/workbench_review.go`, `workbench_review_test.go` | thin HTTP adapter (4 MiB body cap, validation/error mapping, human-only guard) and real-DB handler tests | Low. Own file, no upstream counterpart. |
| `packages/custom-requirements/cockpit/research/{research-review-api.ts,use-research-review.ts,review-model.ts,research-workbench.tsx,review-queue.tsx,conflict-arbitration.tsx,review-history.tsx,copy.ts,*.test.tsx}` | lenient review API parsers, TanStack Query hook, server-backed decisions/extractions/legacy import, prototype-aligned queue/arbitration UI and tests | Own custom package; no upstream frontend seam. |

`server/internal/custom/knowledgebase`, `POST /api/workbench/knowledge-entries`
and `POST /api/workbench/knowledge-drafts` are unchanged.

## 调研工作台「缺口与追问」对齐原型（MULT-269）

`packages/custom-requirements/cockpit/research/` 内的缺口与追问屏对齐 `docs/research-workbench-design.html`：头部计数与说明、按提纲展开（7 组 21 项覆盖明细与未覆盖项勾选）、三类缺口项的原因/依据/关联与知识页/需求回链、追问卡片来源短标签、导出弹窗（复制 / 导出 .md）、新材料解析完成后按段落自动匹配并标为已回答、撤销回答与按材料汇总的闭环记录（锚点跳资料区高亮）。追问清单文档升级为 v2 格式并兼容 v1 解析，仍存于 `03 阶段文档` 下的「追问清单」文档。不新增接口、实体、表、迁移、依赖或国际化，**无新增上游接缝**。

| File | Change | Risk |
| --- | --- | --- |
| `packages/custom-requirements/cockpit/research/gap-model.ts`、`gap-model.test.ts` | 提纲覆盖明细 `entryRefs`、缺口关联 `related/secondaryRelated` 与短类标、v2 文档读写（兼容 v1）、段落级匹配、自动匹配/撤销/闭环汇总纯函数与单测 | Low. 定制包内纯函数。 |
| `packages/custom-requirements/cockpit/research/gap-panel.tsx`、`gap-export-dialog.tsx`、`gap-panel.test.tsx` | 头部计数与提纲视图、三类缺口项与关联回链、追问卡片与导出弹窗、自动匹配持久化/revision 冲突重试/撤销、闭环汇总与锚点回调 | Low. 定制包内 UI。 |
| `packages/custom-requirements/cockpit/research/copy.ts`、`index.ts` | 新增缺口与追问中文文案与导出；模块导出补齐新增类型/函数 | Low. 仅定制模块。 |
| `packages/custom-requirements/cockpit/research/research-workbench.tsx` | 仅 `GapPanel` 调用点：`onOpenMaterial(materialId, anchor)` 复用 `selectZone("materials", { material, anchor })`；新增 `onOpenRequirement` 复用 `openRequirement` | Low. 定制包内调用点适配。 |

### MULT-281 文档工作台聊天控件语义与文案收口

文档工作台把「只看产物」与「折叠对话」拆为互斥的三元视图状态（`expanded` / `only-artifacts` / `chat-collapsed`），头部控件提升到 shell 级顶栏，「折叠对话」复用共享 `ChatSurface` 的提示条与 `[data-expand-chat]` 恢复入口；输入框占位符与场景行快捷键提示统一收口在 `cockpit/docs/scenario-model.ts` 的 `docsScenarioComposerPlaceholder` / `docsScenarioComposerHint`，定制文案在 `cockpit/docs/copy.ts`。不新增后端、表、迁移、依赖或 i18n 命名空间。

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/chat/components/chat-input.tsx` | optional `placeholder?: string` prop (destructured as `placeholderOverride`) used only in the normal usable state; `agentAccessRevoked` / `noAgent` / `disabled` / `archived` / `runtimeRequired` keep their existing i18n copy | Low. Additive optional prop; default behavior unchanged when omitted. |
| `packages/views/chat/components/chat-input.test.tsx` | placeholder override / default / blocked-priority tests | Low. Test only. |
| `packages/custom-requirements/pipeline-console/chat-surface.tsx` | optional `placeholder?: string` prop forwarded to `ChatInput`; other `ChatSurface` callers unaffected | Low. Additive passthrough in the custom package. |
| `packages/custom-requirements/cockpit/docs/{docs-chat-shell.tsx,scenario-model.ts,scenario-switcher.tsx,copy.ts}` | view state machine, promoted shell header, scenario-aware placeholder/hint, aligned starter/empty/sidebar/replay copy | Low. Own custom package. |

Known difference (not implemented this round): the prototype note 「智能体决定可用场景与产物形态」 has no backend capability matrix (`/api/workbench/assistant/config` only exposes agents and per-kind bindings), so all five scenarios remain selectable for every agent; no misleading footnote is shown in the scenario menu.

## 新建任务时提示「可能关联任务」（VTX-447）

新建任务（手动弹窗、CLI、公共 MCP）时按标题、描述、附件异步检索可能关联的已有任务，最多展示 3 条并给出可解释的关联原因；支持查看、追加评论、建立关联或忽略继续创建。关联关系持久化在 `issue_relation_link`，详情页「关联任务」分组展示并可取消。不新增三方件；语义判断复用服务端已有的一次性模型调用层 `server/pkg/llm`（`MULTICA_LLM_*`），未配置或失败时降级为关键词相似度。

| File | Change | Risk |
| --- | --- | --- |
| `server/migrations/20261228014203_issue_relation.{up,down}.sql`、`20261228014204_issue_relation_unique_idx.*`、`20261228014205_issue_relation_target_idx.*` | 新表 `issue_relation_link` 及两个 CONCURRENTLY 索引（无外键，删除由应用层清理） | Low. 新增表。 |
| `server/pkg/db/queries/issue_relation.sql`（`issue_relation_link` 表）、`issue.sql`、`workspace_delete.sql`、生成代码 | 关系 CRUD、候选召回查询；删除任务/工作区时清理关联行 | Low. 新增查询 + 清理 CTE。 |
| `server/internal/handler/issue_relation.go` | 新增 `ListIssueRelations` / `CreateIssueRelation` / `DeleteIssueRelation` / `SuggestIssueRelations`，含 LLM 提示、输出校验与关键词降级 | Medium. 新文件，按既有权限与可见性过滤。 |
| `server/internal/handler/issue.go`、`server/internal/service/issue.go` | `CreateIssueRequest.Relations` 与事务内写入关系（parent/dependency 同步结构边） | Low. 可选字段，旧请求行为不变。 |
| `server/cmd/server/router.go` | 注册 `/api/issues/{id}/relations`、`DELETE .../relations/{relationId}`、`POST /api/workspaces/{id}/issue-relation-suggestions` | Low. 路由登记。 |
| `server/cmd/multica/cmd_issue.go` | `issue create` 创建前打印建议（不阻断）；新增 `--link`、`--relation-type`、`--no-relation-suggestions` | Low. 新增参数。 |
| `server/internal/publicmcp/tools.go`、`handlers.go` | `create_issue` 增加 `link_issue`、`relation_type` 与响应 `relation_suggestions` | Low. 可选参数与附加字段。 |
| `packages/core/{api/client.ts,api/schemas.ts,issues/relations.ts,issues/queries.ts,types/*.ts,modals/store.ts,package.json}` | 关系接口、schema、类型、查询/变更 hook、modal 类型与导出路径 | Low. 新增接口与类型。 |
| `packages/views/issues/components/{use-issue-relation-suggestions.ts,issue-relation-suggestion-panel.tsx,create-issue-relation-suggestions.tsx}` | 建议检索 hook、方案 A 内联面板（高相似提示条 + ≤3 条列表） | Low. 新组件，无结果不渲染。 |
| `packages/views/modals/{create-issue.tsx,issue-picker-modal.tsx,add-issue-relation.tsx,registry.tsx}` | 手动新建弹窗接入建议面板与随创建提交关系；手动添加关联弹窗 | Medium. 既有新建弹窗与选择器加可选插槽，行为向后兼容。 |
| `packages/views/issues/components/issue-blockers.tsx`、`utils/relations.ts` | 详情页「关联任务」分组：类型、原因、来源与取消关联 | Low. 新增分组，原有分组不变。 |
| `packages/views/locales/*/{issues,modals}.json` | 9 个语言包新增建议面板与关联任务文案 | Low. Copy only. |

## Password sign-in and two-step verification

Self-hosted password modes retain member enrollment, password sessions, and
password reset in the mode that uses email codes. Two-step verification and
passkeys are available with the upstream email-code and Google sign-in flow.

| File | Change | Risk |
| --- | --- | --- |
| `server/cmd/server/router.go` | Mount password routes and password cookie checks. Only mount upstream sign-in and two-step verification routes outside password mode. | **High.** Verify both route families and preserve their authentication and rate-limit middleware after a merge. |
| `server/internal/handler/config.go` | Report password mode and its enrollment options. Advertise passkeys only when their routes are mounted. | Medium. Keep the client and router in sync. |
| `server/internal/handler/password.go` | Refuse password sign-in for accounts with two-step verification enabled. Require a current browser session and CSRF proof for CLI approval in password mode. | **High.** Switching sign-in modes must preserve account protections. |
| `server/internal/handler/auth.go`, `server/internal/handler/two_factor.go`, `server/internal/handler/two_factor_passkey.go` | Bind the first step's personal-account eligibility to the stored challenge digest. Require HTTPS at completion. Direct passkey sign-in verifies the user independently. | **High.** A shared code or unverified Google email must never grant personal-account access. |
| `server/internal/auth/session.go` | Preserve the verified browser claim on cookie renewal and strip it on bearer renewal. | **High.** Check both renewal paths when changing session claims. |
| `server/internal/handler/cli_login_code.go`, `server/pkg/db/queries/cli_login_code.sql`, `server/migrations/20261229022248_cli_login_password_session.{up,down}.sql` | Bind the one-time CLI code to the password session version. Validate that version at exchange and carry it into the CLI session. | **High.** Password changes invalidate both outstanding codes and issued CLI sessions. |
| `server/internal/handler/two_factor_test.go`, `server/internal/handler/cli_login_code_test.go`, `server/internal/auth/session_test.go` | Cover two-step browser eligibility, password revocation, and session renewal. | Low. Regression tests only. |
| `packages/core/config/index.ts` | Expose the server's password-mode settings to the client. | Low. Configuration only. |
| `packages/views/auth/login-page.tsx` | Render the password form for password modes while keeping CLI confirmation and account handoff. | **High.** The upstream login state machine changes frequently. |
| `packages/views/settings/components/account-tab.tsx`, `use-settings-tabs.ts` | Show two-step verification only in upstream sign-in mode, and expose password changes in password modes. | Medium. Settings visibility follows the server. |
| `packages/views/whats-new/use-whats-new.ts`, `releases-fork.ts` | Filter the two-step verification announcement in password modes. | Low. Upstream release content stays intact. |

## Unified issue creation

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/modals/create-issue.tsx` | Keep direct creation and the eligible agent-assisted submission in the same dialog. Preserve workflow defaults, squad setup, suggested links, and draft recovery when a label is removed. | **High.** Recheck both submission paths when upstream changes the form. |
| `packages/views/inbox/components/quick-create-recovery.ts` | Restore the original assignee, fields, and accessible attachments in an isolated unified draft. | Medium. Keep both recovery actions compatible with existing notifications. |

## Chat session deletion and wakeups

| File | Change | Risk |
| --- | --- | --- |
| `server/internal/service/chat_session_delete.go` | Delete sharing records scoped to the workspace and session in the same transaction as session deletion. | **High.** Reapply the cleanup if upstream moves or splits session deletion. |
| `packages/views/chat/components/use-chat-conversation.ts` | Pass the viewing timezone when sending a message and expose when the session's wakeup data has loaded. | **High.** Preserve the send option in upstream submission changes. |
| `packages/views/chat/components/chat-conversation-body.tsx` | Connect the chat input's wakeup indicator to the latest wakeup and acknowledge it after a message is accepted. | **High.** Recheck the input and send entry point after a merge. |
## 文档工作台进入默认新会话 + 其他场景分类（MULT-291）

文档工作台主聊天视图进入/刷新时默认落到新对话空态（清共享 `activeSessionId` 与 `DRAFT_NEW_SESSION` 草稿槽，`?view=review` 专注审阅入口除外；内部二级视图与对话往返不重置，显式 `?scenario=` / `?req=` / `?reqs=` / `?reqPending=` 入口语义保持）。会话场景增加只读分类「其他」：仅显式绑定五个写作场景的会话归属对应场景，无绑定/非法/跨项目会话归入「其他」；侧栏「最近对话」标注会话所属场景，选中「其他」会话时场景区显示「其他」，右侧渲染专用面板（来源说明、会话概要、新开文档场景/转为写作场景），不渲染 PRD / session-transcript / 拆分产物与生成中/旧错误条；输入区拦截发送、不调用 `/api/workbench/assistant`、不写绑定。场景绑定本轮保留浏览器 `localStorage`，不做服务端持久化（无后端/表/迁移/API 改动）。

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/chat/components/chat-thread-list.tsx` | 可选 prop `renderRowMeta?: (session: ChatSession) => ReactNode`，在行第二行元信息区开头渲染附加标记；不传时行渲染与现状完全一致 | Low. 上游可选接缝，默认 undefined 行为不变；无自定义逻辑进入上游。 |
| `packages/views/chat/components/chat-thread-list.test.tsx` | 新增 `renderRowMeta` 有/无对照测试 | Low. 仅测试。 |
| `packages/custom-requirements/pipeline-console/chat-surface.tsx` | `ChatSessionsRail` 新增可选 `renderSessionMeta` 并透传为 `ChatThreadList` 的 `renderRowMeta`；消息列表快捷操作改走组件内 `handleSend`，使 `sendOverride` 生效 | Low. 自有定制包薄适配，既有调用方零影响。 |
| `packages/custom-requirements/cockpit/docs/docs-shell-sidebar.tsx` | 新增可选 `sessionLabel?: (session: ChatSession) => ReactNode` 并传给 `ChatSessionsRail` | Low. 自有定制包。 |
| `packages/custom-requirements/cockpit/docs/docs-entry-session.ts`、`docs-entry-session.test.ts` | 新增 `resetDocsChatEntryState(store?)` 幂等复位 helper 及单测 | Low. 自有定制包。 |
| `packages/custom-requirements/cockpit/docs/docs-workbench.tsx` | 挂载一次性会话复位（`initialView !== "review"`）；二级壳侧栏传入同一会话标注函数 | Medium. 入口行为变更（跨入口取舍见交付说明）。 |
| `packages/custom-requirements/cockpit/docs/scenario-model.ts`、`scenario-model.test.ts` | 新增 `DOCS_OTHER_CATEGORY_ID` / `DocsSessionCategoryId` / `DocsSessionCategoryMeta` / `DOCS_OTHER_CATEGORY` / `isDocsSessionCategoryId` / `resolveDocsSessionCategory` / `docsSessionCategoryLabel`；composer placeholder 支持 `otherSession`；绑定写入仍只接受五个写作场景 | Low. 纯模型，兼容既有存储键与旧纯字符串绑定。 |
| `packages/custom-requirements/cockpit/docs/scenario-chat.ts` | 新建会话时先写场景绑定再 `setActiveSession`；新增 `onScenarioBound` 回调与 `otherSession` 发送兜底拦截 | Medium. 发送链路顺序调整与双重守卫。 |
| `packages/custom-requirements/cockpit/docs/docs-chat-shell.tsx` | 其他分类派生、场景区/菜单/切换弹窗、右侧其他面板分支、generating/error 抑制、发送拦截、侧栏场景标注、绑定回调刷新 | Medium. 自有定制包核心壳逻辑。 |
| `packages/custom-requirements/cockpit/docs/docs-other-session-panel.tsx`、`docs-other-session-panel.test.tsx` | 新增「其他」专用右侧面板纯展示组件（`data-other-session-*` 钩子）及单测 | Low. 自有定制包。 |
| `packages/custom-requirements/cockpit/docs/scenario-switcher.tsx` | `ScenarioMenu` `currentId` 支持 null + 可选 `otherNote`；`pendingSwitchNames` 可选 `fromLabel` | Low. 自有定制包。 |
| `packages/custom-requirements/cockpit/docs/copy.ts` | 新增 `DOCS_COPY.otherSession` 中文常量 | Low. 仅文案常量。 |
| `packages/custom-requirements/cockpit/docs/docs-chat-shell.test.tsx`、`docs-workbench.test.tsx` | 其他会话渲染/拦截/转换/新开/侧栏标注用例；入口复位/刷新/专注审阅/二级视图往返/显式参数回归；调整预置会话用例 | Low. 仅测试。 |

## v0.18.0 integration

| File | Change | Risk |
| --- | --- | --- |
| `packages/views/layout/v1-sidebar.tsx`, `v1-sidebar.test.tsx`, `v1-settings-sidebar.tsx`, `packages/views/experience-feedback/experience-feedback-rail.tsx` | Keep boards, workbench, feedback and visible infrastructure and administration groups in the optional sidebar. | High. Reuse the same permission checks in both sidebar modes. |
| `packages/views/layout/app-rail.tsx`, `dashboard-layout.tsx`, `e2e/app-rail-labels-locales.spec.ts` | Retain adjustable labels, full accessible names and shortcut hints on the desktop rail. | Medium. Check all languages at wide and compact sizes. |
| `packages/views/projects/components/project-detail.tsx`, `project-workbench.tsx` | Keep the return link and injected project action through conversation and task view changes. | Medium. Exercise both project layouts. |
| `packages/views/search/{root-view.tsx,use-root-model.ts,use-settings-search.ts}` | Resolve specific settings links before generic feature aliases. | Medium. Check keyboard navigation and localized queries. |
| `server/internal/service/task.go`, `server/pkg/db/queries/{chat,chat_admin}.sql` | Keep workbench execution sessions out of private chat lookups and pending indicators. Exclude retired group discussions from personal chat history. | High. Keep workspace and agent checks when inserting sessions and updating resume state. |
| `server/internal/migrations/migrations_lint_fork_test.go`, `scripts/test-go.sh` | Retain shipped migration names and run migration tests in their own bounded group. | High. Keep new duplicate numbers blocked and verify fresh and upgraded databases. |
| `scripts/install.test.sh`, `scripts/test-go.test.sh` | Exercise install permissions as an ordinary user and retain the affected-package selector alongside full CI. | Medium. Always run the workspace SQL guard on the handler lane. |

## Scoped GitLab task requests

- `server/internal/handler/repository_activity_relay.go` shares bounded project resolution with the activity board and limits busy retries to reads.
- `server/internal/handler/code_host_api.go` binds the task's live repository and credential checks to the scoped resolver (high-risk authorization seam).
- `server/internal/handler/code_host_pull.go` connects typed merge requests to the verified project and existing authenticated transport (high-risk dispatch seam).
- `server/internal/handler/gitlab_task_integration_test.go` exercises the handler with a synthetic squad retry and a private GitLab fixture.
- `server/cmd/multica/cmd_repo_api.go` describes the verified numeric project forms in command help.

## server/internal/custom/feedbackattachment

The feedback hub grants access per file. Reviewers can recover eligible legacy
inline images. Hub tasks use CLI metadata for source-bound files. For historical inline
images the server checks the human trigger and the uploader's original
submission without writing data on read. New images are bound when the
reporter saves a feedback body in the source workspace.
Run the package tests and handler tests matching `TestFeedback(Hub|BindPasted)`.

| Integration point | Rationale |
| --- | --- |
| `server/internal/handler/experience_feedback_hub.go` | Verify membership and the human trigger for historical images before issuing a scoped download. |
| `server/internal/handler/experience_feedback_detail.go` | Bind new inline uploads in the edit transaction and check web link eligibility per file. |
| `server/internal/handler/experience_feedback.go` | Bind pasted images during creation and check unrelated bindings during upload replay cleanup. |
| `server/internal/handler/experience_feedback_attachment_access_test.go` | Exercise real detail, download and metadata handlers with mixed evidence and different credentials. |
| `server/internal/handler/experience_feedback_inline_test.go` | Exercise the CLI download capability, history, creation, edit and replay paths using an isolated database. |

## WeLink delivery log (VTX-524)

- `apps/web/app/[workspaceSlug]/(dashboard)/settings/settings-route-page.tsx` — supply the delivery log slot.
- `apps/web/app/globals.css` — scan the custom log for Tailwind utilities.
- `apps/desktop/package.json` — link the shared custom log package.
- `apps/desktop/src/renderer/src/pages/settings-page.tsx` — supply the same slot in the desktop settings shell.
- `packages/core/welink-notify/queries.ts` — export the existing delivery decoder.
- `packages/views/package.json` — expose the existing board scroll container and table pager.
- `packages/views/settings/components/settings-page.tsx` — give the notification tab a bounded height.
- `packages/views/welink-notify/index.ts` — expose the slot and shared cell primitives.
- `packages/views/welink-notify/components/log-tab.tsx` — delegate rendering to the app-provided log.
- `packages/views/welink-notify/welink-notify-page.tsx` — mount the log for the selected workspace.
- `packages/views/welink-notify/welink-notify-page.test.tsx` — relocate log assertions alongside the custom component.
- `server/internal/handler/welink_notify_fork.go` — high-risk seam after workspace authorization, delegate paged reads and reuse the legacy row decoder.
- `server/migrations/20261230033624_welink_log_workspace_page_idx.{up,down}.sql` — workspace cursor ordering.
- `server/migrations/20261230033641_welink_log_attempt_idx.{up,down}.sql` — latest attempt per delivery.
- `server/cmd/migrate/index_cleanups_fork.go` — register retry cleanup for both concurrent indexes.

## Feedback comment images (VTX-549)

- `server/migrations/20261230120000_experience_feedback_comment_attachment.{up,down}.sql` — add `attachment.feedback_comment_id`; images bind to both the comment and its feedback so hub access and feedback deletion cleanup reuse the existing path.
- `server/migrations/20261230120100_attachment_feedback_comment_idx.{up,down}.sql` — partial index on `feedback_comment_id`; registered in `server/cmd/migrate/index_cleanups_fork.go`.
- `server/migrations/20261230120200_experience_feedback_comment_allow_empty.{up,down}.sql` — allow an image-only comment with empty text; the handler still requires text or an image.
- `server/pkg/db/queries/attachment.sql`, `server/pkg/db/generated/attachment.sql.go` — `ListFeedbackCommentAttachments` and `BindAttachmentsToFeedbackComment`; `ListFeedbackAttachments` excludes comment images.
- `server/internal/handler/experience_feedback_detail.go` — create comments accepts `attachment_ids` (images only, ≤9, ≤10 MiB, uploader-owned, unbound), lists comment images with the same per-file visibility as feedback attachments, and allows image-only comments.
- `server/internal/handler/experience_feedback_comment_images_test.go` — comment image create/list/validation and cross-workspace access tests.
- `packages/core/experience-feedback/types.ts`, `packages/core/api/client.ts` — parse comment attachments and send `attachment_ids`.
- `packages/views/experience-feedback/feedback-comment-composer.tsx`, `feedback-errors.ts` — pick/paste/drop image upload (PNG/JPEG/GIF/WebP/BMP/AVIF, ≤9, ≤10 MiB) with validation toasts; submits active attachment ids.
- `packages/views/experience-feedback/feedback-comment-thread.tsx`, `feedback-comment-content.tsx` — render inline images and standalone thumbnails with click-to-preview original; plain text comments unchanged.
- `packages/views/experience-feedback/feedback-detail-sheet.tsx` — keeps the composer mounted across tabs so an unsent image draft survives tab switches.

## WeLink recipient group robot webhook (VTX-561)

- `server/migrations/20261230140000_welink_notify_group_webhook.{up,down}.sql` — add `welink_notify_group.webhook_url`; a non-empty value marks the group as a WeLink group robot.
- `server/internal/integrations/welink/groups.go` — `Group.WebhookURL`, `ParseWebhookURL` (validates a WeLink group assistant URL and extracts its token), `ExpandGroupRecipients` (a webhook group expands to one `group` recipient by group id, member groups to `dm` recipients).
- `server/internal/integrations/welink/store.go` — enqueue resolves groups through `ExpandGroupRecipients`, stores `recipient_kind` per row, and the worker sends `group` rows through `Sender.SendWebhook` using the webhook URL read at send time.
- `server/internal/handler/welink_notify_fork.go`, `welink_notify_fork_test.go` — groups carry `webhook_url`; validation requires members or a valid WeLink webhook URL.
- `server/internal/custom/welinklog/log.go`, `log_test.go` — delivery log names group robot rows by group name and filters them by group.
- `packages/core/welink-notify/queries.ts` — `webhook_url` on recipient groups and group inputs.
- `packages/views/welink-notify/components/groups-tab.tsx`, `welink-notify-page.tsx`, `welink-notify-page.test.tsx`, `locales/{en,zh-Hans}.json` — group dialog switches between members and group robot webhook; cards show a group robot badge.
- `packages/custom-overview/welink-log/log-tab.tsx` — group robot deliveries resolve to their group name.
- `docker-compose.selfhost.yml`, `docker-compose.vertex-harness.yml`, `.env.example` — pass `MULTICA_WELINK_WEBHOOK_ENABLED` to the backend.

## WeLink 通知中心 MCP（VTX-564）

为内部智能体提供 Streamable HTTP MCP 端点 `POST /api/welink/mcp`，暴露 `welink_send_notification` 与 `welink_get_delivery` 两个工具，把简报发到发起人本人已绑定的 WeLink 通知中心并查询投递状态。身份来自 daemon claim：任务运行前由 claim 为该次运行签发仅含任务与发起成员的短时 HS256 token；端点每次请求重新校验运行与成员归属，无法确认身份则拒发。收件人固定为发起人本人（无收件人参数，未知参数直接拒绝），任务引用校验工作区与私有项目可见性。发送复用现有 `welink_push_queue` / `welink_delivery_log` / sender 重试与配额 / 投递日志，按幂等键唯一入队、事务内 advisory lock 串行化每分钟 20 条限频并记录 `source=agent`、`agent_id`、`task_id`；查询仅返回本工作区、本发起人的记录，mock 上游明确返回 `simulated` 而不报真实受理。原告警与阻塞通知链路、个人扫码/工号绑定、企业凭证、历史记录与管理员连接测试保持不变；连接测试响应带 `config` / `binding` / `service` 阶段。

共享 MCP 工具页不再提供 WeLink 专属添加选项：服务端关闭了旧 `{"type":"welink"}` 的新建与配置替换（新建/将普通 MCP 改为该类型/重新提交已移除配置均返回明确提示），历史条目仅保留读取、改名、解绑、删除与 claim 运行兼容，不做批量删除；当前工作区检查为 0 条历史引用。独立端点与运行凭证逻辑保留给三期原生应用接入复用。通知策略与模板仅面向 `ops_alert` / `blocked_task`，智能体通知只出现在投递日志与筛选中；投递日志按 `source` 区分系统策略与智能体，并展示智能体名称与独立图标。

| 路径 | 用途 | 风险 |
| --- | --- | --- |
| `server/internal/custom/welinkmcp/protocol.go`、`protocol_test.go` | 内置 MCP 协议与工具契约（严格参数校验、无收件人参数、脱敏错误） | Low. 新 fork-owned 包，不依赖 handler。 |
| `server/internal/handler/welink_mcp_fork.go`、`welink_mcp_fork_test.go` | 运行级 token 签发/校验、claim 覆盖、工具后端（绑定、任务引用可见性、入队、投递查询、mock 标记）与集成/并发测试 | Low. Fork-owned handler 文件。 |
| `server/internal/integrations/welink/contract.go`、`store.go` | 新增 `agent_notification` 事件、`EnqueueAgentNotification`（幂等唯一入队、事务内限频锁）、`GetAgentNotification`；`catalog.go` 保持策略事件仅 `ops_alert` / `blocked_task` | Low. 仅追加事件与函数，既有策略/告警路径不变。 |
| `server/migrations/20261230111955_welink_agent_notification{.up,.down}.sql`、`20261230111956_welink_agent_notification_idem_idx{.up,.down}.sql` | 队列来源/智能体/任务/发起人/幂等键列与事件约束、策略事件约束、智能体通知幂等唯一索引 | Low. 新列带默认值；索引独立 CONCURRENTLY 文件。 |
| `server/internal/handler/daemon.go` | claim 组装 MCP 配置后在已有 verified 分支追加一行 `addWelinkMCPForClaim` | Low. 上游函数体内一行 seam。 |
| `server/cmd/server/router.go` | 注册 `POST /api/welink/mcp`（运行级 bearer 自行校验） | Low. 仅路由登记。 |
| `server/internal/handler/relay_resources.go`、`workspace_mcp_api.go` | `checkRelayMCPConfig` 拒绝新建/转换为 `{"type":"welink"}`；更新历史条目仅允许改名（配置替换、扩权被拒） | Low. 两处分支，保留历史条目读取/解绑/删除/运行兼容。 |
| `packages/views/common/mcp-server-row.tsx`、`packages/views/settings/components/mcp-tab.tsx` | 历史 `welink` 行仅显示改名/删除，不显示替换配置与测试连接 | Low. 仅按 transport 隐藏操作。 |
| `server/internal/handler/welink_install_fork.go`、`welink_install_fork_test.go` | 管理员连接测试失败响应补充 `stage`（config / binding / service） | Low. 追加字段。 |
| `server/internal/custom/welinklog/log.go`、`log_test.go` | 投递日志追加 `source` / `agent_id` / `agent_name` / `task_id` | Low. 追加字段。 |
| `packages/core/welink-notify/queries.ts`、`packages/views/welink-notify/*`、`packages/custom-overview/welink-log/*` | 策略/模板事件与投递日志事件分开；策略新建默认 2h、未保存行不显示最近投递；日志区分系统/智能体来源、展示智能体名与 Bot 图标、模拟投递标记 | Low. 追加事件常量与展示分支。 |
| `packages/views/locales/welink-notify`、`packages/views/welink-notify/locales` | 智能体通知事件与模拟状态文案 | Low. Copy only. |

## WeLink group robot roster and @ mentions (VTX-561)

- `server/migrations/20261230111000_welink_notify_group_roster.{up,down}.sql` — add `welink_notify_group.roster` and `at_accounts`.
- `server/internal/integrations/welink/groups.go` — `RosterMember`, roster/at-account normalization and validation (roster requires a webhook, max 500 members, max 10 mentions, mentioned accounts must be in the roster).
- `server/internal/integrations/welink/contract.go`, `upstream.go`, `sender.go` — webhook request carries `isAt` / `atAccounts` and prefixes `@account` mentions in the text (500-character limit).
- `server/internal/integrations/welink/store.go` — the worker reads the group's `at_accounts` at send time and passes them to the webhook sender.
- `server/internal/handler/welink_notify_fork.go`, `welink_notify_fork_test.go`, `welink_push_fork_test.go` — groups persist `roster` / `at_accounts`; worker test asserts the mention fields.
- `packages/core/welink-notify/queries.ts` — `roster` and `at_accounts` on recipient groups and inputs.
- `packages/views/welink-notify/roster.ts`, `roster.test.ts` — parses the uploaded Excel roster (`read-excel-file`) by the 账号 column and extracts member info.
- `packages/views/welink-notify/components/groups-tab.tsx`, `welink-notify-page.tsx`, `welink-notify-page.test.tsx`, `locales/{en,zh-Hans}.json` — group robot dialog uploads the roster, lists members, and selects up to 10 accounts to @.

## WeLink 原生 Connected App（VTX-577）

把 WeLink 作为原生个人身份应用（slug `welink`，provider `multica_native`）接入 Connected Apps：复用实例级 `welink_installation`、用户级 `welink_user_binding`、`welink_push_queue` / `welink_delivery_log` 与 `EnqueueAgentNotification` / `GetAgentNotification`；智能体经 `multica_apps` 网关发现与调用 `welink_send_notification`（写操作）和 `welink_get_delivery`（读操作）。首版仅只读与允许发送，新授权默认只读；旧 `confirm_writes` / `confirm` 值在归一化前被识别为需重新授权，不静默提权。收件人始终是可信运行发起人本人（`trigger_owner` 为自动化触发器创建人并提示；`rule_owner` / `owner_fallback` / 无可信发起人拒发拒查），每次调用重验任务、成员、授权、目录策略与绑定。目录禁用时禁止发现与调用；应用网关关闭时保留个人绑定/解绑入口。投递侧持久化实际 `upstream_mode`，旧数据无模式时显示未知；`app_tool_call` 通过定制关联表 `welink_app_call_delivery` 精确关联 `delivery_id`，并在通用 `app_tool_call.result_ref` 保留投递 ID 作为关联失败时的可追溯/可恢复回退（不落正文与凭证，不重复发送）。迁移标记与智能体授权在同一事务内提交，标记读写失败或目录/授权状态无法确认时旧路径与旧凭证按失败关闭处理；已确认未迁移的历史条目继续兼容。旧 `{"type":"welink"}` 条目在智能体改用 Connected App 后不再注入，避免同时暴露两条发送路径；独立端点暂留兼容历史条目。

| 路径 | 用途 | 风险 |
| --- | --- | --- |
| `server/internal/custom/welinkapp/*` | WeLink 原生应用适配：工具定义（复用 `custom/welinkmcp` 契约）、授权判定 `Decide`、显式可信来源 `IsTrustedInitiator`、任务级 `VerifyInitiator`（校验 trigger_owner 的真实触发器/唤醒归属）、绑定状态 `BindingStateOf`、发送/查询、投递状态与脱敏原因、`MarkAgent` / `MarkAgentTx` 迁移标记、`LookupCallDeliveries`（关联缺失时按 `result_ref` 回退并自愈） | Low. 新 fork-owned 包，依赖既有 WeLink 业务包与 `util`，不依赖 handler。 |
| `server/internal/connectedapps/welink_gateway.go`、`catalog.go`、`dingtalk.go`、`service.go`、`gateway.go`、`requests.go` | curated 登记与 `DefaultLevelFor`；`NativeApps` / `IsWeLinkApp` / overlay / `resolveAccount`；网关 `apps_list` / `apps_search_tools` / `apps_get_tool` / `apps_run_tool` 分支与 WeLink 授权/审计；`recordCall` 返回调用 id 并在事件前写入关联（失败重试一次，不重发）；`CatalogStrict` 供旧路径鉴权在目录读取失败时失败关闭；WeLink 专用逻辑收进独立文件，`gateway.go`/`service.go` 只留薄调用 | Medium. 上游包内薄分支，逐处登记；不改其他应用的 `Decide` 语义。 |
| `server/internal/handler/connected_apps.go`、`welink_install_fork.go`、`welink_app_test.go` | 目录常见应用加 `welink`；overview 合成个人连接（`welinkPersonalConnection` 在 fork-owned handler 文件）；`UpdateAgentApps` 拒绝 team scope、默认只读，并在同一事务内写入迁移标记（失败回滚授权）；`ListIssueAppCalls` 附带 WeLink 投递状态；集成测试 | Medium. 上游 handler 薄分支。 |
| `server/internal/handler/welink_mcp_fork.go`、`welink_mcp_fork_test.go` | 旧 MCP 复用 `welinkapp` 状态/原因；迁移标记/应用行存在或状态读取失败时从 claim 移除旧 `{"type":"welink"}` 条目；旧端点对已迁移智能体执行目录/授权/等级与可信发起人/绑定重校验，迁移/目录读取失败时失败关闭；`ResolveWeLinkIssue` / `WeLinkIssueURL` 适配 | Medium. 仅追加兼容分支。 |
| `server/internal/integrations/welink/installation.go`、`store.go` | `UserBinding.ID`；队列与投递日志持久化 `upstream_mode`；`AgentDelivery.Mode` 读取最新投递模式并回退队列模式；worker 写入实际模式 | Low. 仅追加列与字段，既有策略/告警链路不变。 |
| `server/internal/custom/welinklog/log.go`、`packages/core/welink-notify/queries.ts`、`packages/custom-overview/welink-log/log-tab.tsx` | 投递日志返回并展示持久化 `upstream_mode`：模拟 / 真实受理 / 模式未知，不按当前配置反推历史 | Low. 追加字段与展示分支。 |
| `server/cmd/server/welink_push.go`、`server/cmd/migrate/index_cleanups_fork.go` | 启动后把 WeLink 适配器挂到 `ConnectedApps`；登记并发索引清理 | Low. 启动装配与清理登记。 |
| `server/migrations/20261231063729_welink_connected_app{.up,.down}.sql`、`20261231063731_welink_connected_app_delivery_idx{.up,.down}.sql`、`20261231074515_welink_agent_migration{.up,.down}.sql`、`20261231084751_welink_app_call_result_ref{.up,.down}.sql` | `welink_push_queue.upstream_mode`、`welink_delivery_log.upstream_mode`、`welink_app_call_delivery` 关联表与索引、`welink_agent_migration` 迁移标记表、`app_tool_call.result_ref` 回退引用列 | Low. 可空列 + 新表，无外键；索引独立 CONCURRENTLY 文件。 |
| `server/pkg/db/queries/connected_apps.sql`、`workspace_delete.sql` 及生成文件、`server/internal/handler/workspace_delete_manifest_test.go` | `InsertAppToolCall` 返回 id 并写入 `result_ref`；工作区删除清理 `welink_app_call_delivery` / `welink_agent_migration` 并登记清单 | Low. 查询签名与清理登记。 |
| `packages/views/apps/components/welink-bind-dialog.tsx`、`welink-binding-card.tsx`、`connect-app-dialog.tsx`、`app-accounts-card.tsx`、`disconnect-account-dialog.tsx`、`apps-page.tsx`、`common/composio-toolkit-logo.tsx` | 合并为一张目录卡：抽取扫码/工号绑定弹窗、重新绑定前提示替换影响所有工作区、解绑提示影响所有工作区及个人系统通知/智能体通知/自动化、影响列表标明仅当前工作区可见且空/失败不作零、Connected Apps 关闭或目录不含 WeLink 时保留绑定卡片、公共 Logo 组件统一复用 `welink-logo.ts` 高清资源 | Medium. Fork-owned 组件 + 上游 `connect-app-dialog` / `app-accounts-card` / `disconnect-account-dialog` / `apps-page` / `composio-toolkit-logo` 薄分支。 |
| `packages/views/common/native-app.ts`、`packages/views/apps/components/app-agents-card.tsx`、`app-capabilities-card.tsx`、`packages/views/agents/components/*`、`packages/views/apps/lib/agent-apps.ts` | 原生应用类型；拆分「仅个人账号」与「依赖本地 CLI」判断，WeLink 不检查 Lark CLI；WeLink 能力面板仅查询/发送、只读/允许发送选择、默认只读、旧确认值提示重新授权、绑定/授权范围说明 | Medium. 上游组件薄分支，复用现有选择器与令牌。 |
| `packages/core/types/connected-apps.ts`、`packages/core/api/schemas.ts`、`packages/views/issues/components/issue-apps-section.tsx`、`packages/custom-overview/welink-log/log-tab.tsx` | 任务「应用」与投递日志展示 WeLink 投递状态（入队/重试/模拟/已受理/失败/过期/未知）与 delivery_id 关联；调用逐次计数、投递按 delivery_id 去重；「已受理」保留短标签，说明放在可 hover/键盘 focus 的黑色 Tooltip；模拟上游提示只说明当前新发送，历史按行状态展示 | Low. 可选字段与展示分支。 |
| `packages/views/welink-notify/locales/{en,zh-Hans}.json` | WeLink 绑定/解绑提示、授权级别、投递状态文案、当前发送模式提示 | Low. Copy only. |

## Dispatch receipts, session evidence and crash recovery

| Integration seam | Purpose and merge risk |
| --- | --- |
| `server/internal/custom/dispatchcli/`, `server/cmd/multica/{cmd_issue,cmd_issue_wakeup,cmd_issue_wakeup_test}.go` | Expose caller-selected request IDs and read-only receipt lookup through the authenticated CLI. |
| `apps/docs/content/docs/{cli,issue-wakeups}*.mdx`, `server/internal/service/builtin_skills/multica-platform/references/issues.md` | Explain how to reuse a stable ID and reconcile uncertain outcomes. |
| `apps/docs/content/docs/environment-variables*.mdx` | Describe operator-reviewed quota scopes in every locale. |
| `server/internal/custom/{runrecovery,sessionevidence,processbinding,processproof}/` | Own request binding, authorization snapshots, operator-reviewed quota scopes, bounded read-only observation and synthetic tests. |
| `server/cmd/server/router.go`, `server/internal/handler/dispatch_receipts.go` | Mount authorized issue receipt reads and negotiate restart evidence. |
| `server/internal/handler/issue_wakeup.go`, `server/internal/handler/task_lifecycle.go` | Pass opt-in request keys to normal admission and map replay, conflict and observation responses. High risk at mutation gates. |
| `server/internal/service/issue_blocker.go`, `server/internal/service/issue_wakeup.go`, `server/internal/service/issue_wakeup_join.go`, `server/internal/service/issue_wakeup_manage.go` | Bind manual, timer and callback intents before commit. High risk at enqueue and join. |
| `server/internal/service/task.go` | Recheck dispatch, quota and replay eligibility during claim, start, rerun, failure and recovery. High risk at transaction boundaries. |
| `server/internal/handler/agent.go`, `server/internal/handler/daemon.go`, `server/internal/daemon/types.go` | Carry the permitted source and rejection code through claim. Preserve the original guard across first-turn issue refreshes. High risk at session selection and snapshot replacement. |
| `server/internal/handler/daemon_first_turn_test.go` | Delegate two successive claims to the shared-session regression check in `server/internal/custom/runevidence/runcheck/`. |
| `server/internal/daemon/client.go`, `server/internal/daemon/daemon.go`, `server/internal/daemon/run_outcome.go` | Observe surviving groups, fence uncertain retries and derive continuation from explicit evidence. High risk at startup. |
| `server/pkg/agent/agent.go`, `server/pkg/agent/codex.go`, `server/pkg/agent/droid.go` | Preserve affirmative native resume acknowledgements. |
| `server/pkg/agent/process_identity.go`, `server/pkg/agent/process_group_unix.go`, `server/pkg/agent/process_group_other.go`, `server/pkg/agent/task_env_file.go` | Bind process records to claims including pooled turns and expose read-only process inspection. High risk at launch. |
| `server/migrations/20261231165335_run_dispatch_receipt.{up,down}.sql`, `server/pkg/db/queries/{agent,issue,workspace_delete,run_dispatch_receipt}.sql`, corresponding `server/pkg/db/generated/*.sql.go` and `models.go`, `server/internal/handler/workspace_delete_manifest_test.go` | Store minimal request identity, preserve the exact source, and delete scoped data with the issue and workspace. |
| `server/internal/service/{chat_wakeup_retry,chat_rolling_summary,project_checkin_manual}_test.go`, `server/internal/daemon/{leftover_agents,run_outcome}_test.go`, `server/internal/handler/{agent_runtime_switch_tasks,chat_input_ownership,chat_quote,chat_supplement,daemon,issue_triage_no_run,issue_wakeup_join,museapp_recovery,project_workbench_review_fixes,shared_agent_dispatch_matrix_fork,task_report_disconnect}_test.go` | Preserve explicit-stop, verified recovery, chat settlement and disconnect tests while refusing blind startup retries. |
| `server/internal/handler/repository_activity_relay_test.go` | Keep the synthetic commit inside the rolling attribution window across calendar changes. |
| `server/cmd/server/autopilot_listeners_test.go` | Cover safe pre-tool retries and uncertain timeouts separately, including completion of a verified retry. |
| `server/cmd/server/private_project_routes_test.go` | Verify delivery and dispatch receipt routes with real private issue runs and member controls. |
| `packages/core/inbox/badge-convergence.test.tsx` | Advance a controlled clock and assert unread agreement on both sides of the read debounce under worker load. |
| `server/cmd/migrate/migrate_issue_delete_lookup_indexes_test.go` | Exercise both run tables in a clean schema, including indexed issue deletion and cross-workspace retention. |
