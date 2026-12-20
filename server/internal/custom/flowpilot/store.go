package flowpilot

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Store is the slice of the generated query set the flow guardrails read.
type Store interface {
	GetIssueInWorkspace(ctx context.Context, arg db.GetIssueInWorkspaceParams) (db.Issue, error)
	GetProjectInWorkspace(ctx context.Context, arg db.GetProjectInWorkspaceParams) (db.Project, error)
	ListLabelsByIssue(ctx context.Context, arg db.ListLabelsByIssueParams) ([]db.IssueLabel, error)
	ListLabels(ctx context.Context, arg db.ListLabelsParams) ([]db.ListLabelsRow, error)
	ListLabelsForIssues(ctx context.Context, arg db.ListLabelsForIssuesParams) ([]db.ListLabelsForIssuesRow, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	ListAllAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	ListActivitiesForIssue(ctx context.Context, arg db.ListActivitiesForIssueParams) ([]db.ActivityLog, error)
	ListCommentsForIssue(ctx context.Context, arg db.ListCommentsForIssueParams) ([]db.Comment, error)
	ListIssueWakeups(ctx context.Context, arg db.ListIssueWakeupsParams) ([]db.ListIssueWakeupsRow, error)
	ListIssues(ctx context.Context, arg db.ListIssuesParams) ([]db.ListIssuesRow, error)
	AttachLabelToIssue(ctx context.Context, arg db.AttachLabelToIssueParams) (db.AttachLabelToIssueRow, error)
}

var _ Store = (*db.Queries)(nil)

// Read windows: the guardrails only need recent history and a bounded page of
// workspace issues for Milestone batches.
const (
	activityWindow = 500
	commentWindow  = 200
	issuePageSize  = 500
	maxIssuePages  = 20
)

// ErrIssueNotFound is returned when the issue does not exist in the workspace.
var ErrIssueNotFound = errors.New("issue not found")

// LoadState reads the issue's guardrail inputs and reports whether the issue's
// workflow is the v1.1 eight-column pipeline.
func LoadState(ctx context.Context, store Store, workspaceID, issueID pgtype.UUID) (SnapshotInput, bool, error) {
	issue, err := store.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
		ID:          issueID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SnapshotInput{}, false, ErrIssueNotFound
		}
		return SnapshotInput{}, false, fmt.Errorf("load issue: %w", err)
	}
	statusKeys, err := workflowStatusKeys(ctx, store, workspaceID, issue.ProjectID)
	if err != nil {
		return SnapshotInput{}, false, err
	}
	active := IsV11Workflow(statusKeys)
	state := SnapshotInput{
		Active:          active,
		IssueID:         util.UUIDToString(issue.ID),
		Status:          issue.Status,
		IssueLabels:     []Label{},
		Transitions:     []Transition{},
		Comments:        []Comment{},
		AgentIDs:        map[string]string{},
		ExistingRules:   []ExistingRule{},
		WorkspaceLabels: []Label{},
		BatchIssues:     []BatchIssue{},
	}
	if !active {
		return state, false, nil
	}

	issueLabels, err := store.ListLabelsByIssue(ctx, db.ListLabelsByIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list issue labels: %w", err)
	}
	state.IssueLabels = issueLabelList(issueLabels)

	workspaceLabels, err := store.ListLabels(ctx, db.ListLabelsParams{
		WorkspaceID:  workspaceID,
		ResourceType: "issue",
	})
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list workspace labels: %w", err)
	}
	for _, label := range workspaceLabels {
		state.WorkspaceLabels = append(state.WorkspaceLabels, Label{
			ID:   util.UUIDToString(label.ID),
			Name: label.Name,
		})
	}

	activities, err := store.ListActivitiesForIssue(ctx, db.ListActivitiesForIssueParams{
		IssueID: issue.ID,
		Limit:   activityWindow,
	})
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list issue activities: %w", err)
	}
	rows := make([]Activity, 0, len(activities))
	for _, row := range activities {
		rows = append(rows, Activity{Action: row.Action, Details: row.Details})
	}
	state.Transitions = TransitionsFromActivities(rows)

	comments, err := store.ListCommentsForIssue(ctx, db.ListCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: workspaceID,
		Limit:       commentWindow,
	})
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list issue comments: %w", err)
	}
	for _, comment := range comments {
		state.Comments = append(state.Comments, Comment{
			ID:      util.UUIDToString(comment.ID),
			Content: comment.Content,
		})
	}

	agents, err := store.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list agents: %w", err)
	}
	agentUUIDs := make([]pgtype.UUID, 0, len(agents))
	for _, agent := range agents {
		name := strings.ToLower(strings.TrimSpace(agent.Name))
		if name != "" {
			state.AgentIDs[name] = util.UUIDToString(agent.ID)
		}
		agentUUIDs = append(agentUUIDs, agent.ID)
	}

	rules, err := store.ListIssueWakeups(ctx, db.ListIssueWakeupsParams{
		AgentIds:    agentUUIDs,
		WorkspaceID: workspaceID,
		IssueID:     issue.ID,
	})
	if err != nil {
		return SnapshotInput{}, false, fmt.Errorf("list issue wakeups: %w", err)
	}
	for _, rule := range rules {
		state.ExistingRules = append(state.ExistingRules, ExistingRule{
			AgentID:   util.UUIDToString(rule.AgentID),
			Mode:      rule.Mode,
			Enabled:   rule.Enabled,
			Condition: rule.Condition,
		})
	}

	if milestone, ok := MilestoneOf(state.IssueLabels); ok {
		batch, err := loadMilestoneBatch(ctx, store, workspaceID, milestone, issue.ID)
		if err != nil {
			return SnapshotInput{}, false, err
		}
		state.BatchIssues = batch
	}
	return state, true, nil
}

// BuildIssueSnapshot reads the issue guardrail state and the wakeup plan a sync
// should apply.
func BuildIssueSnapshot(ctx context.Context, store Store, workspaceID, issueID pgtype.UUID) (Snapshot, WakeupPlan, error) {
	state, _, err := LoadState(ctx, store, workspaceID, issueID)
	if err != nil {
		return Snapshot{}, WakeupPlan{}, err
	}
	snapshot, plan := BuildSnapshot(state)
	return snapshot, plan, nil
}

// SyncOutcome is what one sync applied on top of the snapshot. Created holds
// the wakeup rule keys added, AttachedLabel is true when the circuit breaker
// attached need-human-help in this pass.
type SyncOutcome struct {
	Snapshot      Snapshot
	Created       []string
	AttachedLabel bool
	LabelID       pgtype.UUID
	Revision      int64
	Errors        []string
}

// WakeupRequest is one rule the endpoint asks the transport to create.
type WakeupRequest struct {
	AgentID     string
	Instruction string
	Condition   json.RawMessage
}

// SyncIssue applies the guardrail side effects: it attaches need-human-help
// when the breaker is tripped and the label is missing, and creates the missing
// wakeup rules. When createWakeup is nil only the label is reconciled.
func SyncIssue(
	ctx context.Context,
	store Store,
	workspaceID, issueID pgtype.UUID,
	createWakeup func(WakeupRequest) error,
) (SyncOutcome, error) {
	state, active, err := LoadState(ctx, store, workspaceID, issueID)
	if err != nil {
		return SyncOutcome{}, err
	}
	snapshot, plan := BuildSnapshot(state)
	outcome := SyncOutcome{Snapshot: snapshot, Created: []string{}, Errors: []string{}}
	if !active {
		return outcome, nil
	}

	if snapshot.Breaker.Tripped && !snapshot.Labels.NeedHumanHelp {
		attached, labelID, revision, err := attachLabel(ctx, store, workspaceID, issueID, state.IssueLabels, state.WorkspaceLabels, LabelNeedHumanHelp)
		if err != nil {
			return SyncOutcome{}, err
		}
		if attached {
			outcome.AttachedLabel = true
			outcome.LabelID = labelID
			outcome.Revision = revision
			snapshot.Labels.NeedHumanHelp = true
		}
	}

	if createWakeup != nil {
		for _, spec := range plan.Create {
			agentID := state.AgentIDs[strings.ToLower(strings.TrimSpace(spec.AgentName))]
			if agentID == "" {
				continue
			}
			condition, err := json.Marshal(spec.Condition)
			if err != nil {
				outcome.Errors = append(outcome.Errors, fmt.Sprintf("%s: invalid condition", spec.Key))
				continue
			}
			if err := createWakeup(WakeupRequest{
				AgentID:     agentID,
				Instruction: spec.Instruction,
				Condition:   condition,
			}); err != nil {
				outcome.Errors = append(outcome.Errors, fmt.Sprintf("%s: %v", spec.Key, err))
				continue
			}
			outcome.Created = append(outcome.Created, spec.Key)
		}
	}

	if len(outcome.Created) > 0 || outcome.AttachedLabel {
		refreshed, _, err := LoadState(ctx, store, workspaceID, issueID)
		if err != nil {
			return SyncOutcome{}, err
		}
		snapshot, _ = BuildSnapshot(refreshed)
		outcome.Snapshot = snapshot
	}
	return outcome, nil
}

// StatusChangeResult is the breaker decision after one status transition.
type StatusChangeResult struct {
	Active        bool
	Outcome       ReturnOutcome
	AttachedLabel bool
	LabelID       pgtype.UUID
	IssueRevision int64
}

// HandleStatusChange evaluates a status write of a v1.1 issue and attaches
// need-human-help when the third Code Review → In Progress return trips the
// circuit breaker. It reads the prior transition count from the activity log;
// when the current transition has already been recorded as the newest row it
// is excluded so the return is counted exactly once.
func HandleStatusChange(
	ctx context.Context,
	store Store,
	workspaceID, issueID pgtype.UUID,
	prevStatus, nextStatus string,
) (StatusChangeResult, error) {
	result := StatusChangeResult{}
	issue, err := store.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
		ID:          issueID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return result, ErrIssueNotFound
		}
		return result, fmt.Errorf("load issue: %w", err)
	}
	statusKeys, err := workflowStatusKeys(ctx, store, workspaceID, issue.ProjectID)
	if err != nil {
		return result, err
	}
	if !IsV11Workflow(statusKeys) {
		return result, nil
	}
	result.Active = true

	activities, err := store.ListActivitiesForIssue(ctx, db.ListActivitiesForIssueParams{
		IssueID: issue.ID,
		Limit:   activityWindow,
	})
	if err != nil {
		return result, fmt.Errorf("list issue activities: %w", err)
	}
	rows := make([]Activity, 0, len(activities))
	for _, row := range activities {
		rows = append(rows, Activity{Action: row.Action, Details: row.Details})
	}
	transitions := TransitionsFromActivities(rows)
	current := Transition{From: prevStatus, To: nextStatus}
	if len(transitions) > 0 && transitions[len(transitions)-1] == current {
		transitions = transitions[:len(transitions)-1]
	}
	outcome := EvaluateTransition(prevStatus, nextStatus, CountReturns(transitions))
	result.Outcome = outcome
	if !outcome.TrippedNow {
		return result, nil
	}

	issueLabels, err := store.ListLabelsByIssue(ctx, db.ListLabelsByIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return result, fmt.Errorf("list issue labels: %w", err)
	}
	labels := issueLabelList(issueLabels)
	if HasLabel(labels, LabelNeedHumanHelp) {
		return result, nil
	}
	workspaceLabels, err := store.ListLabels(ctx, db.ListLabelsParams{
		WorkspaceID:  workspaceID,
		ResourceType: "issue",
	})
	if err != nil {
		return result, fmt.Errorf("list workspace labels: %w", err)
	}
	labelList := make([]Label, 0, len(workspaceLabels))
	for _, label := range workspaceLabels {
		labelList = append(labelList, Label{ID: util.UUIDToString(label.ID), Name: label.Name})
	}
	attached, labelID, revision, err := attachLabel(ctx, store, workspaceID, issue.ID, labels, labelList, LabelNeedHumanHelp)
	if err != nil {
		return result, err
	}
	if attached {
		result.AttachedLabel = true
		result.LabelID = labelID
		result.IssueRevision = revision
	}
	return result, nil
}

// attachLabel attaches the named workspace label when the issue lacks it and
// the workspace has that label. It returns whether the attach changed the issue.
func attachLabel(
	ctx context.Context,
	store Store,
	workspaceID, issueID pgtype.UUID,
	issueLabels, workspaceLabels []Label,
	name string,
) (bool, pgtype.UUID, int64, error) {
	if HasLabel(issueLabels, name) {
		return false, pgtype.UUID{}, 0, nil
	}
	var labelID pgtype.UUID
	for _, label := range workspaceLabels {
		if strings.EqualFold(strings.TrimSpace(label.Name), name) && label.ID != "" {
			parsed, err := util.ParseUUID(label.ID)
			if err != nil {
				continue
			}
			labelID = parsed
			break
		}
	}
	if !labelID.Valid {
		return false, pgtype.UUID{}, 0, nil
	}
	row, err := store.AttachLabelToIssue(ctx, db.AttachLabelToIssueParams{
		IssueID:     issueID,
		LabelID:     labelID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return false, pgtype.UUID{}, 0, fmt.Errorf("attach %s label: %w", name, err)
	}
	return row.Changed, labelID, row.IssueRevision, nil
}

func issueLabelList(rows []db.IssueLabel) []Label {
	out := make([]Label, 0, len(rows))
	for _, row := range rows {
		out = append(out, Label{ID: util.UUIDToString(row.ID), Name: row.Name})
	}
	return out
}

// workflowStatusKeys resolves the status keys of the workflow the issue's
// project runs (the workspace default workflow when the project has none).
func workflowStatusKeys(ctx context.Context, store Store, workspaceID, projectID pgtype.UUID) ([]string, error) {
	workflows, err := store.ListIssueWorkflows(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list issue workflows: %w", err)
	}
	var chosen *db.IssueWorkflow
	if projectID.Valid {
		project, err := store.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
			ID:          projectID,
			WorkspaceID: workspaceID,
		})
		if err == nil && project.WorkflowID.Valid {
			for i := range workflows {
				if workflows[i].ID == project.WorkflowID {
					chosen = &workflows[i]
					break
				}
			}
		} else if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("load project workflow: %w", err)
		}
	}
	if chosen == nil {
		for i := range workflows {
			if workflows[i].IsDefault {
				chosen = &workflows[i]
				break
			}
		}
	}
	if chosen == nil {
		return nil, nil
	}
	var steps []struct {
		StatusKey string `json:"status_key"`
	}
	if err := json.Unmarshal(chosen.Steps, &steps); err != nil {
		return nil, nil
	}
	keys := make([]string, 0, len(steps))
	for _, step := range steps {
		if key := strings.TrimSpace(step.StatusKey); key != "" {
			keys = append(keys, key)
		}
	}
	return keys, nil
}

// loadMilestoneBatch lists every workspace issue carrying the same Milestone
// label as the current issue.
func loadMilestoneBatch(
	ctx context.Context,
	store Store,
	workspaceID pgtype.UUID,
	milestone string,
	currentIssueID pgtype.UUID,
) ([]BatchIssue, error) {
	issues := make([]db.ListIssuesRow, 0, issuePageSize)
	for page := 0; page < maxIssuePages; page++ {
		rows, err := store.ListIssues(ctx, db.ListIssuesParams{
			WorkspaceID: workspaceID,
			Limit:       issuePageSize,
			Offset:      int32(page * issuePageSize),
		})
		if err != nil {
			return nil, fmt.Errorf("list workspace issues: %w", err)
		}
		issues = append(issues, rows...)
		if len(rows) < issuePageSize {
			break
		}
	}
	if len(issues) == 0 {
		return nil, nil
	}
	ids := make([]pgtype.UUID, 0, len(issues))
	for _, issue := range issues {
		ids = append(ids, issue.ID)
	}
	rows, err := store.ListLabelsForIssues(ctx, db.ListLabelsForIssuesParams{
		IssueIds:    ids,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return nil, fmt.Errorf("list labels for workspace issues: %w", err)
	}
	matches := make(map[string]bool)
	for _, row := range rows {
		if labelMilestone, ok := MilestoneOf([]Label{{ID: util.UUIDToString(row.ID), Name: row.Name}}); ok &&
			strings.EqualFold(labelMilestone, milestone) {
			matches[util.UUIDToString(row.IssueID)] = true
		}
	}
	batch := make([]BatchIssue, 0, len(matches))
	foundCurrent := false
	for _, issue := range issues {
		id := util.UUIDToString(issue.ID)
		if id == util.UUIDToString(currentIssueID) {
			foundCurrent = true
		}
		if !matches[id] {
			continue
		}
		batch = append(batch, BatchIssue{
			ID:         id,
			Identifier: fmt.Sprintf("#%d", issue.Number),
			Title:      issue.Title,
			Status:     issue.Status,
		})
	}
	if !foundCurrent {
		// The current issue may have been created after the listing window;
		// still keep its own batch row out when it lacks the label.
		return batch, nil
	}
	return batch, nil
}
