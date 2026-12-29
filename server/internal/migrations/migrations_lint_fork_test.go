package migrations

import (
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The fork's migrations apply after all of upstream's, in two blocks. Those
// deployed before the split carry 90 in front of the number they shipped with;
// that block is closed. Every later one is numbered by the UTC time it was
// created, YYYYMMDDHHMMSS.
const (
	firstForkBlockNumber = 90000
	lastForkBlockNumber  = 99999
	forkTimestampLayout  = "20060102150405"
)

// lastMergedUpstreamNumber is the highest migration number of the upstream
// version this fork has merged, v0.18.0. Numbers of three and four digits are
// upstream's, so a higher one is either a fork migration that took the next
// number or part of an upstream merge that has yet to raise this constant.
const lastMergedUpstreamNumber = 1062

// shippedPairs lists the numbers two parallel branches both used and that were
// deployed before anyone noticed. Each entry allows exactly these two stems to
// share a number; a further file with the same number still fails. Do not add
// entries: a new migration takes a timestamp of its own.
var shippedPairs = [][2]string{
	// Both sets were already present before the v0.18.0 merge.
	{"783_project_folder_parent", "783_task_phase_timing"},
	{"784_project_folder_parent_name_idx", "784_task_phase_timing_workspace_idx"},
	{"785_project_folder_drop_workspace_name_idx", "785_task_phase_usage_workspace_idx"},
	{"786_issue_notify_cursor", "786_task_phase_timing_issue_idx"},
	{"787_issue_notify_cursor_pending_idx", "787_task_phase_usage_issue_idx"},
	{"788_issue_notify_cursor_workspace_idx", "788_wakeup_comment_marker_filter"},
	{"90949_repository_watch", "90949_site_app_connection"},
	{"90950_feedback_event_change_details", "90950_site_app_connection_owner_idx"},
	{"90951_chat_share", "90951_site_app_connection_workspace_idx"},
	{"90953_build_deployment_failure_reason", "90953_site_app_connection_devops_rbt"},
	{"90954_build_deployment_batch_commits", "90954_site_app_connection_nexus"},
}

// sharedNumberShipped reports whether TestMigrationNumericPrefixesAreUnique
// lets these two stems share their number.
func sharedNumberShipped(a, b string) bool {
	return slices.Contains(shippedPairs, [2]string{a, b}) || slices.Contains(shippedPairs, [2]string{b, a})
}

func TestOnlyTheShippedPairsMayShareANumber(t *testing.T) {
	present := make(map[string]bool)
	for _, file := range migrationFilesForLint(t, "*.up.sql") {
		if stem, _, ok := splitMigrationFilename(filepath.Base(file)); ok {
			present[stem] = true
		}
	}
	for _, pair := range shippedPairs {
		if !present[pair[0]] || !present[pair[1]] {
			t.Errorf("%v: both files must exist, or the exception hides a later duplicate", pair)
		}
		if !sharedNumberShipped(pair[0], pair[1]) || !sharedNumberShipped(pair[1], pair[0]) {
			t.Errorf("%v is not allowed to share its number", pair)
		}
	}
	for _, pair := range [][2]string{
		{"90949_repository_watch", "90949_another"},
		{"90955_a", "90955_b"},
		{"857_a", "857_b"},
		{"20270102030405_a", "20270102030405_b"},
	} {
		if sharedNumberShipped(pair[0], pair[1]) {
			t.Errorf("%v may share a number", pair)
		}
	}
}

// migrationNumberForm describes what is wrong with the number of a migration,
// or returns "". sqlc.yaml lists the files by digit count, so a file of any
// other width would be applied to databases but be invisible to sqlc.
func migrationNumberForm(stem string) string {
	prefix, _, _ := strings.Cut(stem, "_")
	number, err := strconv.Atoi(prefix)
	if err != nil {
		return "has no numeric prefix"
	}
	switch len(prefix) {
	case 3, 4:
		if number > lastMergedUpstreamNumber {
			return fmt.Sprintf("is numbered above %d, the last migration of the merged upstream version. "+
				"If it is the fork's, create it with `node scripts/vertex/new-migration.mjs <snake_case_name>` instead; "+
				"if an upstream merge brought it, raise lastMergedUpstreamNumber in migrations_lint_fork_test.go to upstream's highest number",
				lastMergedUpstreamNumber)
		}
		return ""
	case 5:
		if number < firstForkBlockNumber || number > lastForkBlockNumber {
			return "has five digits outside the fork's closed 90000 block"
		}
		return ""
	case len(forkTimestampLayout):
		if _, err := time.Parse(forkTimestampLayout, prefix); err != nil {
			return "has a 14-digit prefix that is not a YYYYMMDDHHMMSS time"
		}
		return ""
	}
	return fmt.Sprintf("has a %d-digit number; use a UTC timestamp, YYYYMMDDHHMMSS", len(prefix))
}

func TestMigrationNumbersHaveAKnownForm(t *testing.T) {
	highestUpstream := 0
	for _, file := range migrationFilesForLint(t, "*.up.sql") {
		stem, _, ok := splitMigrationFilename(filepath.Base(file))
		if !ok {
			continue
		}
		if problem := migrationNumberForm(stem); problem != "" {
			t.Errorf("%s %s", stem, problem)
		}
		if prefix, _, _ := strings.Cut(stem, "_"); len(prefix) <= 4 {
			if number, err := strconv.Atoi(prefix); err == nil {
				highestUpstream = max(highestUpstream, number)
			}
		}
	}
	// A constant set too high would let the fork's next numbers through again.
	if highestUpstream < lastMergedUpstreamNumber {
		t.Errorf("lastMergedUpstreamNumber is %d, but the highest upstream migration here is %d", lastMergedUpstreamNumber, highestUpstream)
	}
	for stem, valid := range map[string]bool{
		"001_a": true, fmt.Sprintf("%d_a", lastMergedUpstreamNumber): true, "90763_a": true, "20261222145151_a": true,
		fmt.Sprintf("%d_a", lastMergedUpstreamNumber+1): false, "9999_a": false,
		"10000_a": false, "202612221451_a": false, "20261322145151_a": false, "a_b": false,
	} {
		if got := migrationNumberForm(stem) == ""; got != valid {
			t.Errorf("migrationNumberForm(%q) valid = %t, want %t", stem, got, valid)
		}
	}
}
