package unifiedpipeline

import "testing"

// TestLegacyStatusMappingIsLocked fixes every previous-unified status key to
// the new eight-stage column it lands on. The expectations are literals:
// changing a column key or re-pointing an old status must be a deliberate edit
// here.
func TestLegacyStatusMappingIsLocked(t *testing.T) {
	want := map[string]string{
		// Previous unified 22-column pipeline folded into the proposal columns.
		"station_1": "backlog", "gate_1": "backlog",
		"station_2": "backlog", "gate_2": "backlog",
		"station_3": "design_spec", "gate_3": "design_spec",
		"station_4": "design_spec", "gate_4": "design_spec",
		"station_5": "design_spec", "gate_5": "design_spec",
		"station_6": "backlog", "gate_6": "backlog",
		"station_7": "in_progress", "gate_7": "code_review",
		"station_8": "code_review", "gate_8": "biz_audit",
		"station_9": "ready_to_release", "gate_9": "ready_to_release",
		"released":        "released",
		"archive_summary": "released",
		"archive_confirm": "released",
		"archived":        "released",
		// Previous eight-stage unified keys.
		"stage_1": "backlog",
		"stage_2": "design_spec",
		"stage_3": "in_progress",
		"stage_4": "code_review",
		"stage_5": "code_review",
		"stage_6": "biz_audit",
		"stage_7": "ready_to_release",
		"stage_8": "released",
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

func TestPlanStatusUpgradeRewritesOldUnifiedKeysOnly(t *testing.T) {
	updates := planStatusUpgrade([]migrationIssue{
		{ID: newUUID(), Status: "archive_summary"},
		{ID: newUUID(), Status: "stage_3"},
		{ID: newUUID(), Status: "released"},
		{ID: newUUID(), Status: "todo"},
	})
	if len(updates) != 2 {
		t.Fatalf("planStatusUpgrade = %+v, want two writes", updates)
	}
	if updates[0].Status.String != "released" || !updates[0].Status.Valid {
		t.Fatalf("first write = %+v, want released", updates[0])
	}
	if updates[1].Status.String != "in_progress" || !updates[1].Status.Valid {
		t.Fatalf("second write = %+v, want in_progress", updates[1])
	}
}
