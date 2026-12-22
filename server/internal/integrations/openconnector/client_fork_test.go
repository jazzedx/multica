package openconnector

import (
	"slices"
	"testing"

	"github.com/multica-ai/multica/server/internal/connectedapps"
)

// An action whose name carries no known verb is readable at read level only
// when OpenConnector reports exactly "read".
func TestActionOperationTypeReachesTheClassifier(t *testing.T) {
	m := toolkitMapping{Slug: "jira", Service: "jira", Name: "Jira"}
	for _, tc := range []struct {
		operation string
		tags      []string
		class     string
		policy    string
	}{
		{"read", []string{"readOnlyHint"}, connectedapps.ClassRead, connectedapps.PolicyAllow},
		{"write", []string{}, connectedapps.ClassSend, connectedapps.PolicyBlock},
		{"READ", []string{}, connectedapps.ClassSend, connectedapps.PolicyBlock},
		{"read_write", []string{}, connectedapps.ClassSend, connectedapps.PolicyBlock},
		{"", []string{}, connectedapps.ClassSend, connectedapps.PolicyBlock},
	} {
		tool := actionInfoToTool(m, actionInfo{Name: "issue_transitions", OperationType: tc.operation})
		if !slices.Equal(tool.Tags, tc.tags) {
			t.Errorf("%q tags = %v, want %v", tc.operation, tool.Tags, tc.tags)
		}
		class := connectedapps.Classify("jira", tool.Slug, tool.Tags)
		if class != tc.class || connectedapps.Decide("jira", connectedapps.LevelRead, class, "") != tc.policy {
			t.Errorf("%q class = %q, want %q and %s at read level", tc.operation, class, tc.class, tc.policy)
		}
	}
}
