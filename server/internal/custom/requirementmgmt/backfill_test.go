package requirementmgmt

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestSeedTargetsCountsSeededAndSkippedWorkspaces(t *testing.T) {
	owner := newUUID()
	targets := []target{
		{WorkspaceID: newUUID(), OwnerID: owner},
		{WorkspaceID: newUUID()}, // no owner member: nothing to attribute the seed to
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

	if result.Workspaces != 3 {
		t.Errorf("workspaces = %d, want 3", result.Workspaces)
	}
	if result.Seeded != 2 {
		t.Errorf("seeded = %d, want 2", result.Seeded)
	}
	if result.Skipped != 1 {
		t.Errorf("skipped = %d, want 1", result.Skipped)
	}
	if len(seeded) != 2 {
		t.Fatalf("seed called %d times, want 2", len(seeded))
	}
	if seeded[0] != uuidText(targets[0].WorkspaceID) || seeded[1] != uuidText(targets[2].WorkspaceID) {
		t.Errorf("seeded %v, want the two owned workspaces in order", seeded)
	}
}

func TestSeedTargetsStopsAtTheFirstFailingWorkspace(t *testing.T) {
	targets := []target{
		{WorkspaceID: newUUID(), OwnerID: newUUID()},
		{WorkspaceID: newUUID(), OwnerID: newUUID()},
		{WorkspaceID: newUUID(), OwnerID: newUUID()},
	}
	calls := 0

	result, err := seedTargets(context.Background(), targets, func(_ context.Context, _ target) error {
		calls++
		if calls == 2 {
			return errBoom
		}
		return nil
	})
	if !errors.Is(err, errBoom) {
		t.Fatalf("seedTargets error = %v, want the seeding failure", err)
	}
	if calls != 2 {
		t.Errorf("seed called %d times, want it to stop after the failure", calls)
	}
	if result.Seeded != 1 {
		t.Errorf("seeded = %d, want the one workspace that succeeded", result.Seeded)
	}
}

func TestSeedTargetsReportsTheWorkspaceThatFailed(t *testing.T) {
	failing := target{WorkspaceID: newUUID(), OwnerID: newUUID()}

	_, err := seedTargets(context.Background(), []target{failing}, func(_ context.Context, _ target) error {
		return errBoom
	})
	if !errors.Is(err, errBoom) {
		t.Fatalf("seedTargets error = %v, want it to wrap the seeding failure", err)
	}
	if want := uuidText(failing.WorkspaceID); !strings.Contains(err.Error(), want) {
		t.Errorf("seedTargets error = %q, want it to name workspace %s", err, want)
	}
}
