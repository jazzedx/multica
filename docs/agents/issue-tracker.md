# Issue tracker: Multica

Issues, specs, and tickets for this repo live in Multica, the tracker this
repository builds. Use the `multica` CLI for all operations. `.scratch/` is
local scratch space only — it is not an issue tracker, and new specs or tickets
must not be written there.

## Workspace and auth

- `multica auth status` and `multica workspace get` confirm the active profile
  and workspace. Switch with `multica workspace switch <id|slug>`, or target a
  workspace per command with `--workspace-id <id>` / `MULTICA_WORKSPACE_ID`.
- Inside a daemon-managed task the CLI already carries the task's token and
  workspace; do not run `multica login` or switch workspace there.

## Conventions

- **Spec = Epic issue body.** A spec is the description of one top-level Epic
  issue. Its sections follow the spec template the authoring skill uses
  (`## Problem Statement`, `## Solution`, `## User Stories`,
  `## Implementation Decisions`, `## Testing Decisions`, `## Out of Scope`,
  `## Further Notes`).
- **Requirement Epic label.** When the Epic is a product requirement, apply
  the workspace issue label `需求` so the delivery console's requirement list
  shows it. The requirement pool is seeded by
  `server/internal/custom/requirementmgmt` (`需求`, `来源:*`). Only the Epic
  carries `需求`; child tickets do not, or they appear as separate
  requirements.
- **Tickets = child issues.** Implementation tickets are child issues of the
  Epic, created with `--parent <epic-key-or-id>`. One ticket per vertical
  slice.
- **Blocking = native edges.** Use Multica's `--blocked-by` edges (issue key
  or UUID, repeatable), never only a `Blocked by:` line in the body. A ticket
  is unblocked when every blocker is `done` or `cancelled`.
- **Triage state = labels.** State is carried by workspace issue labels (see
  `triage-labels.md`), not by a `Status:` line in the issue body.
- **Comments** live on the issue. Conversation history is the issue's comment
  timeline, not a `## Comments` heading in a file.

## Operations

- **Create an issue**:
  `multica issue create --title "..." --description-file <file> --output json`.
  Use `--description-file` for multi-line bodies (a path inside the current
  working directory; `--description-stdin` / `--description` also work). JSON
  output returns `id` and `identifier`. Optional flags: `--parent <key-or-id>`,
  `--blocked-by <issue>` (repeatable), `--status <key>`, `--priority <p>`,
  `--project <id>`, `--property "Name=Value"`, `--attachment <path>`. Do not
  pass `--assignee` / `--assignee-id` unless the user asked for work to start:
  assigning an agent or squad to a non-`backlog` issue can enqueue a run.
- **Read an issue**: `multica issue get <id> --output json` returns the
  description, labels, `parent_issue_id`, `blocked_by`, `blocked_count`, and
  `blocking`. Comments: `multica issue comment list <issue-id> --recent 10`
  (most recently active threads) or `--thread <comment-id> --tail 30`; add
  `--compact` / `--summary` to keep reads small.
- **Update an issue**: `multica issue update <id>` with `--title`,
  `--description-file`, `--status`, `--priority`, `--parent`, `--blocked-by`,
  `--remove-blocked-by`, `--project`, `--output json`. For a partial
  description edit use `multica issue edit-description <id> --old-file old.md
  --new-file new.md`; for a full rewrite pass `--description-base-revision
  <rev>` (from `issue get`) so a concurrent edit is refused instead of
  overwritten.
- **List issues**: `multica issue list --output json` with `--status`,
  `--include-closed`, `--priority`, `--assignee` / `--assignee-id`,
  `--project`, `--blocked`, `--property`, `--limit` (1–100), `--offset`,
  `--sort created_at --direction asc`, and `--fields` to narrow JSON.
  `issue list` hides `cancelled` issues unless `--include-closed` or
  `--status cancelled` is passed. There is no `--label` filter: filter labels
  client-side on `.labels[].name`. `multica issue search <query>` searches by
  text.
- **Make an issue a child**: `--parent <key-or-id>` on create, or
  `multica issue update <child> --parent <parent>`. List children with
  `multica issue children <parent> --output json` (grouped by stage).
- **Blocking**: `multica issue update <id> --blocked-by <issue>` adds an edge,
  `--remove-blocked-by <issue>` removes a manual one. `--stage N` on children
  groups barrier stages under a parent (later stages wait for all earlier
  stages). Create blockers before dependents, or create all tickets and wire
  edges in a second pass.
- **Comment**: `multica issue comment add <issue-id> --content-file <file>`
  (or `--content "..."`); reply in a thread with `--parent <comment-id>`. When
  this run was triggered by a comment, reply under that trigger comment. Use
  `--idempotency-key <key>` for retry-safe writes. A comment that mentions an
  agent or squad can start a run; do not mention agents unless the user asked
  for work to start.
- **Apply / remove labels**:
  `multica issue batch update <id> --add-label "<name-or-uuid>" --remove-label "<name-or-uuid>"`
  (`--clear-labels` replaces the whole set), or `multica issue label add
  <issue-id> <label>` / `label remove`. A batch update cannot change
  `blocked_by` together with labels or properties; send them as two requests.
  Manage the label catalog with `multica label list --output json` and
  `multica label create --name "..." --color "#rrggbb" --resource-type issue`.
- **Assign / claim**: `multica issue assign <id> --to "<name>"` or `--to-id
  <uuid>`; `--unassign` clears it; `--no-start` assigns without starting a run.
- **Close**: `multica issue status <id> done` completes an issue;
  `multica issue status <id> cancelled` closes it as rejected / `wontfix`
  (find it later with `--include-closed`). Built-in status keys: `backlog`,
  `todo`, `in_progress`, `in_review`, `done`, `blocked`, `cancelled`. A
  workspace can define custom status keys; list them with
  `multica issue-status list`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external
PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

- **Publish or update a spec (Epic):** if the conversation belongs to an
  origin requirement Epic, update that issue's description; otherwise create
  one top-level Epic issue. Use the spec template sections, apply the triage
  label the skill names (`ready-for-agent` only when the spec is finalized for
  agent work), and for a product requirement apply the `需求` label as
  described under Conventions. Do not create child tickets here unless the
  skill is `to-tickets`.
- **Publish tickets:** create each ticket as a child issue of the Epic
  (`--parent <epic>`), in dependency order, with native `--blocked-by` edges
  between tickets, acceptance criteria in the body, and the triage label the
  skill names. Leave the parent Epic body unchanged.
- **Other issues** (bugs, triage intake, research notes): create a top-level
  issue with the category and state labels from `triage-labels.md`.

## When a skill says "fetch the relevant ticket"

Resolve the key or UUID with `multica issue get <id> --output json`, then read
its comments with `multica issue comment list <id> --recent 10` (or `--thread
<comment-id> --tail 30`). For a ticket's spec, read its `parent_issue_id`
issue.

## Wayfinding operations

Used by `/wayfinder`. The **map** is one Multica issue labelled
`wayfinder:map`; its tickets are child issues.

- **Map**: a top-level issue labelled `wayfinder:map` holding Destination /
  Notes / Decisions so far / Not yet specified / Out of scope. Create the
  wayfinder labels once per workspace if missing:
  `multica label create --name "wayfinder:map" --color "#6366f1" --resource-type issue`,
  and the same for `wayfinder:research`, `wayfinder:prototype`,
  `wayfinder:grilling`, `wayfinder:task`.
- **Child ticket**: a child issue of the map (`--parent <map>`) carrying
  `wayfinder:<type>` labels only (never a triage label). Its body holds the
  Question; the type is read from the label, not the body.
- **Blocking**: native `--blocked-by` edges between child tickets. Wire them
  in a second pass after creation, because each edge needs the blocker's key
  or UUID; create blockers first. Prefer explicit per-ticket edges; `--stage`
  expresses ordering only when a whole stage waits on the previous one.
- **Frontier query**: children of the map that are open (`status` not `done`
  or `cancelled`), unassigned (no `assignee_id`), and unblocked
  (`blocked_count == 0`; verify with `issue get` when unsure), in map order;
  the first wins:

  ```bash
  multica issue children <map> --output json \
    | jq -r '[.stages[].issues[], .unstaged[]]
        | .[]
        | select(.status != "done" and .status != "cancelled"
            and (.assignee_id // "") == ""
            and (.blocked_count // 0) == 0)
        | "\(.identifier) \(.title)"'
  ```

- **Claim**: `multica issue assign <id> --to "<driver name>"` (or `--to-id
  <member uuid>`) as the session's first write.
- **Resolve**: post the answer as a resolution comment (`multica issue comment
  add <id> --content-file answer.md`), then `multica issue status <id> done`,
  then append a context pointer (gist + issue key) to the map's Decisions so
  far. Rule a ticket out of scope by commenting and setting `cancelled`
  instead of `done`, and record it under Out of scope.
