package openconnector

import (
	"slices"
	"testing"

	"github.com/multica-ai/multica/server/internal/connectedapps"
	sdk "github.com/multica-ai/multica/server/pkg/composio"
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

// feishu supports only OAuth in the fake runtime: it is known, but there is no
// way to connect it, so it is not offered and a stale link is refused.
func TestOAuthOnlyProviderIsKnownButNotConnectable(t *testing.T) {
	srv := newTestServer(t)
	defer srv.Close()
	c := newTestClient(t, srv.URL)
	ctx := t.Context()

	resp, err := c.ListAuthConfigs(ctx, sdk.ListAuthConfigsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var offered []string
	for _, ac := range resp.Items {
		offered = append(offered, ac.Toolkit.Slug)
	}
	if want := []string{"ones", "confluence", "jira", "dingtalk", "github"}; !slices.Equal(offered, want) {
		t.Errorf("offered = %v, want %v", offered, want)
	}
	link := func(slug string) error {
		_, err := c.CreateLink(ctx, sdk.CreateLinkRequest{AuthConfigID: authConfigID(slug), UserID: "user-1", CallbackURL: "https://multica.example/cb"})
		return err
	}
	for slug, want := range map[string]bool{"github": true, "confluence": true, "feishu": false, "unknown": false} {
		if _, err := c.CreateManagedAuthConfig(ctx, slug); (err == nil) != want {
			t.Errorf("CreateManagedAuthConfig(%s) error = %v, want success %v", slug, err, want)
		}
		if err := link(slug); (err == nil) != want {
			t.Errorf("CreateLink(%s) error = %v, want success %v", slug, err, want)
		}
	}
	if tk, err := c.GetToolkit(ctx, "feishu"); err != nil || tk.Slug != "feishu" {
		t.Errorf("GetToolkit(feishu) = %+v, %v; existing accounts must still resolve", tk, err)
	}
}
