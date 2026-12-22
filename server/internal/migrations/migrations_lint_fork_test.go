package migrations

import (
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// grandfatheredDuplicateNumbers lists the numbers two parallel branches both
// used and that were merged and deployed before anyone noticed. They cannot be
// renamed: schema_migrations stores the file stem, so a renamed file counts as
// a new migration and runs again on every database that already applied it.
// Each entry names exactly the stems that share the number; a further file with
// the same number, or any other duplicate, still fails. Do not add entries:
// renumber the new migration before it is pushed instead.
var grandfatheredDuplicateNumbers = map[int][]string{
	949: {"949_repository_watch", "949_site_app_connection"},
	950: {"950_feedback_event_change_details", "950_site_app_connection_owner_idx"},
	951: {"951_chat_share", "951_site_app_connection_workspace_idx"},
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
	grandfathered := []string{"949_repository_watch", "949_site_app_connection", "952_chat_share_session"}
	if got := duplicateMigrationNumbers(grandfathered, 129); len(got) != 0 {
		t.Errorf("grandfathered pair reported: %v", got)
	}
	for name, stems := range map[string][]string{
		"third file on a grandfathered number": append(slices.Clone(grandfathered), "949_another"),
		"different pair on that number":        {"949_repository_watch", "949_another"},
		"any other duplicate":                  {"955_a", "955_b"},
	} {
		if got := duplicateMigrationNumbers(stems, 129); len(got) != 1 {
			t.Errorf("%s: problems = %v, want one", name, got)
		}
	}
}
