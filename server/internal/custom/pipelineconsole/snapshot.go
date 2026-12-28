// Package pipelineconsole serves the pipeline console as a read-only projection
// of native Multica data: issues, statuses, workflows, agent task runs,
// comments and projects. It stores nothing of its own.
package pipelineconsole

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Options filters the rendered snapshot.
type Options struct {
	Run   string
	Issue string
}

// Snapshot is the JSON contract consumed by the console page.
type Snapshot struct {
	Version   int            `json:"version"`
	Source    Source         `json:"source"`
	Workflow  WorkflowInfo   `json:"workflow"`
	Runs      []RunSummary   `json:"runs"`
	Nodes     []Node         `json:"nodes"`
	Edges     []Edge         `json:"edges"`
	Evidence  []any          `json:"evidence"`
	Gates     []any          `json:"gate_reports"`
	Timeline  []TimelineItem `json:"timeline"`
	Decisions []any          `json:"decisions"`
	MyTasks   []MyTaskItem   `json:"my_tasks"`
	Inbox     InboxSnapshot  `json:"inbox"`
	Metrics   Metrics        `json:"metrics"`
	Health    Health         `json:"health"`
}

type Source struct {
	Mode               string  `json:"mode"`
	Repo               string  `json:"repo"`
	StateBranch        string  `json:"state_branch"`
	Revision           string  `json:"revision"`
	RevisionShort      string  `json:"revision_short"`
	SyncedAt           *string `json:"synced_at"`
	StateBranchUpdated *string `json:"state_branch_updated_at"`
	GeneratedAt        string  `json:"generated_at"`
	WorkflowFile       string  `json:"workflow_file"`
}

type WorkflowInfo struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Project       string    `json:"project"`
	MergeStrategy string    `json:"merge_strategy"`
	Stations      []Station `json:"stations"`
}

type Station struct {
	StatusKey     string   `json:"status_key"`
	Name          string   `json:"name"`
	HandlerType   string   `json:"handler_type"`
	HandlerID     *string  `json:"handler_id,omitempty"`
	ManualGate    bool     `json:"manual_gate"`
	NextStatusKey *string  `json:"next_status_key,omitempty"`
	BackStatusKey *string  `json:"back_status_key,omitempty"`
	EvidenceReq   []string `json:"evidence_required"`
	Instructions  *string  `json:"instructions,omitempty"`
}

type IssueRef struct {
	ID         string  `json:"id"`
	Identifier string  `json:"identifier"`
	Title      string  `json:"title"`
	Status     string  `json:"status"`
	Assignee   *string `json:"assignee"`
	UpdatedAt  *string `json:"updated_at"`
}

type StationProgress struct {
	StatusKey string `json:"status_key"`
	Name      string `json:"name"`
	State     string `json:"state"`
	Gate      string `json:"gate"`
	Detail    string `json:"detail"`
}

type RunSummary struct {
	ID                 string            `json:"id"`
	Title              string            `json:"title"`
	RootIssue          IssueRef          `json:"root_issue"`
	Project            string            `json:"project"`
	Workflow           string            `json:"workflow"`
	Repo               string            `json:"repo"`
	Branch             string            `json:"branch"`
	MergeStrategy      string            `json:"merge_strategy"`
	Status             string            `json:"status"`
	StatusReason       string            `json:"status_reason"`
	CreatedAt          string            `json:"created_at"`
	UpdatedAt          string            `json:"updated_at"`
	DurationSeconds    *float64          `json:"duration_seconds"`
	Initiator          string            `json:"initiator"`
	StationIndex       int               `json:"station_index"`
	Stations           []StationProgress `json:"stations"`
	NodeIDs            []string          `json:"node_ids"`
	EvidenceIDs        []string          `json:"evidence_ids"`
	ReworkCount        int               `json:"rework_count"`
	RetryCount         int               `json:"retry_count"`
	RetryLimitExceeded bool              `json:"retry_limit_exceeded"`
	Acceptance         []string          `json:"acceptance"`
	Metrics            RunMetrics        `json:"metrics"`
}

type RunMetrics struct {
	TotalNodes  int `json:"total_nodes"`
	DoneNodes   int `json:"done_nodes"`
	ActiveNodes int `json:"active_nodes"`
	FailedNodes int `json:"failed_nodes"`
	Attempts    int `json:"attempts"`
}

type AttemptSummary struct {
	Attempt      int     `json:"attempt"`
	Verdict      string  `json:"verdict"`
	Reason       string  `json:"reason"`
	EvidencePath string  `json:"evidence_path"`
	EvidenceID   string  `json:"evidence_id"`
	FixNodeID    *string `json:"fix_node_id"`
	At           string  `json:"at"`
}

type WorkPackageUpstream struct {
	NodeID          string   `json:"node_id"`
	Identifier      string   `json:"identifier"`
	Title           string   `json:"title"`
	Status          string   `json:"status"`
	StatusLabel     string   `json:"status_label"`
	EvidenceIDs     []string `json:"evidence_ids"`
	EvidenceSummary []string `json:"evidence_summary"`
	ContractRefs    []string `json:"contract_refs"`
}

type WorkPackageNextAction struct {
	Label  string `json:"label"`
	Detail string `json:"detail"`
}

type WorkPackage struct {
	Goal                string                  `json:"goal"`
	GoalSource          string                  `json:"goal_source"`
	Acceptance          []string                `json:"acceptance"`
	EvidenceRequired    []string                `json:"evidence_required"`
	OutputRequirements  []any                   `json:"output_requirements"`
	EvidenceFormat      *string                 `json:"evidence_format"`
	Upstream            []WorkPackageUpstream   `json:"upstream"`
	Repo                string                  `json:"repo"`
	Branch              string                  `json:"branch"`
	PathAllowlist       []string                `json:"path_allowlist"`
	PathAllowlistStatus string                  `json:"path_allowlist_status"`
	PathAllowlistNote   string                  `json:"path_allowlist_note"`
	NextActions         []WorkPackageNextAction `json:"next_actions"`
	ManualGate          bool                    `json:"manual_gate"`
	SignoffActor        *string                 `json:"signoff_actor"`
	SignoffStatus       string                  `json:"signoff_status"`
	SignoffNote         string                  `json:"signoff_note"`
	DataGaps            []string                `json:"data_gaps"`
}

type Node struct {
	ID           string           `json:"id"`
	Key          string           `json:"key"`
	Identifier   string           `json:"identifier"`
	Title        string           `json:"title"`
	Kind         string           `json:"kind"`
	FixOf        *string          `json:"fix_of"`
	Status       string           `json:"status"`
	StatusLabel  string           `json:"status_label"`
	StationKey   string           `json:"station_key"`
	StationName  string           `json:"station_name"`
	IssueStatus  string           `json:"issue_status"`
	Assignee     *string          `json:"assignee"`
	Deps         []string         `json:"deps"`
	FixNodeIDs   []string         `json:"fix_node_ids"`
	Retries      int              `json:"retries"`
	MaxRetries   int              `json:"max_retries"`
	Attempts     []AttemptSummary `json:"attempts"`
	EvidenceIDs  []string         `json:"evidence_ids"`
	Gate         any              `json:"gate"`
	Checks       []any            `json:"checks"`
	Findings     []any            `json:"findings"`
	MergeCommit  *string          `json:"merge_commit"`
	MergePRURL   *string          `json:"merge_pr_url"`
	DispatchedAt *string          `json:"dispatched_at"`
	UpdatedAt    string           `json:"updated_at"`
	ACs          []string         `json:"acs"`
	WorkPackage  *WorkPackage     `json:"work_package"`
}

type Edge struct {
	ID    string `json:"id"`
	From  string `json:"from"`
	To    string `json:"to"`
	Kind  string `json:"kind"`
	State string `json:"state"`
}

type TimelineItem struct {
	ID         string  `json:"id"`
	At         string  `json:"at"`
	Tone       string  `json:"tone"`
	Title      string  `json:"title"`
	Detail     string  `json:"detail"`
	RunID      string  `json:"run_id"`
	NodeID     *string `json:"node_id"`
	EvidenceID *string `json:"evidence_id"`
}

type InboxCondition struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Detail  string `json:"detail"`
	Checked bool   `json:"checked"`
}

type InboxRequirements struct {
	Description string                   `json:"description"`
	Clauses     []InboxRequirementClause `json:"clauses"`
}

type InboxRequirementClause struct {
	Title   string `json:"title"`
	Content string `json:"content"`
}

type InboxSignoff struct {
	ID              string             `json:"id"`
	RunID           string             `json:"run_id"`
	NodeID          string             `json:"node_id"`
	NodeIdentifier  string             `json:"node_identifier"`
	NodeTitle       string             `json:"node_title"`
	IssueID         string             `json:"issue_id"`
	IssueIdentifier string             `json:"issue_identifier"`
	GateName        string             `json:"gate_name"`
	StationKey      string             `json:"station_key"`
	StatusKey       string             `json:"status_key"`
	StatusName      string             `json:"status_name"`
	NextStatusKey   *string            `json:"next_status_key"`
	BackStatusKey   *string            `json:"back_status_key"`
	WaitingSince    string             `json:"waiting_since"`
	Conditions      []InboxCondition   `json:"conditions"`
	ChangedFiles    []any              `json:"changed_files"`
	EvidencePath    *string            `json:"evidence_path"`
	GateHash        *string            `json:"gate_hash"`
	Requirements    *InboxRequirements `json:"requirements,omitempty"`
}

type InboxEscalation struct {
	ID              string           `json:"id"`
	RunID           string           `json:"run_id"`
	NodeID          string           `json:"node_id"`
	NodeIdentifier  string           `json:"node_identifier"`
	NodeTitle       string           `json:"node_title"`
	IssueID         string           `json:"issue_id"`
	IssueIdentifier string           `json:"issue_identifier"`
	GateName        string           `json:"gate_name"`
	StationKey      string           `json:"station_key"`
	Reason          string           `json:"reason"`
	WaitingSince    string           `json:"waiting_since"`
	MaxRetries      int              `json:"max_retries"`
	Attempts        []AttemptSummary `json:"attempts"`
	EvidencePath    *string          `json:"evidence_path"`
	GateHash        *string          `json:"gate_hash"`
}

type InboxStuckTaskRun struct {
	TaskID          *string  `json:"task_id,omitempty"`
	Status          string   `json:"status"`
	Attempt         *int     `json:"attempt"`
	MaxAttempts     *int     `json:"max_attempts"`
	Error           *string  `json:"error"`
	At              *string  `json:"at"`
	FailureReason   *string  `json:"failure_reason,omitempty"`
	DurationSeconds *float64 `json:"duration_seconds,omitempty"`
	Output          *string  `json:"output,omitempty"`
	AgentName       *string  `json:"agent_name,omitempty"`
}

type InboxStuckActiveTask struct {
	TaskID        string   `json:"task_id"`
	Status        string   `json:"status"`
	Attempt       *int     `json:"attempt"`
	MaxAttempts   *int     `json:"max_attempts"`
	At            *string  `json:"at"`
	WaitedSeconds *float64 `json:"waited_seconds"`
}

type InboxStuckFollowupActions struct {
	CancelTask  bool `json:"cancel_task"`
	Resume      bool `json:"resume"`
	Redispatch  bool `json:"redispatch"`
	Terminate   bool `json:"terminate"`
	TriggerLoop bool `json:"trigger_loop"`
}

type InboxStuckFollowup struct {
	Active          bool                      `json:"active"`
	BlockedAt       *string                   `json:"blocked_at"`
	Actor           *string                   `json:"actor"`
	StationKey      string                    `json:"station_key"`
	ResumeStatusKey *string                   `json:"resume_status_key"`
	ActiveTask      *InboxStuckActiveTask     `json:"active_task"`
	Actions         InboxStuckFollowupActions `json:"actions"`
}

type InboxStuckComment struct {
	AuthorType string  `json:"author_type"`
	AuthorName *string `json:"author_name,omitempty"`
	Excerpt    string  `json:"excerpt"`
	At         string  `json:"at"`
}

type InboxStuck struct {
	ID              string              `json:"id"`
	RunID           string              `json:"run_id"`
	Kind            string              `json:"kind"`
	NodeID          string              `json:"node_id"`
	NodeIdentifier  string              `json:"node_identifier"`
	NodeTitle       string              `json:"node_title"`
	IssueID         string              `json:"issue_id"`
	IssueIdentifier string              `json:"issue_identifier"`
	GateName        string              `json:"gate_name"`
	StationKey      string              `json:"station_key"`
	StationName     string              `json:"station_name"`
	StatusKey       string              `json:"status_key"`
	IssueStatus     string              `json:"issue_status"`
	Reason          string              `json:"reason"`
	WaitingSince    string              `json:"waiting_since"`
	WaitedSeconds   int                 `json:"waited_seconds"`
	EvidenceCount   int                 `json:"evidence_count"`
	ChainError      *string             `json:"chain_error"`
	CanRedispatch   bool                `json:"can_redispatch"`
	CanTakeover     bool                `json:"can_takeover"`
	CanTerminate    bool                `json:"can_terminate"`
	NodeKind        string              `json:"node_kind"`
	NodeStationKey  string              `json:"node_station_key"`
	NodeStationName string              `json:"node_station_name"`
	DispatchedAt    *string             `json:"dispatched_at"`
	RunStatus       string              `json:"run_status"`
	RunStatusReason string              `json:"run_status_reason"`
	LatestTaskRun   *InboxStuckTaskRun  `json:"latest_task_run"`
	LatestComment   *InboxStuckComment  `json:"latest_comment"`
	Requirements    *InboxRequirements  `json:"requirements,omitempty"`
	Followup        *InboxStuckFollowup `json:"followup,omitempty"`
}

type InboxSnapshot struct {
	WaitingSignoffs []InboxSignoff    `json:"waiting_signoffs"`
	Escalations     []InboxEscalation `json:"escalations"`
	Stuck           []InboxStuck      `json:"stuck"`
}

type MyTaskItem struct {
	ID               string   `json:"id"`
	RunID            string   `json:"run_id"`
	NodeID           string   `json:"node_id"`
	IssueID          string   `json:"issue_id"`
	IssueIdentifier  string   `json:"issue_identifier"`
	IssueTitle       string   `json:"issue_title"`
	IssueStatus      string   `json:"issue_status"`
	StationKey       string   `json:"station_key"`
	StationName      string   `json:"station_name"`
	Status           string   `json:"status"`
	StatusLabel      string   `json:"status_label"`
	Assignee         string   `json:"assignee"`
	AssigneeType     string   `json:"assignee_type"`
	WaitingSince     *string  `json:"waiting_since"`
	WaitingSeconds   *float64 `json:"waiting_seconds"`
	Reason           string   `json:"reason"`
	NextAction       string   `json:"next_action"`
	NextActionDetail string   `json:"next_action_detail"`
	ActionKind       string   `json:"action_kind"`
	ManualGate       bool     `json:"manual_gate"`
}

type Metrics struct {
	ActiveRuns          int        `json:"active_runs"`
	WaitingConfirmation int        `json:"waiting_confirmation"`
	AvgWaitSeconds      *float64   `json:"avg_wait_seconds"`
	DeliveredThisWeek   int        `json:"delivered_this_week"`
	AutoPassRate        *float64   `json:"auto_pass_rate"`
	AvgDeliverySeconds  *float64   `json:"avg_delivery_seconds"`
	ReworkRate          *float64   `json:"rework_rate"`
	PassRate7d          PassRate7d `json:"pass_rate_7d"`
}

type PassRate7d struct {
	FirstPass  int `json:"first_pass"`
	ReworkPass int `json:"rework_pass"`
	Manual     int `json:"manual"`
	Failed     int `json:"failed"`
}

type Health struct {
	StatusBranchPresent   bool    `json:"status_branch_present"`
	WorkflowLoaded        bool    `json:"workflow_loaded"`
	LastSyncAt            *string `json:"last_sync_at"`
	ControlLoop           string  `json:"control_loop"`
	ControlLoopLabel      string  `json:"control_loop_label"`
	HashChainOK           bool    `json:"hash_chain_ok"`
	HashChainVerified     int     `json:"hash_chain_verified"`
	HashChainTotal        int     `json:"hash_chain_total"`
	UnresolvedEscalations int     `json:"unresolved_escalations"`
	DriftCount            int     `json:"drift_count"`
}

// --- raw rows loaded from Multica tables ---

type rawStatus struct {
	Key      string
	Name     string
	Category string
	Color    string
	Position float64
}

type rawStep struct {
	StatusKey string `json:"status_key"`
	Handler   struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	} `json:"handler"`
	Instructions         string `json:"instructions"`
	ConfirmBeforeAdvance bool   `json:"confirm_before_advance"`
	Skippable            bool   `json:"skippable"`
	NextStatusKey        string `json:"next_status_key"`
	BackStatusKey        string `json:"back_status_key"`
}

type rawWorkflow struct {
	ID               string
	Name             string
	Description      string
	InitialStatusKey string
	Steps            []rawStep
	IsDefault        bool
	OwnerID          string
}

type rawProject struct {
	ID         string
	Title      string
	WorkflowID string
}

type rawIssue struct {
	ID            string
	Number        int32
	Title         string
	Description   string
	Status        string
	Priority      string
	AssigneeType  string
	AssigneeID    string
	CreatorType   string
	CreatorID     string
	ParentIssueID string
	ProjectID     string
	Acceptance    []byte
	CreatedAt     time.Time
	UpdatedAt     time.Time
	FirstExecuted *time.Time
}

type rawTask struct {
	ID            string
	IssueID       string
	AgentID       string
	Status        string
	WorkflowStep  string
	Error         string
	FailureReason string
	BranchName    string
	Attempt       int32
	MaxAttempts   int32
	DispatchedAt  *time.Time
	StartedAt     *time.Time
	CompletedAt   *time.Time
	CreatedAt     time.Time
}

type rawComment struct {
	IssueID    string
	Content    string
	AuthorType string
	AuthorID   string
	At         time.Time
}

type rawData struct {
	WorkspacePrefix string
	Statuses        []rawStatus
	Workflows       []rawWorkflow
	Projects        []rawProject
	Issues          []rawIssue
	Tasks           []rawTask
	Deps            map[string][]string
	Blockers        map[string][]string
	Comments        []rawComment
	Names           map[string]string
	Now             time.Time
}

func formatTime(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func formatTimePtr(t *time.Time) *string {
	if t == nil || t.IsZero() {
		return nil
	}
	s := formatTime(*t)
	return &s
}

func ptrString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func parseAcceptance(raw []byte) []string {
	if len(raw) == 0 {
		return []string{}
	}
	var arr []any
	if err := json.Unmarshal(raw, &arr); err != nil {
		return []string{}
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		switch v := item.(type) {
		case string:
			if strings.TrimSpace(v) != "" {
				out = append(out, v)
			}
		case map[string]any:
			for _, key := range []string{"text", "title", "content", "value", "description"} {
				if s, ok := v[key].(string); ok && strings.TrimSpace(s) != "" {
					out = append(out, s)
					break
				}
			}
		}
	}
	return out
}

func parseWorkflowSteps(raw []byte) []rawStep {
	if len(raw) == 0 {
		return nil
	}
	var steps []rawStep
	if err := json.Unmarshal(raw, &steps); err != nil {
		return nil
	}
	return steps
}

// --- loading ---

func timePtr(t pgtype.Timestamptz) *time.Time {
	if !t.Valid || t.Time.IsZero() {
		return nil
	}
	v := t.Time
	return &v
}

// Load builds the snapshot from the Multica database.
func Load(ctx context.Context, pool *pgxpool.Pool, workspaceID string, now time.Time) (*Snapshot, error) {
	data := rawData{Now: now, Deps: map[string][]string{}, Blockers: map[string][]string{}, Names: map[string]string{}}
	if err := pool.QueryRow(ctx, `SELECT COALESCE(issue_prefix,'') FROM workspace WHERE id = $1::uuid`, workspaceID).Scan(&data.WorkspacePrefix); err != nil {
		return nil, fmt.Errorf("workspace: %w", err)
	}

	// Status catalog
	rows, err := pool.Query(ctx, `SELECT key, name, category, color, position FROM issue_status WHERE workspace_id = $1::uuid AND archived_at IS NULL ORDER BY position, key`, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("issue_status: %w", err)
	}
	for rows.Next() {
		var s rawStatus
		if err := rows.Scan(&s.Key, &s.Name, &s.Category, &s.Color, &s.Position); err != nil {
			rows.Close()
			return nil, err
		}
		data.Statuses = append(data.Statuses, s)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	// Workflows
	wfRows, err := pool.Query(ctx, `SELECT id::text, name, COALESCE(description,''), initial_status_key, steps, is_default, COALESCE(owner_id::text,'') FROM issue_workflow WHERE workspace_id = $1::uuid ORDER BY is_default DESC, lower(name), created_at, id`, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("issue_workflow: %w", err)
	}
	for wfRows.Next() {
		var w rawWorkflow
		var steps []byte
		if err := wfRows.Scan(&w.ID, &w.Name, &w.Description, &w.InitialStatusKey, &steps, &w.IsDefault, &w.OwnerID); err != nil {
			wfRows.Close()
			return nil, err
		}
		w.Steps = parseWorkflowSteps(steps)
		data.Workflows = append(data.Workflows, w)
	}
	if err := wfRows.Err(); err != nil {
		wfRows.Close()
		return nil, err
	}
	wfRows.Close()

	// Projects
	pRows, err := pool.Query(ctx, `SELECT id::text, title, COALESCE(workflow_id::text,'') FROM project WHERE workspace_id = $1::uuid AND archived_at IS NULL ORDER BY created_at`, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("project: %w", err)
	}
	for pRows.Next() {
		var p rawProject
		if err := pRows.Scan(&p.ID, &p.Title, &p.WorkflowID); err != nil {
			pRows.Close()
			return nil, err
		}
		data.Projects = append(data.Projects, p)
	}
	if err := pRows.Err(); err != nil {
		pRows.Close()
		return nil, err
	}
	pRows.Close()

	// Issues
	iRows, err := pool.Query(ctx, `
		SELECT id::text, number, title, COALESCE(description,''), status,
		       COALESCE(assignee_type,''), COALESCE(assignee_id::text,''),
		       creator_type, COALESCE(creator_id::text,''),
		       COALESCE(parent_issue_id::text,''), COALESCE(project_id::text,''),
		       acceptance_criteria, created_at, updated_at
		FROM issue
		WHERE workspace_id = $1::uuid
		ORDER BY updated_at DESC
		LIMIT 2000`, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("issue: %w", err)
	}
	for iRows.Next() {
		var it rawIssue
		if err := iRows.Scan(&it.ID, &it.Number, &it.Title, &it.Description, &it.Status,
			&it.AssigneeType, &it.AssigneeID, &it.CreatorType, &it.CreatorID,
			&it.ParentIssueID, &it.ProjectID, &it.Acceptance, &it.CreatedAt, &it.UpdatedAt); err != nil {
			iRows.Close()
			return nil, err
		}
		data.Issues = append(data.Issues, it)
	}
	if err := iRows.Err(); err != nil {
		iRows.Close()
		return nil, err
	}
	iRows.Close()

	// Task runs for issues in this workspace
	tRows, err := pool.Query(ctx, `
		SELECT t.id::text, t.issue_id::text, t.agent_id::text, t.status,
		       COALESCE(t.workflow_step,''), COALESCE(t.error,''), COALESCE(t.failure_reason,''),
		       COALESCE(t.branch_name,''), t.attempt, t.max_attempts,
		       t.dispatched_at, t.started_at, t.completed_at, t.created_at
		FROM agent_task_queue t
		JOIN issue i ON i.id = t.issue_id
		WHERE i.workspace_id = $1::uuid
		ORDER BY t.created_at, t.id
		LIMIT 4000`, workspaceID)
	if err == nil {
		for tRows.Next() {
			var t rawTask
			var dispatched, started, completed pgtype.Timestamptz
			if err := tRows.Scan(&t.ID, &t.IssueID, &t.AgentID, &t.Status,
				&t.WorkflowStep, &t.Error, &t.FailureReason, &t.BranchName,
				&t.Attempt, &t.MaxAttempts, &dispatched, &started, &completed, &t.CreatedAt); err == nil {
				t.DispatchedAt, t.StartedAt, t.CompletedAt = timePtr(dispatched), timePtr(started), timePtr(completed)
				data.Tasks = append(data.Tasks, t)
			}
		}
		tRows.Close()
	}

	// Dependencies and blockers
	dRows, err := pool.Query(ctx, `SELECT d.issue_id::text, d.depends_on_issue_id::text FROM issue_dependency d JOIN issue i ON i.id = d.issue_id WHERE i.workspace_id = $1::uuid`, workspaceID)
	if err == nil {
		for dRows.Next() {
			var issueID, depID string
			if err := dRows.Scan(&issueID, &depID); err == nil {
				data.Deps[issueID] = append(data.Deps[issueID], depID)
			}
		}
		dRows.Close()
	}
	bRows, err := pool.Query(ctx, `SELECT issue_id::text, blocker_issue_id::text FROM issue_blocker WHERE workspace_id = $1::uuid`, workspaceID)
	if err == nil {
		for bRows.Next() {
			var issueID, blockerID string
			if err := bRows.Scan(&issueID, &blockerID); err == nil {
				data.Deps[issueID] = appendUnique(data.Deps[issueID], blockerID)
				data.Blockers[issueID] = append(data.Blockers[issueID], blockerID)
			}
		}
		bRows.Close()
	}

	// Recent comments
	cRows, err := pool.Query(ctx, `
		SELECT c.issue_id::text, c.content, c.author_type, c.author_id::text, c.created_at
		FROM comment c JOIN issue i ON i.id = c.issue_id
		WHERE i.workspace_id = $1::uuid AND c.deleted_at IS NULL
		ORDER BY c.created_at DESC
		LIMIT 1000`, workspaceID)
	if err == nil {
		for cRows.Next() {
			var c rawComment
			if err := cRows.Scan(&c.IssueID, &c.Content, &c.AuthorType, &c.AuthorID, &c.At); err == nil {
				data.Comments = append(data.Comments, c)
			}
		}
		cRows.Close()
	}

	// Name directory: members, agents, squads
	if mRows, err := pool.Query(ctx, `SELECT m.user_id::text, u.name FROM member m JOIN "user" u ON u.id = m.user_id WHERE m.workspace_id = $1::uuid`, workspaceID); err == nil {
		for mRows.Next() {
			var id, name string
			if err := mRows.Scan(&id, &name); err == nil {
				data.Names[id] = name
			}
		}
		mRows.Close()
	}
	if aRows, err := pool.Query(ctx, `SELECT id::text, name FROM agent WHERE workspace_id = $1::uuid`, workspaceID); err == nil {
		for aRows.Next() {
			var id, name string
			if err := aRows.Scan(&id, &name); err == nil {
				data.Names[id] = name
			}
		}
		aRows.Close()
	}
	if sRows, err := pool.Query(ctx, `SELECT id::text, name FROM squad WHERE workspace_id = $1::uuid`, workspaceID); err == nil {
		for sRows.Next() {
			var id, name string
			if err := sRows.Scan(&id, &name); err == nil {
				data.Names[id] = name
			}
		}
		sRows.Close()
	}

	return Build(workspaceID, data, Options{}), nil
}

func appendUnique(list []string, item string) []string {
	for _, existing := range list {
		if existing == item {
			return list
		}
	}
	return append(list, item)
}

// --- projection ---

// stepManualGate reports whether a workflow step waits for a person. Both an
// explicit confirm_before_advance agent/squad step and a member-handled column
// are manual gates; blocked is the exception exit handled by inbox stuck cards
// instead of a sign-off.
func stepManualGate(step rawStep) bool {
	if step.StatusKey == "blocked" {
		return false
	}
	return step.ConfirmBeforeAdvance || step.Handler.Type == "member"
}

type workflowView struct {
	def        rawWorkflow
	stations   []Station
	stepByKey  map[string]rawStep
	indexByKey map[string]int
}

func resolveWorkflows(data rawData) (map[string]*workflowView, []*workflowView) {
	statusByKey := map[string]rawStatus{}
	for _, s := range data.Statuses {
		statusByKey[s.Key] = s
	}
	views := make([]*workflowView, 0, len(data.Workflows))
	for _, w := range data.Workflows {
		v := &workflowView{def: w, stepByKey: map[string]rawStep{}, indexByKey: map[string]int{}}
		for _, step := range w.Steps {
			st := Station{StatusKey: step.StatusKey, HandlerType: step.Handler.Type, EvidenceReq: []string{}}
			if st.HandlerType == "" {
				st.HandlerType = "none"
			}
			if step.Handler.ID != "" {
				id := step.Handler.ID
				st.HandlerID = &id
			}
			if info, ok := statusByKey[step.StatusKey]; ok {
				st.Name = info.Name
			}
			if st.Name == "" {
				st.Name = step.StatusKey
			}
			st.ManualGate = stepManualGate(step)
			if step.Instructions != "" {
				ins := step.Instructions
				st.Instructions = &ins
			}
			if step.NextStatusKey != "" {
				n := step.NextStatusKey
				st.NextStatusKey = &n
			}
			if step.BackStatusKey != "" {
				b := step.BackStatusKey
				st.BackStatusKey = &b
			}
			v.stations = append(v.stations, st)
			v.stepByKey[step.StatusKey] = step
			v.indexByKey[step.StatusKey] = len(v.stations) - 1
		}
		views = append(views, v)
	}
	// Fallback: derive a workflow view from the status catalog when none exists.
	if len(views) == 0 {
		v := &workflowView{def: rawWorkflow{ID: "", Name: "默认工作流"}, stepByKey: map[string]rawStep{}, indexByKey: map[string]int{}}
		for i, s := range data.Statuses {
			step := rawStep{StatusKey: s.Key}
			step.Handler.Type = "none"
			v.stations = append(v.stations, Station{StatusKey: s.Key, Name: s.Name, HandlerType: "none", EvidenceReq: []string{}, ManualGate: false})
			v.stepByKey[s.Key] = step
			v.indexByKey[s.Key] = i
		}
		views = append(views, v)
	}
	byID := map[string]*workflowView{}
	for _, v := range views {
		byID[v.def.ID] = v
	}
	return byID, views
}

func (v *workflowView) hasHandoff() bool {
	for _, st := range v.stations {
		if st.HandlerType != "none" && st.HandlerType != "" || st.ManualGate {
			return true
		}
	}
	return false
}

func (v *workflowView) info(projectName string) WorkflowInfo {
	stations := make([]Station, len(v.stations))
	copy(stations, v.stations)
	return WorkflowInfo{ID: v.def.ID, Name: v.def.Name, Project: projectName, MergeStrategy: "squash", Stations: stations}
}

// Build projects the snapshot from already-loaded native rows. It is pure and
// deterministic so the projection can be unit tested without a database.
func Build(_ string, data rawData, opts Options) *Snapshot {
	now := data.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	statusByKey := map[string]rawStatus{}
	for _, s := range data.Statuses {
		if _, ok := statusByKey[s.Key]; !ok {
			statusByKey[s.Key] = s
		}
	}
	wfByID, wfList := resolveWorkflows(data)
	defaultWorkflow := wfList[0]
	for _, v := range wfList {
		if v.def.IsDefault {
			defaultWorkflow = v
			break
		}
	}
	projectByID := map[string]rawProject{}
	for _, p := range data.Projects {
		projectByID[p.ID] = p
	}
	issueByID := map[string]*rawIssue{}
	for idx := range data.Issues {
		it := &data.Issues[idx]
		issueByID[it.ID] = it
	}
	tasksByIssue := map[string][]rawTask{}
	for _, t := range data.Tasks {
		tasksByIssue[t.IssueID] = append(tasksByIssue[t.IssueID], t)
	}
	commentsByIssue := map[string][]rawComment{}
	for _, c := range data.Comments {
		commentsByIssue[c.IssueID] = append(commentsByIssue[c.IssueID], c)
	}
	childrenByParent := map[string][]string{}
	for _, it := range data.Issues {
		if it.ParentIssueID != "" {
			if _, ok := issueByID[it.ParentIssueID]; ok {
				childrenByParent[it.ParentIssueID] = append(childrenByParent[it.ParentIssueID], it.ID)
			}
		}
	}

	identifier := func(it rawIssue) string {
		prefix := strings.TrimSpace(data.WorkspacePrefix)
		if prefix == "" {
			prefix = "WS"
		}
		return prefix + "-" + strconv.Itoa(int(it.Number))
	}
	nameOf := func(typ, id string) *string {
		if id == "" {
			return nil
		}
		if name, ok := data.Names[id]; ok && name != "" {
			return &name
		}
		short := id
		if len(short) > 8 {
			short = short[:8]
		}
		label := short
		switch typ {
		case "member":
			label = "成员 " + short
		case "agent":
			label = "Agent " + short
		}
		return &label
	}
	workflowForIssue := func(it rawIssue) *workflowView {
		if it.ProjectID != "" {
			if p, ok := projectByID[it.ProjectID]; ok && p.WorkflowID != "" {
				if wf, ok := wfByID[p.WorkflowID]; ok {
					return wf
				}
			}
		}
		return defaultWorkflow
	}
	projectName := func(it rawIssue) string {
		if p, ok := projectByID[it.ProjectID]; ok {
			return p.Title
		}
		return ""
	}
	issueRef := func(it rawIssue) IssueRef {
		return IssueRef{ID: it.ID, Identifier: identifier(it), Title: it.Title, Status: it.Status, Assignee: nameOf(it.AssigneeType, it.AssigneeID), UpdatedAt: formatTimePtr(&it.UpdatedAt)}
	}
	latestTask := func(issueID string) *rawTask {
		tasks := tasksByIssue[issueID]
		if len(tasks) == 0 {
			return nil
		}
		t := tasks[len(tasks)-1]
		return &t
	}
	activeTask := func(issueID string) *rawTask {
		for i := len(tasksByIssue[issueID]) - 1; i >= 0; i-- {
			t := tasksByIssue[issueID][i]
			switch t.Status {
			case "queued", "dispatched", "running", "waiting_local_directory", "pending", "in_progress":
				return &t
			}
		}
		return nil
	}
	statusCategory := func(key string) string {
		if s, ok := statusByKey[key]; ok && s.Category != "" {
			return s.Category
		}
		return "todo"
	}
	statusName := func(key string) string {
		if s, ok := statusByKey[key]; ok && s.Name != "" {
			return s.Name
		}
		return key
	}
	// The built-in blocked status and owner-named blocked columns stay
	// blocked even when their catalog category stays "started"; the seed now
	// uses the platform's blocked key instead of a custom key.
	isBlockedStatus := func(key string) bool {
		if key == "blocked" {
			return true
		}
		if s, ok := statusByKey[key]; ok {
			if s.Category == "blocked" {
				return true
			}
			if strings.Contains(s.Name, "阻塞") || strings.Contains(s.Name, "需介入") {
				return true
			}
		}
		return false
	}
	detectSignoff := func(it rawIssue) (*rawStep, *rawTask, bool) {
		wf := workflowForIssue(it)
		step, ok := wf.stepByKey[it.Status]
		if !ok || !stepManualGate(step) {
			return nil, nil, false
		}
		latest := latestTask(it.ID)
		if latest == nil || latest.Status != "completed" {
			return &step, latest, false
		}
		return &step, latest, true
	}
	nodeStatusOf := func(it rawIssue, tasks []rawTask) (string, string) {
		if isBlockedStatus(it.Status) {
			return "blocked", "已阻塞"
		}
		if activeTask(it.ID) != nil {
			return "running", "进行中"
		}
		cat := statusCategory(it.Status)
		if cat == "done" {
			return "passed", "已完成"
		}
		if cat == "cancelled" || cat == "closed" {
			return "cancelled", "已取消"
		}
		if len(tasks) > 0 {
			last := tasks[len(tasks)-1]
			if last.Status == "failed" || last.Status == "cancelled" {
				if last.Status == "failed" {
					return "failed", "执行失败"
				}
			}
		}
		if cat == "in_progress" || cat == "in_review" || cat == "started" {
			return "running", "进行中"
		}
		return "pending", "待开始"
	}

	// Group issues into runs: requirement tree roots + issues without a parent.
	type runRecord struct {
		root    *rawIssue
		nodeIDs []string
	}
	runRecords := make([]runRecord, 0)
	visited := map[string]bool{}
	for idx := range data.Issues {
		root := &data.Issues[idx]
		if root.ParentIssueID != "" {
			if _, ok := issueByID[root.ParentIssueID]; ok {
				continue
			}
		}
		wf := workflowForIssue(*root)
		projUsesWorkflow := false
		if root.ProjectID != "" {
			if p, ok := projectByID[root.ProjectID]; ok && p.WorkflowID != "" {
				projUsesWorkflow = true
			}
		}
		if !projUsesWorkflow && !wf.hasHandoff() {
			// Nothing in this workflow hands work off; skip plain backlog issues.
			continue
		}
		rec := runRecord{root: root}
		queue := []string{root.ID}
		for len(queue) > 0 {
			id := queue[0]
			queue = queue[1:]
			if visited[id] {
				continue
			}
			visited[id] = true
			if _, ok := issueByID[id]; !ok {
				continue
			}
			rec.nodeIDs = append(rec.nodeIDs, id)
			queue = append(queue, childrenByParent[id]...)
		}
		if len(rec.nodeIDs) == 1 && statusCategory(root.Status) == "unstarted" && len(tasksByIssue[root.ID]) == 0 {
			// An untouched issue sitting in 待办 is not a pipeline run yet.
			continue
		}
		if len(rec.nodeIDs) > 0 {
			runRecords = append(runRecords, rec)
		}
	}
	// Issues that only had a parent outside the loaded set were already roots;
	// remainders with a known parent were visited through their root.

	runs := make([]RunSummary, 0, len(runRecords))
	nodes := make([]Node, 0)
	edges := make([]Edge, 0)
	waitingSignoffs := make([]InboxSignoff, 0)
	escalations := make([]InboxEscalation, 0)
	stuck := make([]InboxStuck, 0)
	myTasks := make([]MyTaskItem, 0)
	timeline := make([]TimelineItem, 0)
	runByIssue := map[string]string{}

	staleThreshold := now.Add(-10 * time.Minute)

	for _, rec := range runRecords {
		root := rec.root
		wf := workflowForIssue(*root)
		projName := projectName(*root)
		runID := root.ID
		rootCategory := statusCategory(root.Status)

		runNodes := make([]Node, 0, len(rec.nodeIDs))
		nodeStatuses := map[string]string{}
		stationProgress := map[string]StationProgress{}
		attemptCount := 0
		retryCount := 0
		reworkCount := 0
		retryLimitExceeded := false
		doneNodes := 0
		failedNodes := 0
		activeNodes := 0
		rootHasWaiting := false
		maxUpdated := root.UpdatedAt
		branch := ""
		statusReason := ""
		initiator := ""
		if root.CreatorID != "" {
			if n := nameOf(root.CreatorType, root.CreatorID); n != nil {
				initiator = *n
			}
		}

		escalationStart := len(escalations)
		for _, nodeID := range rec.nodeIDs {
			it := issueByID[nodeID]
			if it == nil {
				continue
			}
			runByIssue[nodeID] = runID
			tasks := tasksByIssue[nodeID]
			attemptCount += len(tasks)
			var attempts []AttemptSummary
			for i, t := range tasks {
				attemptNo := int(t.Attempt)
				if attemptNo <= 0 {
					attemptNo = i + 1
				}
				verdict := t.Status
				reason := t.FailureReason
				if reason == "" {
					reason = t.Error
				}
				at := t.CreatedAt
				if t.CompletedAt != nil {
					at = *t.CompletedAt
				}
				attempts = append(attempts, AttemptSummary{Attempt: attemptNo, Verdict: verdict, Reason: reason, EvidencePath: "", EvidenceID: "", At: formatTime(at)})
				if attemptNo > 1 {
					retryCount += attemptNo - 1
				}
				if t.BranchName != "" {
					branch = t.BranchName
				}
				if t.Status == "failed" && reason != "" && statusReason == "" {
					statusReason = reason
				}
				tone := "gray"
				switch t.Status {
				case "completed":
					tone = "green"
				case "failed":
					tone = "red"
				case "running", "in_progress":
					tone = "indigo"
				case "queued", "dispatched", "waiting_local_directory", "pending":
					tone = "amber"
				}
				title := "Agent 执行"
				if t.Attempt > 0 {
					title = fmt.Sprintf("Agent 执行（第 %d 次）", t.Attempt)
				}
				detail := t.Error
				if detail == "" {
					detail = t.FailureReason
				}
				if detail == "" {
					detail = t.Status
				}
				nodeIDCopy := nodeID
				timeline = append(timeline, TimelineItem{ID: "task-" + t.ID, At: formatTime(at), Tone: tone, Title: title, Detail: detail, RunID: runID, NodeID: &nodeIDCopy})
			}
			if len(tasks) > 0 {
				last := tasks[len(tasks)-1]
				if last.Status == "failed" && last.Attempt > 0 && last.MaxAttempts > 0 && last.Attempt >= last.MaxAttempts {
					retryLimitExceeded = true
				}
			}
			if len(attempts) == 0 {
				attempts = []AttemptSummary{}
			}
			ns, nsLabel := nodeStatusOf(*it, tasks)
			nodeStatuses[nodeID] = ns
			if ns == "passed" {
				doneNodes++
			} else if ns == "failed" || ns == "blocked" {
				failedNodes++
			} else if ns == "running" {
				activeNodes++
			}
			if it.UpdatedAt.After(maxUpdated) {
				maxUpdated = it.UpdatedAt
			}
			accepted := parseAcceptance(it.Acceptance)
			if accepted == nil {
				accepted = []string{}
			}
			deps := data.Deps[nodeID]
			if deps == nil {
				deps = []string{}
			}
			step := wf.stepByKey[it.Status]
			stationName := statusName(it.Status)
			maxRetries := 0
			if latest := latestTask(nodeID); latest != nil {
				maxRetries = int(latest.MaxAttempts)
			}
			if maxRetries <= 0 {
				maxRetries = 3
			}
			// Build upstream summaries from dependency issues.
			upstream := make([]WorkPackageUpstream, 0, len(deps))
			for _, depID := range deps {
				dep := issueByID[depID]
				if dep == nil {
					continue
				}
				depStatus, depLabel := nodeStatusOf(*dep, tasksByIssue[depID])
				upstream = append(upstream, WorkPackageUpstream{NodeID: depID, Identifier: identifier(*dep), Title: dep.Title, Status: depStatus, StatusLabel: depLabel, EvidenceIDs: []string{}, EvidenceSummary: []string{}, ContractRefs: []string{}})
			}
			goal := strings.TrimSpace(it.Description)
			nextActions := []WorkPackageNextAction{}
			if ns == "pending" || ns == "failed" {
				nextActions = append(nextActions, WorkPackageNextAction{Label: "由负责人推进", Detail: "移动 Issue 状态即触发原生工作流派发。"})
			}
			wp := &WorkPackage{
				Goal: goal, GoalSource: "Issue 描述", Acceptance: accepted,
				EvidenceRequired: []string{}, OutputRequirements: []any{}, Upstream: upstream,
				Repo: "", Branch: branch, PathAllowlist: []string{}, PathAllowlistStatus: "unavailable",
				PathAllowlistNote: "原生数据不提供路径白名单", NextActions: nextActions,
				ManualGate: stepManualGate(step), SignoffStatus: "not_required", SignoffNote: "",
				DataGaps: []string{},
			}
			var latestForNode *rawTask
			if latest := latestTask(nodeID); latest != nil {
				latestForNode = latest
			} else {
				latestForNode = nil
			}
			dispatchedAt := formatTimePtr(&it.UpdatedAt)
			if latestForNode != nil {
				if latestForNode.DispatchedAt != nil {
					dispatchedAt = formatTimePtr(latestForNode.DispatchedAt)
				} else {
					dispatchedAt = formatTimePtr(&latestForNode.CreatedAt)
				}
			}
			node := Node{
				ID: it.ID, Key: identifier(*it), Identifier: identifier(*it), Title: it.Title,
				Kind: "task", Status: ns, StatusLabel: nsLabel,
				StationKey: it.Status, StationName: stationName, IssueStatus: it.Status,
				Assignee: nameOf(it.AssigneeType, it.AssigneeID), Deps: deps,
				FixNodeIDs: []string{}, Retries: max(0, len(tasks)-1), MaxRetries: maxRetries,
				Attempts: attempts, EvidenceIDs: []string{}, Gate: nil, Checks: []any{}, Findings: []any{},
				MergeCommit: nil, MergePRURL: nil, DispatchedAt: dispatchedAt,
				UpdatedAt: formatTime(it.UpdatedAt), ACs: accepted, WorkPackage: wp,
			}
			if len(tasks) > 1 {
				reworkCount++
			}
			runNodes = append(runNodes, node)
			nodes = append(nodes, node)

			// Inbox: waiting sign-off / escalation / stuck derived from native facts.
			stepPtr, latestPtr, isWaiting := detectSignoff(*it)
			waitingSince := formatTime(it.UpdatedAt)
			if latestPtr != nil && latestPtr.CompletedAt != nil {
				waitingSince = formatTime(*latestPtr.CompletedAt)
			}
			if isWaiting && stepPtr != nil {
				rootHasWaiting = true
				nextKey := ptrString(stepPtr.NextStatusKey)
				backKey := ptrString(stepPtr.BackStatusKey)
				signoff := InboxSignoff{
					ID: "signoff-" + it.ID, RunID: runID, NodeID: it.ID, NodeIdentifier: identifier(*it), NodeTitle: it.Title,
					IssueID: it.ID, IssueIdentifier: identifier(*it), GateName: statusName(it.Status),
					StationKey: it.Status, StatusKey: it.Status, StatusName: statusName(it.Status),
					NextStatusKey: nextKey, BackStatusKey: backKey, WaitingSince: waitingSince,
					Conditions: []InboxCondition{}, ChangedFiles: []any{}, EvidencePath: nil, GateHash: nil,
					Requirements: &InboxRequirements{Description: it.Description, Clauses: []InboxRequirementClause{}},
				}
				waitingSignoffs = append(waitingSignoffs, signoff)
				myTasks = append(myTasks, buildMyTask(*it, identifier(*it), runID, ns, nsLabel, stationName, "signoff", "确认或退回", "按原生工作流前进或回退状态。", it.UpdatedAt, stepManualGate(*stepPtr)))
			}
			switch nodeStatuses[nodeID] {
			case "blocked":
				blockedLatest := latestTask(nodeID)
				var latestRun *InboxStuckTaskRun
				if blockedLatest != nil {
					var dur *float64
					if blockedLatest.CompletedAt != nil && blockedLatest.StartedAt != nil {
						d := blockedLatest.CompletedAt.Sub(*blockedLatest.StartedAt).Seconds()
						dur = &d
					}
					errPtr := ptrString(blockedLatest.Error)
					latestRun = &InboxStuckTaskRun{TaskID: ptrString(blockedLatest.ID), Status: blockedLatest.Status, Attempt: intPtr(int(blockedLatest.Attempt)), MaxAttempts: intPtr(int(blockedLatest.MaxAttempts)), Error: errPtr, FailureReason: ptrString(blockedLatest.FailureReason), At: formatTimePtr(blockedLatest.CompletedAt), DurationSeconds: dur}
				}
				var latestComment *InboxStuckComment
				if cs := commentsByIssue[nodeID]; len(cs) > 0 {
					excerpt := excerptText(cs[0].Content, 160)
					latestComment = &InboxStuckComment{AuthorType: cs[0].AuthorType, AuthorName: nameOf(cs[0].AuthorType, cs[0].AuthorID), Excerpt: excerpt, At: formatTime(cs[0].At)}
				}
				reason := fmt.Sprintf("Issue 处于「%s」状态，需要人工处理后恢复到流程工位。", statusName(it.Status))
				if latestComment != nil && strings.TrimSpace(latestComment.Excerpt) != "" {
					reason = latestComment.Excerpt
				}
				waited := int(now.Sub(it.UpdatedAt).Seconds())
				if waited < 0 {
					waited = 0
				}
				stuck = append(stuck, InboxStuck{
					ID: "stuck-" + it.ID, RunID: runID, Kind: "blocked",
					NodeID: it.ID, NodeIdentifier: identifier(*it), NodeTitle: it.Title, IssueID: it.ID, IssueIdentifier: identifier(*it),
					GateName: statusName(it.Status), StationKey: it.Status, StationName: stationName, StatusKey: it.Status, IssueStatus: it.Status,
					Reason: reason, WaitingSince: formatTime(it.UpdatedAt), WaitedSeconds: waited, EvidenceCount: 0, ChainError: nil,
					CanRedispatch: false, CanTakeover: false, CanTerminate: true, NodeKind: "task", NodeStationKey: it.Status, NodeStationName: stationName,
					DispatchedAt: dispatchedAt, RunStatus: "in_progress", RunStatusReason: reason, LatestTaskRun: latestRun, LatestComment: latestComment,
					Requirements: &InboxRequirements{Description: it.Description, Clauses: []InboxRequirementClause{}},
				})
				myTasks = append(myTasks, buildMyTask(*it, identifier(*it), runID, ns, nsLabel, stationName, "fix", "解除阻塞或终止运行", "恢复到流程工位后由原生工作流重新派发。", it.UpdatedAt, false))
			case "failed":
				reason := statusReason
				if reason == "" {
					reason = "任务执行失败或 Issue 被阻塞"
				}
				esc := InboxEscalation{
					ID: "escalation-" + it.ID, RunID: runID, NodeID: it.ID, NodeIdentifier: identifier(*it), NodeTitle: it.Title,
					IssueID: it.ID, IssueIdentifier: identifier(*it), GateName: statusName(it.Status), StationKey: it.Status,
					Reason: reason, WaitingSince: waitingSince, MaxRetries: maxRetries, Attempts: attempts, EvidencePath: nil, GateHash: nil,
				}
				escalations = append(escalations, esc)
				myTasks = append(myTasks, buildMyTask(*it, identifier(*it), runID, ns, nsLabel, stationName, "fix", "处理失败", "可重新派发、接管或终止。", it.UpdatedAt, false))
			}
			if (nodeStatuses[nodeID] == "running" || nodeStatuses[nodeID] == "pending") && catStarted(statusCategory(it.Status)) {
				if activeTask(nodeID) != nil {
					myTasks = append(myTasks, buildMyTask(*it, identifier(*it), runID, ns, nsLabel, stationName, "wait", "等待执行", "Agent 正在执行。", it.UpdatedAt, false))
				}
			}
			// Stale: started issue with no active task and no recent activity.
			if nodeStatuses[nodeID] != "blocked" && catStarted(statusCategory(it.Status)) && activeTask(nodeID) == nil && !isWaiting {
				lastActivity := it.UpdatedAt
				if cs := commentsByIssue[nodeID]; len(cs) > 0 && cs[0].At.After(lastActivity) {
					lastActivity = cs[0].At
				}
				if latestPtr != nil {
					if latestPtr.CompletedAt != nil && latestPtr.CompletedAt.After(lastActivity) {
						lastActivity = *latestPtr.CompletedAt
					}
					if latestPtr.CreatedAt.After(lastActivity) {
						lastActivity = latestPtr.CreatedAt
					}
				}
				if lastActivity.Before(staleThreshold) {
					waited := int(now.Sub(lastActivity).Seconds())
					if waited < 0 {
						waited = 0
					}
					var latestRun *InboxStuckTaskRun
					if latestPtr != nil {
						var dur *float64
						if latestPtr.CompletedAt != nil && latestPtr.StartedAt != nil {
							d := latestPtr.CompletedAt.Sub(*latestPtr.StartedAt).Seconds()
							dur = &d
						}
						errPtr := ptrString(latestPtr.Error)
						latestRun = &InboxStuckTaskRun{TaskID: ptrString(latestPtr.ID), Status: latestPtr.Status, Attempt: intPtr(int(latestPtr.Attempt)), MaxAttempts: intPtr(int(latestPtr.MaxAttempts)), Error: errPtr, FailureReason: ptrString(latestPtr.FailureReason), At: formatTimePtr(latestPtr.CompletedAt), DurationSeconds: dur}
					}
					var latestComment *InboxStuckComment
					if cs := commentsByIssue[nodeID]; len(cs) > 0 {
						excerpt := excerptText(cs[0].Content, 160)
						latestComment = &InboxStuckComment{AuthorType: cs[0].AuthorType, AuthorName: nameOf(cs[0].AuthorType, cs[0].AuthorID), Excerpt: excerpt, At: formatTime(cs[0].At)}
					}
					reason := "阶段长期无执行活动，可能未触发派发或 Agent 未响应"
					if latestPtr != nil && latestPtr.Status == "failed" {
						if latestPtr.FailureReason != "" {
							reason = latestPtr.FailureReason
						} else if latestPtr.Error != "" {
							reason = latestPtr.Error
						}
					}
					stuck = append(stuck, InboxStuck{
						ID: "stuck-" + it.ID, RunID: runID, Kind: "dispatched_no_evidence",
						NodeID: it.ID, NodeIdentifier: identifier(*it), NodeTitle: it.Title, IssueID: it.ID, IssueIdentifier: identifier(*it),
						GateName: statusName(it.Status), StationKey: it.Status, StationName: stationName, StatusKey: it.Status, IssueStatus: it.Status,
						Reason: reason, WaitingSince: formatTime(lastActivity), WaitedSeconds: waited, EvidenceCount: 0, ChainError: nil,
						CanRedispatch: true, CanTakeover: true, CanTerminate: true, NodeKind: "task", NodeStationKey: it.Status, NodeStationName: stationName,
						DispatchedAt: dispatchedAt, RunStatus: "in_progress", RunStatusReason: reason, LatestTaskRun: latestRun, LatestComment: latestComment,
						Requirements: &InboxRequirements{Description: it.Description, Clauses: []InboxRequirementClause{}},
						Followup:     &InboxStuckFollowup{Active: false, StationKey: it.Status, Actions: InboxStuckFollowupActions{CancelTask: false, Resume: false, Redispatch: true, Terminate: true, TriggerLoop: false}},
					})
				}
			}

			// Station progress uses the node's workflow when it differs from the run's.
			_ = stationProgress
		}

		// Edges between nodes in this run.
		nodeSet := map[string]bool{}
		for _, id := range rec.nodeIDs {
			nodeSet[id] = true
		}
		for _, id := range rec.nodeIDs {
			for _, depID := range data.Deps[id] {
				if !nodeSet[depID] {
					continue
				}
				state := "pending"
				switch {
				case nodeStatuses[depID] == "passed" && nodeStatuses[id] == "passed":
					state = "done"
				case nodeStatuses[id] == "running" || nodeStatuses[id] == "blocked" || nodeStatuses[id] == "failed":
					state = "active"
				}
				edges = append(edges, Edge{ID: "dep-" + depID + "-" + id, From: depID, To: id, Kind: "dep", State: state})
			}
		}

		// Run state. A finished root requirement is delivered even when leftover
		// unstarted descendants remain in 待办: nothing is executing, and the
		// project board already shows the root under 已完成.
		runEscalations := len(escalations) - escalationStart
		status := "in_progress"
		totalNodes := len(rec.nodeIDs)
		if totalNodes > 0 && doneNodes == totalNodes {
			status = "delivered"
		} else if rootCategory == "cancelled" || rootCategory == "closed" {
			status = "cancelled"
		} else if rootHasWaiting {
			status = "waiting_confirmation"
		} else if runEscalations > 0 || failedNodes > 0 {
			status = "escalated"
		} else if rootCategory == "done" && activeNodes == 0 {
			status = "delivered"
		}
		switch status {
		case "escalated":
			if statusReason == "" {
				statusReason = "存在失败或被阻塞的节点"
			}
		case "waiting_confirmation":
			statusReason = "等待人工确认"
		case "delivered":
			if doneNodes == totalNodes {
				statusReason = "全部节点已完成"
			} else {
				statusReason = "根需求已完成"
			}
		case "cancelled":
			statusReason = "已取消"
		default:
			statusReason = "进行中"
		}

		// Station progress for the root's workflow.
		curKey := root.Status
		curIdx, curInWorkflow := wf.indexByKey[curKey]
		if !curInWorkflow {
			curIdx = 0
		}
		stations := make([]StationProgress, 0, len(wf.stations))
		for i, st := range wf.stations {
			state := "pending"
			if curInWorkflow {
				switch {
				case i < curIdx || (i == curIdx && status == "delivered"):
					state = "done"
				case i == curIdx:
					if rootHasWaiting {
						state = "wait"
					} else if status == "escalated" {
						state = "fail"
					} else {
						state = "current"
					}
				}
			} else if i == 0 {
				state = "current"
			}
			stations = append(stations, StationProgress{StatusKey: st.StatusKey, Name: st.Name, State: state, Gate: "", Detail: ""})
		}
		if !curInWorkflow && len(stations) == 0 {
			stations = append(stations, StationProgress{StatusKey: curKey, Name: statusName(curKey), State: "current", Gate: "", Detail: ""})
		}

		var duration *float64
		if status == "delivered" || status == "cancelled" {
			d := maxUpdated.Sub(root.CreatedAt).Seconds()
			if d < 0 {
				d = 0
			}
			duration = &d
		}
		stationIndex := curIdx
		if !curInWorkflow {
			stationIndex = 0
		}
		run := RunSummary{
			ID: runID, Title: root.Title, RootIssue: issueRef(*root), Project: projName, Workflow: wf.def.Name,
			Repo: "", Branch: branch, MergeStrategy: "squash", Status: status, StatusReason: statusReason,
			CreatedAt: formatTime(root.CreatedAt), UpdatedAt: formatTime(maxUpdated), DurationSeconds: duration,
			Initiator: initiator, StationIndex: stationIndex, Stations: stations,
			NodeIDs: append([]string{}, rec.nodeIDs...), EvidenceIDs: []string{},
			ReworkCount: reworkCount, RetryCount: retryCount, RetryLimitExceeded: retryLimitExceeded,
			Acceptance: parseAcceptance(root.Acceptance),
			Metrics:    RunMetrics{TotalNodes: totalNodes, DoneNodes: doneNodes, ActiveNodes: activeNodes, FailedNodes: failedNodes, Attempts: attemptCount},
		}
		if run.Acceptance == nil {
			run.Acceptance = []string{}
		}
		// Update stuck entries' run status if they belong to this run.
		for i := range stuck {
			if stuck[i].RunID == runID {
				stuck[i].RunStatus = status
			}
		}
		runs = append(runs, run)
	}

	// Timeline comments (recent first already), merged with task events.
	for _, c := range data.Comments {
		runID, ok := runByIssue[c.IssueID]
		if !ok {
			continue
		}
		issueID := c.IssueID
		author := c.AuthorType
		if n := nameOf(c.AuthorType, c.AuthorID); n != nil {
			author = *n
		}
		detail := excerptText(c.Content, 200)
		if detail == "" {
			detail = author
		}
		timeline = append(timeline, TimelineItem{ID: "comment-" + c.IssueID + "-" + formatTime(c.At), At: formatTime(c.At), Tone: "gray", Title: author + " 评论", Detail: detail, RunID: runID, NodeID: &issueID})
	}
	sort.SliceStable(timeline, func(i, j int) bool { return timeline[i].At > timeline[j].At })
	if len(timeline) > 300 {
		timeline = timeline[:300]
	}

	// Metrics
	metrics := Metrics{}
	activeCount := 0
	var deliveredSum float64
	deliveredCount := 0
	deliveredWeek := 0
	weekAgo := now.Add(-7 * 24 * time.Hour)
	for _, r := range runs {
		switch r.Status {
		case "in_progress", "waiting_confirmation", "escalated":
			activeCount++
		case "delivered":
			if r.DurationSeconds != nil {
				deliveredSum += *r.DurationSeconds
				deliveredCount++
			}
			if t, err := time.Parse(time.RFC3339, r.UpdatedAt); err == nil && t.After(weekAgo) {
				deliveredWeek++
			}
		}
	}
	metrics.ActiveRuns = activeCount
	metrics.WaitingConfirmation = len(waitingSignoffs)
	metrics.DeliveredThisWeek = deliveredWeek
	if len(waitingSignoffs) > 0 {
		var total float64
		count := 0
		for _, s := range waitingSignoffs {
			if t, err := time.Parse(time.RFC3339, s.WaitingSince); err == nil {
				waited := now.Sub(t).Seconds()
				if waited < 0 {
					waited = 0
				}
				total += waited
				count++
			}
		}
		if count > 0 {
			avg := total / float64(count)
			metrics.AvgWaitSeconds = &avg
		}
	}
	if deliveredCount > 0 {
		avg := deliveredSum / float64(deliveredCount)
		metrics.AvgDeliverySeconds = &avg
	}

	lastSync := ""
	for _, r := range runs {
		if r.UpdatedAt > lastSync {
			lastSync = r.UpdatedAt
		}
	}
	var lastSyncPtr *string
	if lastSync != "" {
		lastSyncPtr = &lastSync
	}
	workflowInfo := defaultWorkflow.info("")
	if len(runs) > 0 {
		for _, r := range runs {
			for _, wf := range wfList {
				if wf.def.Name == r.Workflow {
					workflowInfo = wf.info(r.Project)
					break
				}
			}
			break
		}
	}

	snapshot := &Snapshot{
		Version: 1,
		Source: Source{
			Mode: "live", Repo: "", StateBranch: "", Revision: "", RevisionShort: "",
			SyncedAt: lastSyncPtr, StateBranchUpdated: lastSyncPtr,
			GeneratedAt: formatTime(now), WorkflowFile: "issue_workflow",
		},
		Workflow: workflowInfo,
		Runs:     runs, Nodes: nodes, Edges: edges,
		Evidence: []any{}, Gates: []any{}, Timeline: timeline, Decisions: []any{}, MyTasks: myTasks,
		Inbox:   InboxSnapshot{WaitingSignoffs: waitingSignoffs, Escalations: escalations, Stuck: stuck},
		Metrics: metrics,
		Health: Health{
			StatusBranchPresent: true, WorkflowLoaded: true, LastSyncAt: lastSyncPtr,
			ControlLoop: "running", ControlLoopLabel: "原生数据只读视图",
			HashChainOK: true, HashChainVerified: 0, HashChainTotal: 0,
			UnresolvedEscalations: len(escalations), DriftCount: 0,
		},
	}
	return applyFilters(snapshot, opts)
}

func catStarted(category string) bool {
	return category == "in_progress" || category == "in_review" || category == "started"
}

func buildMyTask(issue rawIssue, identifier, runID, nodeStatus, nodeStatusLabel, stationName, actionKind, nextAction, detail string, updated time.Time, manualGate bool) MyTaskItem {
	assignee := "未指派"
	assigneeType := "unassigned"
	if issue.AssigneeID != "" {
		assignee = issue.AssigneeID
		assigneeType = issue.AssigneeType
	}
	waiting := formatTime(updated)
	return MyTaskItem{
		ID: "mytask-" + issue.ID + "-" + actionKind, RunID: runID, NodeID: issue.ID, IssueID: issue.ID,
		IssueIdentifier: identifier, IssueTitle: issue.Title, IssueStatus: issue.Status,
		StationKey: issue.Status, StationName: stationName, Status: nodeStatus, StatusLabel: nodeStatusLabel,
		Assignee: assignee, AssigneeType: assigneeType, WaitingSince: &waiting,
		Reason: nextAction, NextAction: nextAction, NextActionDetail: detail, ActionKind: actionKind, ManualGate: manualGate,
	}
}

func intPtr(v int) *int { return &v }

func excerptText(text string, limit int) string {
	clean := strings.TrimSpace(text)
	clean = strings.ReplaceAll(clean, "\r", "")
	clean = strings.ReplaceAll(clean, "\n", " ")
	if len([]rune(clean)) > limit {
		return string([]rune(clean)[:limit]) + "…"
	}
	return clean
}

// filterNodes keeps nodes whose issue ids are in keepNodes.
func filterNodes(nodes []Node, keepNodes map[string]bool) []Node {
	out := make([]Node, 0, len(nodes))
	for _, n := range nodes {
		if keepNodes[n.ID] {
			out = append(out, n)
		}
	}
	return out
}

func filterEdgesByNodes(edges []Edge, nodes []Node) []Edge {
	keep := map[string]bool{}
	for _, n := range nodes {
		keep[n.ID] = true
	}
	out := make([]Edge, 0, len(edges))
	for _, e := range edges {
		if keep[e.From] && keep[e.To] {
			out = append(out, e)
		}
	}
	return out
}

func filterSignoffs(items []InboxSignoff, keepRun map[string]bool) []InboxSignoff {
	out := make([]InboxSignoff, 0, len(items))
	for _, it := range items {
		if keepRun[it.RunID] {
			out = append(out, it)
		}
	}
	return out
}

func filterEscalations(items []InboxEscalation, keepRun map[string]bool) []InboxEscalation {
	out := make([]InboxEscalation, 0, len(items))
	for _, it := range items {
		if keepRun[it.RunID] {
			out = append(out, it)
		}
	}
	return out
}

func filterStuck(items []InboxStuck, keepRun map[string]bool) []InboxStuck {
	out := make([]InboxStuck, 0, len(items))
	for _, it := range items {
		if keepRun[it.RunID] {
			out = append(out, it)
		}
	}
	return out
}

func filterMyTasks(items []MyTaskItem, keepRun map[string]bool) []MyTaskItem {
	out := make([]MyTaskItem, 0, len(items))
	for _, it := range items {
		if keepRun[it.RunID] {
			out = append(out, it)
		}
	}
	return out
}

func filterTimeline(items []TimelineItem, keepRun map[string]bool) []TimelineItem {
	out := make([]TimelineItem, 0, len(items))
	for _, it := range items {
		if keepRun[it.RunID] {
			out = append(out, it)
		}
	}
	return out
}

// SnapshotHandler serves the read-only native snapshot.
func SnapshotHandler(pool *pgxpool.Pool, workspaceID string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json; charset=utf-8")
		if workspaceID == "" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"available":false,"code":"workspace_missing","message":"缺少工作区上下文"}`))
			return
		}
		snapshot, err := Load(r.Context(), pool, workspaceID, time.Now())
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			payload, _ := json.Marshal(map[string]any{"available": false, "code": "native_read_failed", "message": "读取原生数据失败：" + err.Error()})
			_, _ = w.Write(payload)
			return
		}
		snapshot = applyFilters(snapshot, Options{Run: r.URL.Query().Get("run"), Issue: r.URL.Query().Get("issue")})
		payload, _ := json.Marshal(map[string]any{"available": true, "snapshot": snapshot})
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
	}
}

func applyFilters(snapshot *Snapshot, opts Options) *Snapshot {
	if opts.Run == "" && opts.Issue == "" {
		return snapshot
	}
	nodesByID := make(map[string]Node, len(snapshot.Nodes))
	for _, n := range snapshot.Nodes {
		nodesByID[n.ID] = n
	}
	matchesRun := func(r RunSummary) bool {
		if opts.Run != "" && r.ID != opts.Run && r.RootIssue.ID != opts.Run &&
			!strings.EqualFold(r.RootIssue.Identifier, opts.Run) {
			return false
		}
		if opts.Issue == "" {
			return true
		}
		if r.RootIssue.ID == opts.Issue || strings.EqualFold(r.RootIssue.Identifier, opts.Issue) {
			return true
		}
		for _, nid := range r.NodeIDs {
			if nid == opts.Issue {
				return true
			}
			if n, ok := nodesByID[nid]; ok && strings.EqualFold(n.Identifier, opts.Issue) {
				return true
			}
		}
		return false
	}
	keepRuns := map[string]bool{}
	allNodeIDs := map[string]bool{}
	runs := make([]RunSummary, 0, len(snapshot.Runs))
	for _, r := range snapshot.Runs {
		if !matchesRun(r) {
			continue
		}
		runs = append(runs, r)
		keepRuns[r.ID] = true
		for _, nid := range r.NodeIDs {
			allNodeIDs[nid] = true
		}
	}
	nodes := filterNodes(snapshot.Nodes, allNodeIDs)
	edges := filterEdgesByNodes(snapshot.Edges, nodes)
	waiting := filterSignoffs(snapshot.Inbox.WaitingSignoffs, keepRuns)
	escalations := filterEscalations(snapshot.Inbox.Escalations, keepRuns)
	stuck := filterStuck(snapshot.Inbox.Stuck, keepRuns)
	myTasks := filterMyTasks(snapshot.MyTasks, keepRuns)
	timeline := filterTimeline(snapshot.Timeline, keepRuns)
	out := *snapshot
	out.Runs = runs
	out.Nodes = nodes
	out.Edges = edges
	out.Inbox = InboxSnapshot{WaitingSignoffs: waiting, Escalations: escalations, Stuck: stuck}
	out.MyTasks = myTasks
	out.Timeline = timeline
	return &out
}

// RegisterRoutes mounts the read-only pipeline console endpoints on a router
// that already enforces workspace membership.
func RegisterRoutes(r chi.Router, pool *pgxpool.Pool, workspaceID func(context.Context) string) {
	r.Get("/api/pipeline-console/snapshot", func(w http.ResponseWriter, req *http.Request) {
		SnapshotHandler(pool, workspaceID(req.Context()))(w, req)
	})
}
