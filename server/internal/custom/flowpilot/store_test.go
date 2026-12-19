package flowpilot

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func mustUUID(t *testing.T, raw string) pgtype.UUID {
	t.Helper()
	id, err := util.ParseUUID(raw)
	if err != nil {
		t.Fatalf("parse uuid %q: %v", raw, err)
	}
	return id
}

func textUUID(t *testing.T, id pgtype.UUID) string {
	return util.UUIDToString(id)
}

type fakeStore struct {
	issue           db.Issue
	workflows       []db.IssueWorkflow
	project         db.Project
	issueLabels     []db.IssueLabel
	workspaceLabels []db.ListLabelsRow
	labelRows       []db.ListLabelsForIssuesRow
	activities      []db.ActivityLog
	comments        []db.Comment
	issues          []db.ListIssuesRow
	agents          []db.Agent
	rules           []db.ListIssueWakeupsRow
	nextRevision    int64
}

var _ Store = (*fakeStore)(nil)

func (f *fakeStore) GetIssueInWorkspace(context.Context, db.GetIssueInWorkspaceParams) (db.Issue, error) {
	if !f.issue.ID.Valid {
		return db.Issue{}, errNoRows
	}
	return f.issue, nil
}

func (f *fakeStore) GetProjectInWorkspace(context.Context, db.GetProjectInWorkspaceParams) (db.Project, error) {
	return f.project, nil
}

func (f *fakeStore) ListLabelsByIssue(context.Context, db.ListLabelsByIssueParams) ([]db.IssueLabel, error) {
	return f.issueLabels, nil
}

func (f *fakeStore) ListLabels(context.Context, db.ListLabelsParams) ([]db.ListLabelsRow, error) {
	return f.workspaceLabels, nil
}

func (f *fakeStore) ListLabelsForIssues(context.Context, db.ListLabelsForIssuesParams) ([]db.ListLabelsForIssuesRow, error) {
	return f.labelRows, nil
}

func (f *fakeStore) ListIssueWorkflows(context.Context, pgtype.UUID) ([]db.IssueWorkflow, error) {
	return f.workflows, nil
}

func (f *fakeStore) ListAllAgents(context.Context, pgtype.UUID) ([]db.Agent, error) {
	return f.agents, nil
}

func (f *fakeStore) ListActivitiesForIssue(context.Context, db.ListActivitiesForIssueParams) ([]db.ActivityLog, error) {
	return f.activities, nil
}

func (f *fakeStore) ListCommentsForIssue(context.Context, db.ListCommentsForIssueParams) ([]db.Comment, error) {
	return f.comments, nil
}

func (f *fakeStore) ListIssueWakeups(context.Context, db.ListIssueWakeupsParams) ([]db.ListIssueWakeupsRow, error) {
	return f.rules, nil
}

func (f *fakeStore) ListIssues(context.Context, db.ListIssuesParams) ([]db.ListIssuesRow, error) {
	return f.issues, nil
}

func (f *fakeStore) AttachLabelToIssue(_ context.Context, arg db.AttachLabelToIssueParams) (db.AttachLabelToIssueRow, error) {
	for _, label := range f.issueLabels {
		if label.ID == arg.LabelID {
			return db.AttachLabelToIssueRow{Changed: false, IssueRevision: f.nextRevision}, nil
		}
	}
	for _, label := range f.workspaceLabels {
		if label.ID == arg.LabelID {
			f.issueLabels = append(f.issueLabels, db.IssueLabel{ID: label.ID, Name: label.Name})
			f.nextRevision++
			return db.AttachLabelToIssueRow{Changed: true, IssueRevision: f.nextRevision}, nil
		}
	}
	return db.AttachLabelToIssueRow{}, errLabelNotFound
}

// fake errors are compared by errors.Is through wrap messages; simple sentinel
// values keep the fake store close to the pgx behaviour the store depends on.
var (
	errNoRows        = wrapErr("no rows in result set")
	errLabelNotFound = wrapErr("label not found")
)

type wrapErr string

func (e wrapErr) Error() string { return string(e) }

func v11Workflow(t *testing.T) db.IssueWorkflow {
	t.Helper()
	steps := []map[string]string{
		{"status_key": StatusBacklog},
		{"status_key": StatusDesignSpec},
		{"status_key": StatusReady},
		{"status_key": StatusInProgress},
		{"status_key": StatusCodeReview},
		{"status_key": StatusBizAudit},
		{"status_key": StatusReadyToRelease},
		{"status_key": StatusReleased},
	}
	raw, err := json.Marshal(steps)
	if err != nil {
		t.Fatal(err)
	}
	return db.IssueWorkflow{
		ID:        mustUUID(t, "00000000-0000-0000-0000-0000000000a1"),
		Steps:     raw,
		IsDefault: true,
	}
}

func newFixture(t *testing.T) (*fakeStore, pgtype.UUID, pgtype.UUID) {
	t.Helper()
	workspaceID := mustUUID(t, "00000000-0000-0000-0000-000000000001")
	issueID := mustUUID(t, "00000000-0000-0000-0000-000000000002")
	workflow := v11Workflow(t)
	projectID := mustUUID(t, "00000000-0000-0000-0000-000000000003")
	needsUI := db.ListLabelsRow{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000b1"), Name: LabelNeedsUI}
	biz := db.ListLabelsRow{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000b2"), Name: LabelBizApproved}
	milestone := db.ListLabelsRow{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000b3"), Name: "milestone:sprint-1"}
	human := db.ListLabelsRow{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000b4"), Name: LabelNeedHumanHelp}

	store := &fakeStore{
		issue: db.Issue{
			ID:          issueID,
			WorkspaceID: workspaceID,
			ProjectID:   projectID,
			Number:      7,
			Title:       "压力阈值告警",
			Status:      StatusBizAudit,
		},
		workflows: []db.IssueWorkflow{workflow},
		project:   db.Project{ID: projectID, WorkflowID: workflow.ID},
		issueLabels: []db.IssueLabel{
			{ID: milestone.ID, Name: milestone.Name},
		},
		workspaceLabels: []db.ListLabelsRow{needsUI, biz, milestone, human},
		agents: []db.Agent{
			{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000c1"), Name: "QA"},
			{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000c2"), Name: "UED"},
			{ID: mustUUID(t, "00000000-0000-0000-0000-0000000000c3"), Name: "Integrator"},
		},
		issues: []db.ListIssuesRow{
			{ID: issueID, Number: 7, Title: "压力阈值告警", Status: StatusReadyToRelease},
			{ID: mustUUID(t, "00000000-0000-0000-0000-000000000004"), Number: 8, Title: "第二条", Status: StatusInProgress},
		},
		labelRows: []db.ListLabelsForIssuesRow{
			{IssueID: issueID, ID: milestone.ID, Name: milestone.Name},
			{IssueID: mustUUID(t, "00000000-0000-0000-0000-000000000004"), ID: milestone.ID, Name: milestone.Name},
		},
		comments: []db.Comment{{
			ID: mustUUID(t, "00000000-0000-0000-0000-0000000000d1"),
			Content: "### 📦 业务验收包 (Ready for Biz Audit)\n" +
				"- **关联需求**: `REQ-007`\n" +
				"- **测试分支**: `feat/issue-7`\n" +
				"- **预览地址**: https://preview.example.com\n" +
				"- **变更摘要**: 阈值校验\n" +
				"- **验证证据**:\n" +
				"  - [x] 单测通过\n",
		}},
	}
	statusChanged := func(from, to string) db.ActivityLog {
		details, _ := json.Marshal(map[string]string{"from": from, "to": to})
		return db.ActivityLog{Action: "status_changed", Details: details}
	}
	store.activities = []db.ActivityLog{
		statusChanged(StatusInProgress, StatusCodeReview),
		statusChanged(StatusCodeReview, StatusInProgress),
		statusChanged(StatusInProgress, StatusCodeReview),
		statusChanged(StatusCodeReview, StatusInProgress),
	}
	return store, workspaceID, issueID
}

func TestLoadStateSnapshotAndSyncWakeups(t *testing.T) {
	store, workspaceID, issueID := newFixture(t)
	snapshot, plan, err := BuildIssueSnapshot(context.Background(), store, workspaceID, issueID)
	if err != nil {
		t.Fatalf("BuildIssueSnapshot: %v", err)
	}
	if !snapshot.Active || snapshot.Status != StatusBizAudit {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	if snapshot.Breaker.Tripped || snapshot.Breaker.Returns != 2 {
		t.Fatalf("breaker = %+v", snapshot.Breaker)
	}
	if snapshot.AcceptancePack == nil || !snapshot.AcceptancePack.Complete {
		t.Fatalf("pack = %+v", snapshot.AcceptancePack)
	}
	if snapshot.Batch == nil || snapshot.Batch.State != "waiting" || snapshot.Batch.Total != 2 || len(snapshot.Batch.Waiting) != 1 {
		t.Fatalf("batch = %+v", snapshot.Batch)
	}
	if len(plan.Create) != 3 {
		t.Fatalf("plan = %+v", plan)
	}
	firstStates := map[string]string{}
	for _, state := range snapshot.Wakeups {
		firstStates[state.Key] = state.Status
	}
	if firstStates[WakeupKeyQA] != "missing" || firstStates[WakeupKeyUED] != "missing" || firstStates[WakeupKeyIntegrator] != "missing" {
		t.Fatalf("wakeup states = %+v", firstStates)
	}

	// Sync creates the three missing rules through the bridge and a second sync
	// sees them active without creating again.
	requests := []WakeupRequest{}
	outcome, err := SyncIssue(context.Background(), store, workspaceID, issueID, func(req WakeupRequest) error {
		requests = append(requests, req)
		agentID := mustUUID(t, req.AgentID)
		store.rules = append(store.rules, db.ListIssueWakeupsRow{
			AgentID:   agentID,
			Mode:      "continuous",
			Enabled:   true,
			Condition: req.Condition,
		})
		return nil
	})
	if err != nil {
		t.Fatalf("SyncIssue: %v", err)
	}
	if len(requests) != 3 || len(outcome.Created) != 3 || len(outcome.Errors) != 0 {
		t.Fatalf("sync outcome = %+v requests = %+v", outcome, requests)
	}
	if outcome.AttachedLabel {
		t.Fatalf("breaker is not tripped yet, attached label = %v", outcome.AttachedLabel)
	}
	for _, state := range outcome.Snapshot.Wakeups {
		if state.Status != "active" {
			t.Fatalf("state after sync = %+v", state)
		}
	}
	again, err := SyncIssue(context.Background(), store, workspaceID, issueID, func(WakeupRequest) error {
		t.Fatal("second sync must not create rules")
		return nil
	})
	if err != nil {
		t.Fatalf("second SyncIssue: %v", err)
	}
	if len(again.Created) != 0 {
		t.Fatalf("second sync created = %+v", again.Created)
	}
}

func TestSyncIssueTripsBreakerAndAttachesLabel(t *testing.T) {
	store, workspaceID, issueID := newFixture(t)
	details, _ := json.Marshal(map[string]string{"from": StatusCodeReview, "to": StatusInProgress})
	store.activities = append(store.activities, db.ActivityLog{Action: "status_changed", Details: details})

	outcome, err := SyncIssue(context.Background(), store, workspaceID, issueID, nil)
	if err != nil {
		t.Fatalf("SyncIssue: %v", err)
	}
	if !outcome.AttachedLabel || !outcome.Snapshot.Breaker.Tripped || !outcome.Snapshot.Labels.NeedHumanHelp {
		t.Fatalf("breaker sync outcome = %+v", outcome)
	}
	if len(store.issueLabels) != 2 || store.issueLabels[1].Name != LabelNeedHumanHelp {
		t.Fatalf("issue labels = %+v", store.issueLabels)
	}
	// Label changes reach the response label flags on the next read.
	snapshot, _, err := BuildIssueSnapshot(context.Background(), store, workspaceID, issueID)
	if err != nil {
		t.Fatalf("BuildIssueSnapshot: %v", err)
	}
	if !snapshot.Labels.NeedHumanHelp {
		t.Fatalf("snapshot labels = %+v", snapshot.Labels)
	}
	// Sync again does not attach a second time.
	second, err := SyncIssue(context.Background(), store, workspaceID, issueID, nil)
	if err != nil {
		t.Fatalf("second SyncIssue: %v", err)
	}
	if second.AttachedLabel {
		t.Fatalf("second sync attached again: %+v", second)
	}
}

func TestHandleStatusChangeCountsReturnOnce(t *testing.T) {
	store, workspaceID, issueID := newFixture(t)
	// The activity listener records the current return before this handler runs.
	details, _ := json.Marshal(map[string]string{"from": StatusCodeReview, "to": StatusInProgress})
	store.activities = append(store.activities, db.ActivityLog{Action: "status_changed", Details: details})

	result, err := HandleStatusChange(context.Background(), store, workspaceID, issueID, StatusCodeReview, StatusInProgress)
	if err != nil {
		t.Fatalf("HandleStatusChange: %v", err)
	}
	if !result.Active || result.Outcome.Returns != 3 || !result.Outcome.TrippedNow || !result.AttachedLabel {
		t.Fatalf("result = %+v", result)
	}
	if result.IssueRevision != 1 {
		t.Fatalf("revision = %d", result.IssueRevision)
	}
	// Replaying the same transition after the label attached must not re-attach.
	replay, err := HandleStatusChange(context.Background(), store, workspaceID, issueID, StatusCodeReview, StatusInProgress)
	if err != nil {
		t.Fatalf("replay HandleStatusChange: %v", err)
	}
	if replay.AttachedLabel {
		t.Fatalf("replay attached again: %+v", replay)
	}
}

func TestHandleStatusChangeIgnoresNonV11Workflow(t *testing.T) {
	store, workspaceID, issueID := newFixture(t)
	store.workflows = []db.IssueWorkflow{{
		ID:        mustUUID(t, "00000000-0000-0000-0000-0000000000a2"),
		Steps:     []byte(`[{"status_key":"todo"},{"status_key":"done"}]`),
		IsDefault: true,
	}}
	store.project.WorkflowID = pgtype.UUID{}
	result, err := HandleStatusChange(context.Background(), store, workspaceID, issueID, StatusCodeReview, StatusInProgress)
	if err != nil {
		t.Fatalf("HandleStatusChange: %v", err)
	}
	if result.Active || result.AttachedLabel {
		t.Fatalf("legacy workflow result = %+v", result)
	}
}

func TestHandleStatusChangeMissingLabelIsNoop(t *testing.T) {
	store, workspaceID, issueID := newFixture(t)
	store.workspaceLabels = store.workspaceLabels[:3] // no need-human-help label defined
	details, _ := json.Marshal(map[string]string{"from": StatusCodeReview, "to": StatusInProgress})
	store.activities = append(store.activities, db.ActivityLog{Action: "status_changed", Details: details})
	result, err := HandleStatusChange(context.Background(), store, workspaceID, issueID, StatusCodeReview, StatusInProgress)
	if err != nil {
		t.Fatalf("HandleStatusChange: %v", err)
	}
	if !result.Outcome.TrippedNow || result.AttachedLabel {
		t.Fatalf("result = %+v", result)
	}
}

func TestTextUUIDRoundTrip(t *testing.T) {
	id := mustUUID(t, uuid.NewString())
	if textUUID(t, id) == "" {
		t.Fatal("empty uuid text")
	}
}
