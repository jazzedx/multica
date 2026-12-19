package unifiedpipeline

import "testing"

// TestLegacyStatusMappingIsLocked fixes every previous-unified status key to
// the new eight-stage column it lands on. The expectations are literals:
// changing a column key or re-pointing an old status must be a deliberate edit
// here.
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
		{ID: newUUID(), Status: "todo"},
	})
	if len(updates) != 1 || updates[0].Status.String != "stage_5" || !updates[0].Status.Valid {
		t.Fatalf("planStatusUpgrade = %+v, want one stage_5 write", updates)
	}
}
