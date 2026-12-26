// Package linearflow seeds an independent linear R&D pipeline:
// 需求池 → 待办 → 方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证 → 人工验收 →
// 待合并/批量发版, plus 阻塞/需介入 and terminal done/cancelled.
//
// 需求池 (backlog) parks unplanned work and never starts a run. 待办 (todo)
// starts the assigned FlowDesigner on entry and runs the design stage, then
// advances straight to 方案确认; 方案设计 (flow_design) stays as the fallback
// column a gate or developer bounces an issue back to for a fresh design run.
// All agent stages, including 待合并/批量发版, advance themselves after their
// run. The stages marked Skippable can be jumped over from the preceding
// stage. Agent stages carry Strict/MaxReturns rules enforced by the workflow
// engine: moves outside their declared routes are refused and repeated
// send-backs stop at the built-in blocked column. The 线性研发小队 squad is
// seeded as a roster only; columns hand work to individual agents, never to a
// squad. Seeding is data: the declaration is loaded from the built-in default
// configuration or an external directory (MULTICA_LINEARFLOW_CONFIG_DIR), then
// handed to server/internal/custom/pipeline, which validates it and writes it
// without overwriting what a workspace already has.
package linearflow

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Status keys of the stages. The first and last columns reuse built-in
// status keys so an issue enters at 待办 (todo) and finishes at done/cancelled.
// TestStatusKey keeps the legacy `stage_4` key so a workspace that already
// carries that status shares it instead of failing the unique name seed.
const (
	BacklogStatusKey      = "backlog"
	InitialStatusKey      = "todo"
	DesignStatusKey       = "flow_design"
	DesignReviewStatusKey = "flow_design_review"
	DevStatusKey          = "flow_dev"
	SelfReviewStatusKey   = "flow_self_review"
	TestStatusKey         = "stage_4"
	ReviewStatusKey       = "flow_review"
	MergeStatusKey        = "flow_merge"
	// BlockedStatusKey uses the platform's built-in blocked status so the
	// workflow engine's MaxReturns rule and console blocked detection agree.
	BlockedStatusKey   = "blocked"
	DoneStatusKey      = "done"
	CancelledStatusKey = "cancelled"
)

const (
	categoryUnstarted = "unstarted"
	categoryStarted   = "started"
	categoryDone      = "done"
	categoryClosed    = "closed"
)

// Agent names. Prefixed with Flow so they stay distinct from any agent a
// workspace already seeds under a generic name. They identify the built-in
// default configuration; an external configuration declares its own agents.
const (
	designAgent = "FlowDesigner"
	devAgent    = "FlowDeveloper"
	reviewAgent = "FlowReviewer"
	testAgent   = "FlowTester"
	mergeAgent  = "FlowMerger"

	designRole = "leader"
	devRole    = "developer"
	reviewRole = "reviewer"
	testRole   = "qa"
	mergeRole  = "merger"
)

// Ensure seeds the linear pipeline into one workspace. ownerID is the member
// the 审核 stage is handed to. It runs inside the caller's transaction and
// leaves what a workspace already has untouched.
func Ensure(ctx context.Context, q pipeline.Store, workspaceID, ownerID pgtype.UUID) error {
	cfg, err := FromEnv()
	if err != nil {
		return err
	}
	return pipeline.Ensure(ctx, q, workspaceID, ownerID, cfg.Declaration)
}

// Upgrade seeds the linear pipeline and rewrites an existing linear workflow
// that is still on an earlier stage set onto the current columns in place,
// keeping the workflow id intact. A workflow that already
// carries every current stage key is left as a member last edited it. Seeded
// squad agents still carrying an earlier generated prompt are moved to the
// declared prompt so their runs advance the issue through the workflow instead
// of holding it; a member-edited prompt is left alone.
func Upgrade(ctx context.Context, q UpgradeStore, workspaceID, ownerID pgtype.UUID) error {
	cfg, err := FromEnv()
	if err != nil {
		return err
	}
	return upgradeWithConfig(ctx, q, workspaceID, ownerID, cfg)
}

// upgradeWithConfig is Upgrade with the loaded configuration supplied, so one
// backfill pass reads the configuration once and uses it for every workspace.
func upgradeWithConfig(ctx context.Context, q UpgradeStore, workspaceID, ownerID pgtype.UUID, cfg Config) error {
	decl := cfg.Declaration
	if err := pipeline.Upgrade(ctx, q, workspaceID, ownerID, decl, func(workflow db.IssueWorkflow, expectedKeys []string) bool {
		var steps []pipeline.StoredStep
		if err := json.Unmarshal(workflow.Steps, &steps); err != nil {
			return false
		}
		present := make(map[string]bool, len(steps))
		for _, step := range steps {
			present[step.StatusKey] = true
		}
		for _, key := range expectedKeys {
			if !present[key] {
				return true
			}
		}
		currentByKey := make(map[string]string, len(decl.Columns))
		legacyByKey := make(map[string]string, len(decl.Columns))
		for i, column := range decl.Columns {
			if i >= len(expectedKeys) {
				break
			}
			currentByKey[expectedKeys[i]] = column.Instructions
			if legacy, ok := cfg.LegacyStageInstructions[column.Key]; ok {
				legacyByKey[expectedKeys[i]] = legacy
			}
		}
		for _, step := range steps {
			legacy, ok := legacyByKey[step.StatusKey]
			if ok && step.Instructions == legacy && step.Instructions != currentByKey[step.StatusKey] {
				return true
			}
		}
		return false
	}); err != nil {
		return err
	}
	return upgradeAgentPrompts(ctx, q, workspaceID, decl)
}

// UpgradeStore is the seeding store plus the agent write upgrading an earlier
// seed's generated squad prompts needs.
type UpgradeStore interface {
	pipeline.UpgradeStore
	UpdateAgent(ctx context.Context, arg db.UpdateAgentParams) (db.Agent, error)
}

// isLegacyAgentPrompt reports whether instructions came from an earlier seed's
// generated template ("你负责线性研发流水线的「…」环节" with a "## 边界"
// section) rather than a member's own edit or a current squad prompt.
func isLegacyAgentPrompt(instructions string) bool {
	trimmed := strings.TrimSpace(instructions)
	return strings.HasPrefix(trimmed, "你负责线性研发流水线的「") && strings.Contains(trimmed, "## 边界")
}

// declaredAgentPrompts lists every declared agent once, in declaration order.
func declaredAgentPrompts(decl pipeline.Declaration) []pipeline.Agent {
	seen := make(map[string]bool)
	out := []pipeline.Agent{}
	add := func(agent pipeline.Agent) {
		key := strings.ToLower(strings.TrimSpace(agent.Name))
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		out = append(out, agent)
	}
	for _, column := range decl.Columns {
		switch column.Executor.Kind {
		case pipeline.ExecutorAgent:
			add(column.Executor.Agent)
		case pipeline.ExecutorSquad:
			for _, member := range column.Executor.Squad.Members {
				add(member)
			}
		}
	}
	for _, squad := range decl.Squads {
		for _, member := range squad.Members {
			add(member)
		}
	}
	for _, agent := range decl.Agents {
		add(agent)
	}
	return out
}

// upgradeAgentPrompts rewrites a seeded squad agent still carrying an earlier
// generated prompt to the prompt the declaration now declares. Earlier seeds
// told every agent to hold the issue at its step, which kept automatic stages
// from moving the issue on; a member-edited prompt does not match the
// generated template and is left alone.
func upgradeAgentPrompts(ctx context.Context, q UpgradeStore, workspaceID pgtype.UUID, decl pipeline.Declaration) error {
	existing, err := q.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("list agents: %w", err)
	}
	byName := make(map[string]db.Agent, len(existing))
	for _, row := range existing {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row
	}
	for _, agent := range declaredAgentPrompts(decl) {
		row, ok := byName[strings.ToLower(strings.TrimSpace(agent.Name))]
		if !ok || row.Instructions == agent.Instructions || !isLegacyAgentPrompt(row.Instructions) {
			continue
		}
		if _, err := q.UpdateAgent(ctx, db.UpdateAgentParams{
			ID:           row.ID,
			Instructions: pgtype.Text{String: agent.Instructions, Valid: true},
		}); err != nil {
			return fmt.Errorf("update agent %q prompt: %w", agent.Name, err)
		}
	}
	return nil
}

// store is the slice of the generated query set seeding needs.
var _ pipeline.Store = (*db.Queries)(nil)

var _ pipeline.UpgradeStore = (*db.Queries)(nil)

var _ UpgradeStore = (*db.Queries)(nil)
