package unifiedpipeline

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// seedLegacyLines puts the two retired pipelines in a workspace the way their
// own seed commands would have, so the backfill sees a real old workspace.
func seedLegacyLines(f *fakeStore, workspaceID pgtype.UUID) (pgtype.UUID, pgtype.UUID) {
	stationWorkflow := db.IssueWorkflow{ID: newUUID(), WorkspaceID: workspaceID, Name: legacyStationWorkflowName}
	devWorkflow := db.IssueWorkflow{ID: newUUID(), WorkspaceID: workspaceID, Name: legacyDevWorkflowName}
	f.workflows = append(f.workflows, stationWorkflow, devWorkflow)

	stationProject, devProject := newUUID(), newUUID()
	f.projects = append(f.projects,
		db.Project{ID: stationProject, WorkspaceID: workspaceID, Title: legacyStationProjectTitle, WorkflowID: stationWorkflow.ID},
		db.Project{ID: devProject, WorkspaceID: workspaceID, Title: legacyDevProjectTitle, WorkflowID: devWorkflow.ID},
	)
	return stationProject, devProject
}

func unifiedFrom(f *fakeStore, t *testing.T) (pgtype.UUID, db.Project) {
	t.Helper()
	for _, workflow := range f.workflows {
		if !strings.EqualFold(workflow.Name, WorkflowName) {
			continue
		}
		for _, project := range f.projects {
			if project.WorkflowID == workflow.ID {
				return workflow.ID, project
			}
		}
	}
	t.Fatal("backfill did not create a unified workflow with a bound project")
	return pgtype.UUID{}, db.Project{}
}

func issueByID(t *testing.T, f *fakeStore, id pgtype.UUID) migrationIssue {
	t.Helper()
	for _, issue := range f.issues {
		if issue.ID == id {
			return issue
		}
	}
	t.Fatalf("issue %v not found", id)
	return migrationIssue{}
}

func TestMigrateWorkspaceMovesOldIssuesOntoUnifiedPipeline(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	stationProject, devProject := seedLegacyLines(f, workspaceID)
	parent := newUUID()
	stationIssue, devIssue, releasedIssue := newUUID(), newUUID(), newUUID()
	f.issues = []migrationIssue{
		{ID: stationIssue, Status: "station_3", ProjectID: stationProject, ParentIssueID: parent},
		{ID: devIssue, Status: "dev_build", ProjectID: devProject, ParentIssueID: parent},
		{ID: releasedIssue, Status: "dev_released", ProjectID: devProject},
	}

	moved, err := migrateWorkspace(context.Background(), f, target{WorkspaceID: workspaceID, OwnerID: ownerID})
	if err != nil {
		t.Fatalf("migrateWorkspace: %v", err)
	}
	if moved != 3 {
		t.Errorf("migrated %d issues, want 3", moved)
	}
	_, unifiedProject := unifiedFrom(f, t)

	gotStation := issueByID(t, f, stationIssue)
	if gotStation.ProjectID != unifiedProject.ID {
		t.Errorf("station issue project = %v, want unified project", gotStation.ProjectID)
	}
	if gotStation.Status != "station_3" {
		t.Errorf("station issue status = %q, want station_3 unchanged", gotStation.Status)
	}
	gotDev := issueByID(t, f, devIssue)
	if gotDev.ProjectID != unifiedProject.ID || gotDev.Status != "station_7" {
		t.Errorf("dev_build issue = %+v, want unified project and station_7", gotDev)
	}
	gotReleased := issueByID(t, f, releasedIssue)
	if gotReleased.ProjectID != unifiedProject.ID || gotReleased.Status != "archive_summary" {
		t.Errorf("dev_released issue = %+v, want unified project and archive_summary", gotReleased)
	}
	if gotStation.ParentIssueID != parent || gotDev.ParentIssueID != parent {
		t.Errorf("parent links were overwritten: station=%v dev=%v, want %v", gotStation.ParentIssueID, gotDev.ParentIssueID, parent)
	}
	if f.issueWrites != 3 {
		t.Errorf("issue writes = %d, want 3", f.issueWrites)
	}
}

func TestMigrateWorkspaceIsIdempotentAndKeepsRenamedStatuses(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	stationProject, devProject := seedLegacyLines(f, workspaceID)
	// A workspace that renamed a shared station keeps its own column after both
	// passes: seeding is keyed by status key, not by name.
	f.statuses = append(f.statuses, db.IssueStatus{ID: newUUID(), WorkspaceID: workspaceID, Key: "station_7", Name: "自定义开发"})
	f.issues = []migrationIssue{
		{ID: newUUID(), Status: "station_7", ProjectID: stationProject},
		{ID: newUUID(), Status: "dev_verify", ProjectID: devProject},
	}

	tg := target{WorkspaceID: workspaceID, OwnerID: ownerID}
	if _, err := migrateWorkspace(context.Background(), f, tg); err != nil {
		t.Fatalf("first migrateWorkspace: %v", err)
	}
	workflows, projects, statuses, writes := len(f.workflows), len(f.projects), len(f.statuses), f.issueWrites

	second, err := migrateWorkspace(context.Background(), f, tg)
	if err != nil {
		t.Fatalf("second migrateWorkspace: %v", err)
	}
	if second != 0 {
		t.Errorf("second pass migrated %d issues, want 0", second)
	}
	if f.issueWrites != writes {
		t.Errorf("second pass wrote %d issues, want no new writes", f.issueWrites-writes)
	}
	if len(f.workflows) != workflows || len(f.projects) != projects || len(f.statuses) != statuses {
		t.Errorf("second pass changed object counts: workflows %d->%d, projects %d->%d, statuses %d->%d",
			workflows, len(f.workflows), projects, len(f.projects), statuses, len(f.statuses))
	}
	foundRenamed := false
	for _, status := range f.statuses {
		if status.Key == "station_7" && status.Name == "自定义开发" {
			foundRenamed = true
		}
	}
	if !foundRenamed {
		t.Error("the workspace's renamed station_7 status was overwritten")
	}
}

func TestMigrateWorkspaceLeavesUnknownStatusesInPlace(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	stationProject, _ := seedLegacyLines(f, workspaceID)
	unrelated := newUUID()
	f.issues = []migrationIssue{{ID: unrelated, Status: "todo", ProjectID: stationProject}}

	if _, err := migrateWorkspace(context.Background(), f, target{WorkspaceID: workspaceID, OwnerID: ownerID}); err != nil {
		t.Fatalf("migrateWorkspace: %v", err)
	}
	if f.issueWrites != 0 {
		t.Errorf("wrote %d issues, want none for an unmapped status", f.issueWrites)
	}
	if got := issueByID(t, f, unrelated); got.ProjectID != stationProject || got.Status != "todo" {
		t.Errorf("unrelated issue was changed: %+v", got)
	}
}

func TestSeedTargetsCountsSeededAndSkippedWorkspaces(t *testing.T) {
	owner := newUUID()
	targets := []target{
		{WorkspaceID: newUUID(), OwnerID: owner},
		{WorkspaceID: newUUID()},
		{WorkspaceID: newUUID(), OwnerID: owner},
	}
	var seeded []string
	result, err := seedTargets(context.Background(), targets, func(_ context.Context, t target) error {
		seeded = append(seeded, uuidText(t.WorkspaceID))
		return nil
	})
	if err != nil {
		t.Fatalf("seedTargets: %v", err)
	}
	if result.Workspaces != 3 || result.Seeded != 2 || result.Skipped != 1 {
		t.Errorf("result = %+v, want 3 workspaces, 2 seeded, 1 skipped", result)
	}
	if len(seeded) != 2 || seeded[0] != uuidText(targets[0].WorkspaceID) || seeded[1] != uuidText(targets[2].WorkspaceID) {
		t.Errorf("seeded = %v, want the two owned workspaces in order", seeded)
	}
}

func TestSeedTargetsStopsAtTheFirstFailingWorkspaceAndNamesIt(t *testing.T) {
	failing := target{WorkspaceID: newUUID(), OwnerID: newUUID()}
	targets := []target{{WorkspaceID: newUUID(), OwnerID: newUUID()}, failing, {WorkspaceID: newUUID(), OwnerID: newUUID()}}
	calls := 0
	result, err := seedTargets(context.Background(), targets, func(_ context.Context, t target) error {
		calls++
		if t.WorkspaceID == failing.WorkspaceID {
			return errBoom
		}
		return nil
	})
	if !errors.Is(err, errBoom) {
		t.Fatalf("seedTargets error = %v, want the workspace failure", err)
	}
	if calls != 2 || result.Seeded != 1 {
		t.Errorf("calls = %d, seeded = %d, want 2 and 1", calls, result.Seeded)
	}
	if want := uuidText(failing.WorkspaceID); !strings.Contains(err.Error(), want) {
		t.Errorf("error %q does not name workspace %s", err, want)
	}
}
