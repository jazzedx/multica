package unifiedpipeline

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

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

func TestMigrateWorkspaceReKeysPreviousUnifiedColumns(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), f, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	_, unifiedProject := unifiedFrom(f, t)

	parent := newUUID()
	oldIssue, releasedIssue, currentIssue := newUUID(), newUUID(), newUUID()
	f.issues = []migrationIssue{
		{ID: oldIssue, Status: "station_3", ProjectID: unifiedProject.ID, ParentIssueID: parent},
		{ID: releasedIssue, Status: "archived", ProjectID: unifiedProject.ID},
		{ID: currentIssue, Status: "released", ProjectID: unifiedProject.ID, ParentIssueID: parent},
	}

	if err := migrateWorkspace(context.Background(), f, target{WorkspaceID: workspaceID, OwnerID: ownerID}); err != nil {
		t.Fatalf("migrateWorkspace: %v", err)
	}
	if f.issueWrites != 2 {
		t.Errorf("issue writes = %d, want 2", f.issueWrites)
	}

	gotOld := issueByID(t, f, oldIssue)
	if gotOld.Status != "design_spec" {
		t.Errorf("station_3 issue status = %q, want design_spec", gotOld.Status)
	}
	if gotOld.ParentIssueID != parent {
		t.Errorf("parent link was overwritten: %v, want %v", gotOld.ParentIssueID, parent)
	}
	gotReleased := issueByID(t, f, releasedIssue)
	if gotReleased.Status != "released" {
		t.Errorf("archived issue status = %q, want released", gotReleased.Status)
	}
	gotCurrent := issueByID(t, f, currentIssue)
	if gotCurrent.Status != "released" {
		t.Errorf("current issue status = %q, want released", gotCurrent.Status)
	}
}

func TestMigrateWorkspaceIsIdempotentAndKeepsRenamedStatuses(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	// A workspace that renamed one of the proposal statuses keeps its own
	// column after both passes: seeding is keyed by status key, not by name.
	f.statuses = append(f.statuses, db.IssueStatus{ID: newUUID(), WorkspaceID: workspaceID, Key: "in_progress", Name: "自定义开发"})
	if err := Ensure(context.Background(), f, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	_, unifiedProject := unifiedFrom(f, t)
	f.issues = []migrationIssue{
		{ID: newUUID(), Status: "station_7", ProjectID: unifiedProject.ID},
		{ID: newUUID(), Status: "in_progress", ProjectID: unifiedProject.ID},
	}

	tg := target{WorkspaceID: workspaceID, OwnerID: ownerID}
	if err := migrateWorkspace(context.Background(), f, tg); err != nil {
		t.Fatalf("first migrateWorkspace: %v", err)
	}
	workflows, projects, statuses, writes := len(f.workflows), len(f.projects), len(f.statuses), f.issueWrites

	if err := migrateWorkspace(context.Background(), f, tg); err != nil {
		t.Fatalf("second migrateWorkspace: %v", err)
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
		if status.Key == "in_progress" && status.Name == "自定义开发" {
			foundRenamed = true
		}
	}
	if !foundRenamed {
		t.Error("the workspace's renamed in_progress status was overwritten")
	}
}

func TestMigrateWorkspaceLeavesUnknownStatusesInPlace(t *testing.T) {
	f := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), f, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	_, unifiedProject := unifiedFrom(f, t)
	unrelated := newUUID()
	f.issues = []migrationIssue{{ID: unrelated, Status: "todo", ProjectID: unifiedProject.ID}}

	if err := migrateWorkspace(context.Background(), f, target{WorkspaceID: workspaceID, OwnerID: ownerID}); err != nil {
		t.Fatalf("migrateWorkspace: %v", err)
	}
	if f.issueWrites != 0 {
		t.Errorf("wrote %d issues, want none for an unmapped status", f.issueWrites)
	}
	if got := issueByID(t, f, unrelated); got.ProjectID != unifiedProject.ID || got.Status != "todo" {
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
