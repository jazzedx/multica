package unifiedpipeline

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

// TestLegacyStatusMappingIsLocked fixes every retired status key to the new
// eight-stage column it lands on. The expectations are literals: changing a
// column key or re-pointing an old status must be a deliberate edit here.
func TestLegacyStatusMappingIsLocked(t *testing.T) {
	want := map[string]string{
		// Previous unified 22-column pipeline folded into eight stages.
		"station_1": "stage_1", "gate_1": "stage_1",
		"station_2": "stage_1", "gate_2": "stage_1",
		"station_3": "stage_1", "gate_3": "stage_1",
		"station_4": "stage_1", "gate_4": "stage_1",
		"station_5": "stage_2", "gate_5": "stage_2",
		"station_6": "stage_1", "gate_6": "stage_1",
		"station_7": "stage_3", "gate_7": "stage_3",
		"station_8": "stage_4", "gate_8": "stage_4",
		"station_9": "stage_7", "gate_9": "stage_7",
		"released":        "stage_7",
		"archive_summary": "stage_5",
		"archive_confirm": "stage_6",
		"archived":        "stage_8",

		// Retired five-stage AI development pipeline.
		"dev_baseline":      "stage_1",
		"dev_build":         "stage_3",
		"dev_gate_design":   "stage_2",
		"dev_verify":        "stage_4",
		"dev_gate_evidence": "stage_4",
		"dev_candidate":     "stage_7",
		"dev_acceptance":    "stage_7",
		"dev_release":       "stage_7",
		"dev_released":      "stage_5",
	}

	if len(legacyStatusToUnified) != len(want) {
		t.Errorf("mapping has %d keys, want %d", len(legacyStatusToUnified), len(want))
	}
	for old, target := range want {
		got, ok := legacyStatusToUnified[old]
		if !ok {
			t.Errorf("mapping is missing legacy status %q", old)
			continue
		}
		if got != target {
			t.Errorf("mapping[%q] = %q, want %q", old, got, target)
		}
	}
	for old := range legacyStatusToUnified {
		if _, ok := want[old]; !ok {
			t.Errorf("mapping has unexpected legacy status %q", old)
		}
	}
}

func TestPlanMigrationMovesOnlyLegacyIssues(t *testing.T) {
	unified := newUUID()
	legacyA, legacyB := newUUID(), newUUID()
	parent := newUUID()
	issues := []migrationIssue{
		{ID: newUUID(), Status: "station_1", ProjectID: legacyA, ParentIssueID: parent},
		{ID: newUUID(), Status: "gate_9", ProjectID: legacyA},
		{ID: newUUID(), Status: "dev_baseline", ProjectID: legacyB, ParentIssueID: parent},
		{ID: newUUID(), Status: "dev_released", ProjectID: legacyB},
		{ID: newUUID(), Status: "stage_3", ProjectID: unified}, // already migrated
		{ID: newUUID(), Status: "todo", ProjectID: legacyA},    // unrelated status
	}

	updates := planMigration(issues, unified)
	if len(updates) != 4 {
		t.Fatalf("planMigration returned %d updates, want 4", len(updates))
	}
	for i, wantID := range []pgtype.UUID{issues[0].ID, issues[1].ID, issues[2].ID, issues[3].ID} {
		if updates[i].ID != wantID {
			t.Errorf("update %d ids issue %v, want %v", i, updates[i].ID, wantID)
		}
		if updates[i].ProjectID != unified {
			t.Errorf("update %d project = %v, want the unified project", i, updates[i].ProjectID)
		}
	}
	if !updates[0].Status.Valid || updates[0].Status.String != "stage_1" {
		t.Errorf("station_1 status = %q (valid=%v), want stage_1", updates[0].Status.String, updates[0].Status.Valid)
	}
	if !updates[1].Status.Valid || updates[1].Status.String != "stage_7" {
		t.Errorf("gate_9 status = %q (valid=%v), want stage_7", updates[1].Status.String, updates[1].Status.Valid)
	}
	if !updates[2].Status.Valid || updates[2].Status.String != "stage_1" {
		t.Errorf("dev_baseline status = %q (valid=%v), want stage_1", updates[2].Status.String, updates[2].Status.Valid)
	}
	if !updates[3].Status.Valid || updates[3].Status.String != "stage_5" {
		t.Errorf("dev_released status = %q (valid=%v), want stage_5", updates[3].Status.String, updates[3].Status.Valid)
	}
}

func TestPlanStatusUpgradeRewritesOldUnifiedKeysOnly(t *testing.T) {
	updates := planStatusUpgrade([]migrationIssue{
		{ID: newUUID(), Status: "archive_summary"},
		{ID: newUUID(), Status: "stage_3"},
		{ID: newUUID(), Status: "todo"},
	})
	if len(updates) != 1 || updates[0].Status.String != "stage_5" || !updates[0].Status.Valid {
		t.Fatalf("planStatusUpgrade = %+v, want one stage_5 write", updates)
	}
}

func TestPlanMigrationIsIdempotentAfterApply(t *testing.T) {
	unified := newUUID()
	legacy := newUUID()
	issues := []migrationIssue{
		{ID: newUUID(), Status: "station_1", ProjectID: legacy},
		{ID: newUUID(), Status: "dev_build", ProjectID: legacy},
		{ID: newUUID(), Status: "dev_released", ProjectID: legacy},
	}

	updates := planMigration(issues, unified)
	for _, u := range updates {
		for i := range issues {
			if issues[i].ID != u.ID {
				continue
			}
			issues[i].ProjectID = u.ProjectID
			if u.Status.Valid {
				issues[i].Status = u.Status.String
			}
		}
	}
	if again := planMigration(issues, unified); len(again) != 0 {
		t.Errorf("second plan has %d updates, want none", len(again))
	}
}
