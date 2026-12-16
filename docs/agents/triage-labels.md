# Triage Labels

The skills speak in terms of five canonical triage roles (plus two category
roles). In this repo the issue tracker is Multica (see `issue-tracker.md`) and
triage state is carried by workspace-scoped issue labels, not by a `Status:`
line in an issue body.

## State roles

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

## Category roles

`/triage` expects every triaged issue to carry exactly one category label and
one state label:

| Label in mattpocock/skills | Label in our tracker | Meaning                     |
| -------------------------- | -------------------- | --------------------------- |
| `bug`                      | `bug`                | Something is broken         |
| `enhancement`              | `enhancement`        | New feature or improvement  |

## Applying labels

- Apply / remove labels with `multica issue batch update <id> --add-label
  "<name-or-uuid>" --remove-label "<name-or-uuid>"` (repeatable), or
  `multica issue label add <issue-id> <label>` / `label remove`. Use
  `multica issue label list <issue-id> --output json` to read the current set.
- `multica issue list` has no label filter. List with `--output json` and
  filter client-side on `.labels[].name` (for example
  `multica issue list --output json | jq '[.issues[] | select(.labels | map(.name) | index("ready-for-agent"))]'`).
- The labels are workspace-scoped. Check `multica label list --output json`
  once per workspace and create any missing label:

  ```bash
  multica label create --name needs-triage    --color "#f59e0b" --resource-type issue
  multica label create --name needs-info      --color "#3b82f6" --resource-type issue
  multica label create --name ready-for-agent --color "#10b981" --resource-type issue
  multica label create --name ready-for-human --color "#8b5cf6" --resource-type issue
  multica label create --name wontfix         --color "#6b7280" --resource-type issue
  multica label create --name bug             --color "#ef4444" --resource-type issue
  multica label create --name enhancement     --color "#22c55e" --resource-type issue
  ```

## Requirement-pool labels are separate

The workspace labels `需求` and `来源:*` (seeded by
`server/internal/custom/requirementmgmt`) mark issues in the product's
requirement pool and drive the delivery console's requirement list. They are
orthogonal to triage roles: a requirement Epic may carry `需求` plus one triage
state label. Do not treat `需求` as a triage role, and do not duplicate the
requirement-pool vocabulary in this table.

## Closing outcomes

- `wontfix`: apply the label, comment the explanation, then
  `multica issue status <id> cancelled`.
- `ready-for-agent` / `ready-for-human`: apply the label and post the brief as
  a comment; leave the issue open.
