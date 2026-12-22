package handler

import (
	"net/http"
	"slices"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestDeleteMember_DeletesTheirAppAccountsInThatWorkspaceOnly(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	fx := setupRevocationFixture(t, "handler-tests-revoke-apps", "daemon-revoke-apps")
	connectMemberApps(t, fx.WorkspaceID, fx.TargetUserID)
	connectMemberApps(t, testWorkspaceID, fx.TargetUserID)
	connectMemberApps(t, fx.WorkspaceID, testUserID)

	req := newRequest(http.MethodDelete, "/api/workspaces/"+fx.WorkspaceID+"/members/"+fx.MemberID, nil)
	req.Header.Set("X-Workspace-ID", fx.WorkspaceID)
	testutil.Call(t, testHandler.DeleteMember, withURLParams(req, "id", fx.WorkspaceID, "memberId", fx.MemberID)).Want(http.StatusNoContent)

	if left := connectedAppTables(t, fx.WorkspaceID, fx.TargetUserID); len(left) != 0 {
		t.Errorf("removed member still has accounts in %v", left)
	}
	if left := connectedAppTables(t, testWorkspaceID, fx.TargetUserID); !slices.Equal(left, memberAppTables) {
		t.Errorf("accounts in the other workspace = %v, want all kept", left)
	}
	if left := connectedAppTables(t, fx.WorkspaceID, testUserID); !slices.Equal(left, memberAppTables) {
		t.Errorf("accounts of the remaining member = %v, want all kept", left)
	}

	// Back through an invitation, the person starts without an account.
	var inv InvitationResponse
	email := "revocation-handler-tests-revoke-apps@multica.ai"
	req = newRequest(http.MethodPost, "/api/workspaces/"+fx.WorkspaceID+"/invitations", CreateMemberRequest{Email: email, Role: "member"})
	testutil.Call(t, testHandler.CreateInvitation, withURLParam(req, "id", fx.WorkspaceID)).Want(http.StatusCreated).JSON(&inv)
	req = asUser(newRequest(http.MethodPost, "/api/invitations/"+inv.ID+"/accept", nil), fx.TargetUserID)
	testutil.Call(t, testHandler.AcceptInvitation, withURLParam(req, "id", inv.ID)).Want(http.StatusOK)
	rows, err := testHandler.Queries.ListSiteAppConnectionsForOwner(t.Context(), db.ListSiteAppConnectionsForOwnerParams{
		Scope: "personal", OwnerID: parseUUID(fx.TargetUserID), WorkspaceID: parseUUID(fx.WorkspaceID),
	})
	if err != nil || len(rows) != 0 {
		t.Errorf("re-invited member has %d site app accounts (%v), want none", len(rows), err)
	}
}

func TestDemoteToGuest_DeletesTheirAppAccounts(t *testing.T) {
	f := newGuestFixture(t)
	dbfx.Exec(t, `UPDATE member SET role = 'member' WHERE id = $1`, f.guestMember)
	connectMemberApps(t, testWorkspaceID, f.guest)

	req := withURLParams(newRequest(http.MethodPatch, "/api/workspaces/"+testWorkspaceID+"/members/"+f.guestMember,
		UpdateMemberRequest{Role: "guest", ProjectIDs: []string{f.shared}}), "id", testWorkspaceID, "memberId", f.guestMember)
	testutil.Call(t, testHandler.UpdateMember, req).Want(http.StatusOK)

	if left := connectedAppTables(t, testWorkspaceID, f.guest); len(left) != 0 {
		t.Errorf("demoted guest still has accounts in %v", left)
	}
}
