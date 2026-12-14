package unifiedpipeline

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

// TestLegacyStatusMappingIsLocked fixes every retired status key to the unified
// column it lands on. The expectations are literals: changing a column key or
// re-pointing an old status must be a deliberate edit to this table.
func TestLegacyStatusMappingIsLocked(t *testing.T) {
	want := map[string]string{
		// Nine-station keys are shared with the unified workflow.
		"station_1": "station_1", "gate_1": "gate_1",
		"station_2": "station_2", "gate_2": "gate_2",
		"station_3": "station_3", "gate_3": "gate_3",
		"station_4": "station_4", "gate_4": "gate_4",
		"station_5": "station_5", "gate_5": "gate_5",
		"station_6": "station_6", "gate_6": "gate_6",
		"station_7": "station_7", "gate_7": "gate_7",
		"station_8": "station_8", "gate_8": "gate_8",
		"station_9": "station_9", "gate_9": "gate_9",
		"released": "released",

		// Five-stage detail folds into the four-block chain in flow order:
		// human gates keep their gate role, agent work keeps its stage role,
		// and the old terminal enters the new knowledge-capture block.
		"dev_baseline":      "gate_6",
		"dev_build":         "station_7",
		"dev_gate_design":   "gate_7",
		"dev_verify":        "station_8",
		"dev_gate_evidence": "gate_8",
		"dev_candidate":     "station_9",
		"dev_acceptance":    "gate_9",
		"dev_release":       "released",
		"dev_released":      "archive_summary",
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
		{ID: newUUID(), Status: "station_7", ProjectID: unified}, // already migrated
		{ID: newUUID(), Status: "todo", ProjectID: legacyA},      // unrelated status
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
	// Shared nine-station keys need no status write; five-stage keys do.
	if updates[0].Status.Valid {
		t.Errorf("station_1 status should stay untouched, got %q", updates[0].Status.String)
	}
	if updates[1].Status.Valid {
		t.Errorf("gate_9 status should stay untouched, got %q", updates[1].Status.String)
	}
	if !updates[2].Status.Valid || updates[2].Status.String != "gate_6" {
		t.Errorf("dev_baseline status = %q (valid=%v), want gate_6", updates[2].Status.String, updates[2].Status.Valid)
	}
	if !updates[3].Status.Valid || updates[3].Status.String != "archive_summary" {
		t.Errorf("dev_released status = %q (valid=%v), want archive_summary", updates[3].Status.String, updates[3].Status.Valid)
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
