package handler

import (
	"net/http"
	"strconv"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// Owners resolve for any task named by identifier, not just the ones in a
// recent snapshot: requester first, then a member creator, then the nearest
// visible ancestor. Tasks the caller cannot see stay out of the answer.
func TestResolveIssueOwners(t *testing.T) {
	var prefix string
	dbfx.QueryRow(t, `SELECT issue_prefix FROM workspace WHERE id = $1`, testWorkspaceID).Scan(&prefix)
	runtime := dbfx.Runtime(t, "Owner lookup")
	agent := dbfx.Agent(t, "Owner lookup", runtime)
	asker := newDeliveryMember(t, "member")
	identifier := func(id string) string {
		var number int
		dbfx.QueryRow(t, `SELECT number FROM issue WHERE id = $1`, id).Scan(&number)
		return prefix + "-" + strconv.Itoa(number)
	}

	asked := dbfx.Issue(t, "Asked for", testutil.Cols{"status": "done", "requester_user_id": asker})
	child := dbfx.Issue(t, "Filed by an agent", testutil.Cols{"status": "done", "creator_type": "agent",
		"creator_id": agent, "parent_issue_id": asked})
	created := dbfx.Issue(t, "Created by a member", testutil.Cols{"status": "done"})
	orphan := dbfx.Issue(t, "Nobody asked", testutil.Cols{"creator_type": "agent", "creator_id": agent})
	secret := newDeliveryProject(t, "Owner secret", nil, "private")
	hidden := dbfx.Issue(t, "Secret", testutil.Cols{"project_id": secret, "requester_user_id": asker})

	ids := []string{identifier(asked), identifier(child), identifier(created), identifier(orphan),
		identifier(hidden), "OTHER-1", prefix + "-999999999", identifier(asked)}
	resolve := func(user string) map[string]IssueOwnerResponse {
		req := newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/issue-owners",
			map[string]any{"identifiers": ids})
		var resp struct {
			Owners []IssueOwnerResponse `json:"owners"`
		}
		testutil.Call(t, testHandler.ResolveIssueOwners, asUser(withURLParam(req, "id", testWorkspaceID), user)).
			Want(http.StatusOK).JSON(&resp)
		out := map[string]IssueOwnerResponse{}
		for _, owner := range resp.Owners {
			out[owner.IssueID] = owner
		}
		if len(out) != len(resp.Owners) {
			t.Fatalf("duplicate owners: %+v", resp.Owners)
		}
		return out
	}
	owner := func(got map[string]IssueOwnerResponse, issue string) string {
		row, ok := got[issue]
		if !ok {
			t.Fatalf("issue %s missing from %+v", issue, got)
		}
		if row.Identifier != identifier(issue) {
			t.Fatalf("identifier = %s, want %s", row.Identifier, identifier(issue))
		}
		if row.OwnerID == nil {
			return ""
		}
		return *row.OwnerID
	}

	got := resolve(asker)
	if len(got) != 4 {
		t.Fatalf("got %d owners, want 4 (hidden and foreign left out): %+v", len(got), got)
	}
	if owner(got, asked) != asker || owner(got, child) != asker || owner(got, created) != testUserID || owner(got, orphan) != "" {
		t.Fatalf("owners = %+v", got)
	}
	if _, leaked := got[hidden]; leaked {
		t.Fatal("task in a private project was resolved")
	}

	req := newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/issue-owners",
		map[string]any{"identifiers": make([]string, issueOwnersMaxIdentifiers+1)})
	testutil.Call(t, testHandler.ResolveIssueOwners, withURLParam(req, "id", testWorkspaceID)).Want(http.StatusBadRequest)
}
