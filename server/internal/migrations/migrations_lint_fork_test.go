package migrations

import (
	"fmt"
	"path/filepath"
	"slices"
	"sort"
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

// grandfatheredDuplicateNumbers lists the numbers two parallel branches both
// used and that were deployed before anyone noticed. Each entry names exactly
// the stems that share the number; a further file with the same number, or any
// other duplicate, still fails. Do not add entries: a new migration takes a
// timestamp of its own.
var grandfatheredDuplicateNumbers = map[int][]string{
	90949: {"90949_repository_watch", "90949_site_app_connection"},
	90950: {"90950_feedback_event_change_details", "90950_site_app_connection_owner_idx"},
	90951: {"90951_chat_share", "90951_site_app_connection_workspace_idx"},
	90953: {"90953_build_deployment_failure_reason", "90953_site_app_connection_devops_rbt"},
	90954: {"90954_build_deployment_batch_commits", "90954_site_app_connection_nexus"},
}

// duplicateMigrationNumbers describes every number from first on that more than
// one stem uses, except the grandfathered sets above.
func duplicateMigrationNumbers(stems []string, first int) []string {
	stemsByNumber := make(map[int][]string)
	for _, stem := range stems {
		prefix, _, ok := strings.Cut(stem, "_")
		if !ok {
			continue
		}
		number, err := strconv.Atoi(prefix)
		if err != nil || number < first {
			continue
		}
		stemsByNumber[number] = append(stemsByNumber[number], stem)
	}
	var problems []string
	for number, sharing := range stemsByNumber {
		sort.Strings(sharing)
		if len(sharing) < 2 || slices.Equal(sharing, grandfatheredDuplicateNumbers[number]) {
			continue
		}
		problems = append(problems, fmt.Sprintf("migrations %s share numeric prefix %d", strings.Join(sharing, ", "), number))
	}
	sort.Strings(problems)
	return problems
}

func TestDuplicateMigrationNumbersOnlyAllowsTheGrandfatheredSets(t *testing.T) {
	grandfathered := []string{"90949_repository_watch", "90949_site_app_connection", "90952_chat_share_session"}
	if got := duplicateMigrationNumbers(grandfathered, 129); len(got) != 0 {
		t.Errorf("grandfathered pair reported: %v", got)
	}
	for name, stems := range map[string][]string{
		"third file on a grandfathered number": append(slices.Clone(grandfathered), "90949_another"),
		"different pair on that number":        {"90949_repository_watch", "90949_another"},
		"any other duplicate":                  {"90955_a", "90955_b"},
		"upstream's numbers":                   {"857_a", "857_b"},
		"two timestamps":                       {"20270102030405_a", "20270102030405_b"},
	} {
		if got := duplicateMigrationNumbers(stems, 129); len(got) != 1 {
			t.Errorf("%s: problems = %v, want one", name, got)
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
	for _, file := range migrationFilesForLint(t, "*.up.sql") {
		stem, _, ok := splitMigrationFilename(filepath.Base(file))
		if !ok {
			continue
		}
		if problem := migrationNumberForm(stem); problem != "" {
			t.Errorf("%s %s", stem, problem)
		}
	}
	for stem, valid := range map[string]bool{
		"986_a": true, "1000_a": true, "90763_a": true, "20261222145151_a": true,
		"10000_a": false, "202612221451_a": false, "20261322145151_a": false, "a_b": false,
	} {
		if got := migrationNumberForm(stem) == ""; got != valid {
			t.Errorf("migrationNumberForm(%q) valid = %t, want %t", stem, got, valid)
		}
	}
}
